import { AdapterFactory, IncyclistCapability, IncyclistDeviceAdapter,CyclingMode, useFeatureToggle, InterfaceFactory, BleDeviceSettings } from "incyclist-devices"
import { useUserSettings } from "../../settings"
import { AddDeviceResult, AdapterInfo, AutoSelectRule, CapabilityExclusion, CapabilityInformation, CapabilitySetting, DeviceConfigurationInfo, DeviceConfigurationSettings, DeviceListEntry, DeviceModeInfo, ExclusionFilter, ExclusionOptions, ExtendedIncyclistCapability, IncyclistDeviceSettings, InterfaceSetting,
         LegacyDeviceConnectionSettings, LegacyDeviceSelectionSettings, LegacyModeSettings, LegacySettings, TwinDeviceSettings, UnbuildableDevice } from "./model"
import { v4 as generateUdid } from 'uuid';
import { merge } from "../../utils/merge";
import clone from "../../utils/clone";
import { IncyclistService } from "../../base/service";
import { Injectable,Singleton } from "../../base/decorators";
import { getBindings } from "../../api";
import semver from 'semver'
import { useAppState } from "../../appstate";
import { TwinControllers } from "./twins";
import { useDeviceAccess } from "../access/service";


interface DeviceAdapterList {[index: string]: IncyclistDeviceAdapter}


// the roles a device which only controls the app can not fill
const SENSOR_ROLES = new Set<ExtendedIncyclistCapability>([IncyclistCapability.Control, IncyclistCapability.Power, IncyclistCapability.Speed, IncyclistCapability.Cadence])

interface CapabilityListDetails { 
    adapters:IncyclistDeviceAdapter[], 
    selectedIdx?: number,
    disabled?:boolean 
}

/**
 * Manages the user configuration of devices and interfaces
 *  - Detected Devices and Sensors
 *  - Selected Devices and Sensors per Capability
 *  - Cycling Mode settings for all devices.
 *  - Enabled/Disabled Interfaces
 * 
 * @noInheritDoc
 * 
 */
@Singleton
export class DeviceConfigurationService  extends IncyclistService{


    settings: DeviceConfigurationSettings
    adapters: DeviceAdapterList = {}
    protected features: {[index:string]:boolean}
    protected observedFeatures = new Set<string>()

    // session-only, never persisted - see excludeCapability()/excludeDevice() below
    protected exclusions: CapabilityExclusion[] = []
    protected exclusionLeakLogged = false

    protected twinControllers: TwinControllers|undefined
    protected observedAdapters = new WeakSet<IncyclistDeviceAdapter>()
    // releasing the connections of removed controller adapters
    protected discarding: Promise<unknown>|undefined

    protected onDeviceAnnouncedHandler = this.onDeviceAnnounced.bind(this)
    protected onTwinSideHandler = this.onTwinSide.bind(this)

    constructor() {
        super('DeviceConfig')
        this.features = {};
    }

    /**
     * Initializes the Device Settings
     * 
     * It will use the [[UserSettingsService]] to read the data and stores it in the [[settings]] property
     * 
     * The init method will check if the settings format is 
     * 
     * @emits __initialized__ Emitted once the configuration is fully initialized 
     * 
    */
    async init():Promise<void> {

        try {
            const userSettings = this.getUserSettings()
            await userSettings.init()
            if (this.isInitialized()) {
                this.emitInitialized()
                return;
            }
            this.logEvent({message:'DeviceConfig.init'})
    
            if (  this.isLegacyConfiguration()) {      
                this.initFromLegacy()                
            }
            else {        
                await this.getUserSettings().init()
    
                this.settings = {
                    devices: this.getUserSettings().get('devices',[]),
                    capabilities:this.getUserSettings().get('capabilities',[]),
                    interfaces: this.getUserSettings().get('interfaces',[])
                }
            }

            this.initFeatureToggles()
    
            // first time initialization?
            let emptyConfig = false
            if (!this.settings)
                this.settings={}
    
            if (!this.settings.capabilities || this.settings.capabilities?.length===0) {
                this.initCapabilties()
                emptyConfig = true
            }
            if (!this.settings.interfaces || this.settings.interfaces?.length===0) { 
                this.initInterfaces()
                emptyConfig = true
            }
            if (emptyConfig)
                this.updateUserSettings()
    
            if (!this.settings?.devices)
                this.settings.devices = []
    
            let updated = false
            const unbuildable:UnbuildableDevice[] = []
            this.settings.devices.forEach( d=> {
                if (!d?.udid ) {
                    if (d?.settings.interface==='wifi') {
                        d.udid = generateUdid() as string
                        updated = true
                    }
                    return;
                }

                const failure = this.loadAdapter(d.udid, d.settings)
                if (failure)
                    unbuildable.push(failure)
            })
            if (updated) {
                this.getUserSettings().set('devices',this.settings.devices)
            }

            unbuildable.forEach( u => this.removeUnbuildableDevice(u))

            this.initWifiInterface()
    
            this.verifyCapabilitySettings()
            this.removeStaleControllerRoles()
            this.removeLegacySettings().catch( err=>{ this.logError(err,'init()') })
            this.initTwinControllers()

            this.logEvent({message:'DeviceConfig.init done'})
            this.emitInitialized()
    
        }
        catch(err) {
            
            this.logEvent({message:'Error',fn:'init', error:err.message, stack:err.stack})
            this.emitInitialized()

        }

    }

    // creates and stores the adapter of a stored device; returns what went wrong if none could be built
    protected loadAdapter(udid:string, settings:IncyclistDeviceSettings):UnbuildableDevice|undefined {
        try {
            const adapter = this.getAdapterFromSetting(settings)
            if (!adapter)
                return {udid, settings, reason:'no-adapter'}
            this.adapters[udid] = adapter
            this.observeAdapter(adapter)
        }
        catch(err) {
            return {udid, settings, reason:'create-failed', error:err?.message ?? String(err)}
        }
    }

    // removes a stored device this build can't construct an adapter for, the same way a rider's own
    // delete does: unselect it wherever it's selected (leaving the slot empty), then delete it everywhere
    protected removeUnbuildableDevice(device:UnbuildableDevice):void {
        const {udid, settings, reason, error} = device

        const selectedFor = (this.settings.capabilities??[])
            .filter( c => c.capability!=='bike' && c.selected===udid)
            .map( c => c.capability)

        selectedFor.forEach( capability => { this.unselect(capability,false) })
        this.delete(udid)

        const stored = settings as {interface?:string, protocol?:string, profile?:string}
        this.logEvent({
            message:'unsupported device removed',
            interface: stored?.interface ?? '',
            protocol: stored?.protocol ?? stored?.profile ?? '',
            reason,
            selectedFor: selectedFor.join(','),
            ...(error===undefined ? {} : {error})
        })
    }

    setFeature( name:string, enabled:boolean) {
        this.features[name] = enabled
    }

    // reads a feature toggle and keeps the devices features up to date if its value changes later
    protected hasFeature(name:string):boolean|string {
        this.observeFeature(name)
        return this.getUserSettings().getValue(name,false)
    }

    // a remote toggle only arrives after the app has started and can change at any time
    protected observeFeature(name:string) {
        if (this.observedFeatures.has(name))
            return

        const observer = this.getUserSettings().requestNotifyOnChange?.(`devices.${name}`, name)
        if (!observer)
            return

        this.observedFeatures.add(name)
        observer.on('changed', () => {
            // the notification is sent before the new value has been stored
            Promise.resolve()
                .then( () => { this.initFeatureToggles() })
                .catch( err => { this.logError(err,'observeFeature()',{feature:name}) })
        })
    }

    protected initFeatureToggles() {
        this.setDevicesFeature('KettlerRacerBluetooth', this.hasFeature('KETTLER_V2'))
        // virtual shifting on trainers that offer the Zwift protocol under the FC82 service
        this.setDevicesFeature('VirtualShiftingFC82', this.hasFeature('VIRTUAL_SHIFTING_FC82'))
    }

    protected setDevicesFeature(feature:Parameters<ReturnType<typeof useFeatureToggle>['add']>[0], value:boolean|string) {
        const toggle = this.getDevicesFeatureToggle()
        // toggles that are set manually in the settings.json might be stored as text
        const enabled = value===true || value==='true'

        // adding a feature twice would require removing it twice
        if (enabled===toggle.has(feature))
            return

        if (enabled)
            toggle.add(feature)
        else
            toggle.remove(feature)

        this.logEvent({message:'device feature toggle changed', feature, enabled})
    }

    /** 
     * Provides the initialization state of the interface
     * @returns `true` if the interface has been initialized, `false` otherwise */
    isInitialized():boolean {
        return this.settings!==undefined
    }


    load():{capabilities:DeviceConfigurationInfo,interfaces:Array<InterfaceSetting>} {
        if (!this.isInitialized())
            throw new Error('load cannot be called before init')

        const capabilities = this.getDeviceConfigurationInfo()
        const interfaces = this.settings.interfaces
        return {capabilities,interfaces}
    }

    disableCapability(cability:ExtendedIncyclistCapability, disabled=true):void {
        if (!this.settings?.capabilities)
            return;

        const cabilitySettings = this.settings.capabilities.find( c=>c.capability===cability)
        if (!cabilitySettings)
            return;

        cabilitySettings.disabled = disabled

        this.updateUserSettings();
        this.emitCapabiltyChanged()
    }

    /**
     * Marks a device as selected for a given capability
     * 
     * @param udid        The unique device id of the device 
     * @param capability    The cability for which the device should be marked as selected
     * 
     * 
     * @event device-changed    in case the settings were changed
     * @event device-added      in case the device was not yet known
    */

    select(udid:string, capability:ExtendedIncyclistCapability, props?:{noRecursive?:boolean,legacy?:boolean,emit?:boolean}):void {
        this.logEvent({message:'select device', udid, capability, props})


        const {emit=true} = props??{};
        const deviceSettings:IncyclistDeviceSettings = this.settings.devices?.find(d=>d.udid===udid)?.settings
        if (!deviceSettings)
            return;
        const adapter = this.adapters[udid] ??  this.getAdapterFromSetting(deviceSettings)
        if (!adapter) {
            this.logEvent({message:'error: could not find adapter',fn:'select',  udid, capability, adapters: Object.keys(this.adapters)?.join(',')})
            return
        }

        if (capability==='bike')
            return

        this.selectSingleDevice(udid, capability);  
        if(emit)
            this.emitCapabiltyChanged(capability)

        this.updateUserSettings()
    }

    unselect( capability:ExtendedIncyclistCapability,shouldEmit:boolean=true):void {
        this.logEvent({message:'unselect device', capability})

        if (!this.settings?.capabilities)
            return;

        const settings = this.settings.capabilities.find( c =>c.capability===capability)
        if (settings) {
            settings.selected= null
            if (capability!=='bike')
                this.removeExclusions({capability:capability as IncyclistCapability}) // the persisted selection just changed
            this.updateUserSettings()
            if(shouldEmit)
                this.emitCapabiltyChanged(settings.capability)

        }
    }

    updateCapabilities(udid:string) {
        const adpater = this.getAdapter(udid)
        if (!adpater)
            return

        const capabilties = adpater.getCapabilities()

        // add additional capabilties
        capabilties.forEach( capability=> {
            const settings = this.settings.capabilities.find( c =>c.capability===capability)            
            if (!settings?.devices?.includes(udid)) {
                
                this.addToCapability(udid, capability)
            }    
        })

        // remove capabilties that are no more present - including when the device is (still) the
        // `selected` one for that capability: a capability a device no longer has must never be left
        // dangling as `selected` for that device (e.g. a controllable FTMS trainer that gets downgraded
        // to Power Meter every session must actually lose CONTROL/RESISTANCE in settings.json, not just
        // live in memory - see FIXES_BACKLOG #22). `delete(...,true)` (forceSingle) removes the device
        // from just this one capability record and reassigns/clears `record.selected` following the same
        // convention used everywhere else in this file (see `delete()`).
        this.settings.capabilities.forEach( c => {
            if (c.capability==='bike') // legacy capability - ignore
                return

            const capability = c.capability as IncyclistCapability
            if (!capabilties.includes(capability)) {
                this.delete(udid, capability, true)
            }
        })

        this.updateUserSettings()
        this.emitCapabiltyChanged()    
    }

    addCapability(udid:string, capability:ExtendedIncyclistCapability) {
        this.addToCapability(udid, capability)

        this.emitCapabiltyChanged(capability)
    }

    /**
     * Adds a device (or recognizes a known one) and lists it for every capability it supports.
     * Every empty, non-disabled slot the device supports is filled with it.
     *
     * @param props.onAdded called once the device is added, with what happened per capability:
     * which capabilities the device is newly known for, and which empty slots it filled (and why)
     * @returns the device's udid, or `undefined` if no adapter could be created for the settings
     */
    add(deviceSettings:IncyclistDeviceSettings, props?:{legacy?:boolean, onAdded?:(result:AddDeviceResult)=>void}):string {
        const result = this.addDevice(deviceSettings,props)
        if (result.udid)
            props?.onAdded?.(result)
        return result.udid
    }

    protected addDevice(deviceSettings:IncyclistDeviceSettings, props?:{legacy?:boolean}):AddDeviceResult {
        const result:AddDeviceResult = { newlyKnown:[], autoSelected:[] }

        let udid = this.getUdid(deviceSettings)
        udid ??= this.getUdidForWifiAddressChange(deviceSettings)
        // a half of a twin controller can belong to a device which does not know its address yet
        udid = this.getTwinControllers().apply(deviceSettings as TwinDeviceSettings, udid)

        const {legacy=false} = props||{}

        const deviceAlreadyExists = udid!==undefined


        let adapter;

        const updateWifiSettings = (udid:string) => {
            const settingIdx = this.settings.devices.findIndex(d => d.udid === udid)
            if (settingIdx !== -1 && this.settings.devices[settingIdx]?.settings?.interface === 'wifi') {
                const merged = { ...this.settings.devices[settingIdx].settings, ...deviceSettings }
                this.settings.devices[settingIdx].settings = merged
                // keep the in-memory adapter (if already instantiated) in sync too, so a subsequent
                // isEqual()/getUdid() call within the same session sees the refreshed address as well
                if (this.adapters[udid]) {
                    this.adapters[udid].settings = merged
                }
            }
        }


        if (deviceAlreadyExists && this.adapters[udid])  {
            adapter = this.replaceByController(udid, deviceSettings) ?? this.adapters[udid]
            updateWifiSettings(udid)
        }
        else {
            this.logEvent({message:'add device',udid,deviceSettings, legacy})
            adapter = this.getAdapterFromSetting(deviceSettings)
            if (!adapter) {
                this.logEvent({message:'could not create adapter'})
                return result;
            }

            udid = this.settings.devices?.find( d=> adapter.isEqual(d.settings))?.udid ?? this.getUdidForWifiAddressChange(deviceSettings)
            if (udid) {
                updateWifiSettings(udid)
            }
            else {
                if (!this.settings.devices)
                    this.settings.devices = []
                udid = generateUdid() as string
                if (!this.settings.devices.some( d=>d.udid===udid)) {
                    this.settings.devices.push( {udid,settings:adapter.getSettings()})
                }
            }
    
            this.adapters[udid] = adapter;
    
        }

        // the other half of a twin controller may be saved as a device of its own
        udid = this.getTwinControllers().merge(udid, deviceSettings as TwinDeviceSettings)
        adapter = this.adapters[udid]
        this.observeAdapter(adapter)

        this.initCapabilties()
        // initCapabilties() doesn't create the Controller slot: a controller needs it to exist
        // before it can be listed or fill it
        if (adapter.hasCapability(IncyclistCapability.AppControl))
            this.verifyCapabilityExists(IncyclistCapability.AppControl)

        result.udid = udid
        this.settings.capabilities.forEach( c=> {
            this.addToCapabilityRecord(c, udid, adapter, result)
        })
        this.removeRolesIfControllerOnly(udid)

        this.updateUserSettings()
        this.emitCapabiltyChanged()
        return result

    }

    // a wifi device which has changed its protocol to one of a controller needs an adapter of its own,
    // as the existing one keeps reporting the capabilities of the previous protocol
    protected replaceByController(udid:string, deviceSettings:IncyclistDeviceSettings):IncyclistDeviceAdapter|undefined {
        const current = this.adapters[udid]
        const previous = current.settings as BleDeviceSettings
        const {interface:ifName, protocol} = deviceSettings as BleDeviceSettings
        if (ifName!=='wifi' || !protocol || protocol===previous?.protocol || this.isControllerOnly(current))
            return

        const adapter = this.getAdapterFromSetting({...previous, ...deviceSettings})
        if (!adapter)
            return
        if (!this.isControllerOnly(adapter)) {
            this.forgetAdapter(adapter)
            return
        }

        this.logEvent({message:'device changed to controller', udid, protocol, previous:previous?.protocol})
        this.discardAdapter(current)
        this.adapters[udid] = adapter
        return adapter
    }

    protected isControllerOnly(adapter?:IncyclistDeviceAdapter):boolean {
        const capabilities = adapter?.getCapabilities?.()
        return !!capabilities?.length && capabilities.every( c => c===IncyclistCapability.AppControl)
    }

    // repairs configurations in which a controller has kept the roles of an earlier protocol
    protected removeStaleControllerRoles():void {
        let removed = false
        this.settings.devices.forEach( d => {
            removed = this.removeRolesIfControllerOnly(d?.udid) || removed
        })
        if (removed)
            this.updateUserSettings()
    }

    /** @returns whether the device has been removed from any role */
    protected removeRolesIfControllerOnly(udid:string):boolean {
        if (!this.isControllerOnly(this.adapters[udid]))
            return false

        const records = this.settings.capabilities.filter( c => SENSOR_ROLES.has(c.capability) && c.devices?.includes(udid))
        records.forEach( record => {
            this.logEvent({message:'controller removed from capability', udid, capability:record.capability})
            this.removeFromRecord(record, udid)
        })
        return records.length>0
    }

    // removes a device from a capability. If it was selected, its neighbour takes over, provided it is suitable
    protected removeFromRecord(record:CapabilitySetting, udid:string):void {
        const idx = record.devices.indexOf(udid)

        if (record.selected===udid) {
            record.selected=undefined
            if (record.capability!=='bike')
                this.removeExclusions({capability:record.capability as IncyclistCapability}) // the persisted selection is about to change

            // the previous entry if the selected one was the last, otherwise the next one
            const neighbour = idx>0 && idx===record.devices.length-1 ? record.devices[idx-1] : record.devices[idx+1]
            if (idx>=0 && this.canProvide(neighbour, record.capability))
                record.selected = neighbour
        }

        if (idx!==-1)
            record.devices.splice(idx,1)
    }

    protected canProvide(udid:string|undefined, capability:ExtendedIncyclistCapability):boolean {
        const settings = this.settings.devices.find( d => d.udid===udid)?.settings
        if (!settings)
            return false
        if (capability==='bike')
            return true

        try {
            const adapter = this.adapters[udid] ?? this.getAdapterFromSetting(settings)
            return adapter?.hasCapability(capability as IncyclistCapability)===true
        }
        catch(err) {
            this.logError(err,'canProvide',{udid, capability})
            return false
        }
    }

    protected getTwinControllers():TwinControllers {
        this.twinControllers ??= new TwinControllers({
            getDevices: ()=> this.settings.devices ?? [],
            getCapabilities: ()=> this.settings.capabilities ?? [],
            getAdapter: udid => this.adapters[udid],
            createAdapter: settings => this.getAdapterFromSetting(settings),
            forgetAdapter: adapter => this.forgetAdapter(adapter),
            discardAdapter: adapter => this.discardAdapter(adapter),
            removeDevice: udid => this.deleteFromDeviceList(udid),
            changed: udid => this.onTwinChanged(udid),
            refresh: udid => this.refreshController(udid),
            addDevice: settings => { this.add(settings) },
            log: event => this.logEvent(event)
        })
        return this.twinControllers
    }

    // Controllers with two halves which have been saved by earlier versions are migrated as their halves are found,
    // which does not require a device search
    protected initTwinControllers():void {
        try {
            this.getTwinControllers().updateHints()

            const access = this.getDeviceAccess()
            access.off?.('device-announced', this.onDeviceAnnouncedHandler)
            access.on?.('device-announced', this.onDeviceAnnouncedHandler)
            // devices which have been announced before the configuration was ready
            access.getAnnouncedDevices?.().forEach( settings => { this.onDeviceAnnounced(settings as IncyclistDeviceSettings) })
        }
        catch(err) {
            this.logError(err,'initTwinControllers')
        }
    }

    protected onDeviceAnnounced(deviceSettings:IncyclistDeviceSettings):void {
        const settings = deviceSettings as TwinDeviceSettings
        if (!this.isInitialized() || !settings?.side)
            return

        try {
            this.getTwinControllers().migrate(settings, this.getUdid(deviceSettings))
        }
        catch(err) {
            this.logError(err,'onDeviceAnnounced')
        }
    }

    // a connected half has reported its side. Without a side it is not a half of a controller
    protected onTwinSide(settings:TwinDeviceSettings):void {
        if (!this.isInitialized())
            return

        if (settings?.side)
            this.onDeviceAnnounced(settings as IncyclistDeviceSettings)
        else if (settings?.address)
            this.getTwinControllers().exclude(settings.address)
    }

    protected observeAdapter(adapter?:IncyclistDeviceAdapter):void {
        const emitter = adapter as unknown as { on?:(event:string, handler:(settings:TwinDeviceSettings)=>void)=>void }
        if (!emitter?.on || this.observedAdapters.has(adapter))
            return

        this.observedAdapters.add(adapter)
        emitter.on('twin-side', this.onTwinSideHandler)
    }

    protected onTwinChanged(udid:string):void {
        this.updateUserSettings()
        this.emitCapabiltyChanged()
        this.refreshController(udid)
    }

    // a controller which is in use connects the halves it has got meanwhile
    protected refreshController(udid:string):void {
        // older versions of the devices library connect one half only
        const twin = this.adapters[udid] as unknown as { usePreferredHalf?:()=>Promise<void> }
        if (!twin?.usePreferredHalf)
            return

        Promise.resolve(this.discarding)
            .then( ()=> twin.usePreferredHalf())
            .catch( err=> { this.logError(err,'refreshController') })
    }

    protected discardAdapter(adapter:IncyclistDeviceAdapter):void {
        this.forgetAdapter(adapter)

        const used = adapter as unknown as { isStarted?:()=>boolean, isConnected?:()=>boolean, release?:()=>Promise<void> }
        // releasing an adapter which has never been used would close the connections of others
        if (!used.isStarted?.() && !used.isConnected?.())
            return

        const released = adapter.stop()
            .then( ()=> used.release?.())
            .catch( err=> { this.logError(err,'discardAdapter') })
        this.discarding = Promise.all([this.discarding, released])
    }

    protected forgetAdapter(adapter:IncyclistDeviceAdapter):void {
        // older versions of the devices library cannot forget an adapter
        const factory = AdapterFactory as unknown as { remove?:(adapter:IncyclistDeviceAdapter)=>void }
        factory.remove?.(adapter)
    }

    // lists the device for this capability (if it supports it) and fills the slot if it's empty and not disabled
    protected addToCapabilityRecord(c:CapabilitySetting, udid:string, adapter:IncyclistDeviceAdapter, result:AddDeviceResult):void {
        if (c.capability==='bike')
            return

        const capability = c.capability as IncyclistCapability
        if (!adapter.hasCapability(capability))
            return
        if (!c.devices.includes(udid)) {
            c.devices.push(udid)
            result.newlyKnown.push(capability)
        }

        if (c.selected || c.disabled)
            return

        c.selected = udid
        result.autoSelected.push({capability, rule:this.getAutoSelectRule(adapter,capability)})
    }

    protected getAutoSelectRule(adapter:IncyclistDeviceAdapter, capability:IncyclistCapability):AutoSelectRule {
        if (adapter.hasCapability(IncyclistCapability.Control))
            return 'control'
        if (capability===IncyclistCapability.HeartRate)
            return 'heartrate'
        return 'new-rule'
    }

    delete(udid:string, capability?:ExtendedIncyclistCapability, forceSingle=false):void {
        const deviceSettings:IncyclistDeviceSettings = this.settings.devices.find(d=>d.udid===udid)?.settings
        if (!deviceSettings)
            return;

        const {capabilities=[]} = this.settings||{}

        const singleDelete = capability && ((capability!=='bike' && capability!==IncyclistCapability.Control) || forceSingle)

        
        if (singleDelete) { 
            // only delete from capability
            const record = capabilities.find( c => c.capability===capability)

            if (record) {
                const listed = record.devices.includes(udid)
                if (listed)
                    this.logEvent({message:'delete device',udid, capability, forceSingle})

                this.removeFromRecord(record, udid)
                if (listed && forceSingle) {
                    this.emitCapabiltyChanged(capability)
                    this.updateUserSettings()
                }
            }

            // was this the only remaining capability the device was listed in? 
            // If so: delete device from the list
            const remaining = capabilities.find( c => c.devices.includes(udid))
            if ( !remaining) {
                this.deleteFromDeviceList(udid)              
            }


        }
        else {
            this.logEvent({message:'delete device',udid, capability, forceSingle})
            this.twinControllers?.remove(udid)

            capabilities.forEach( c=> {
                const included =  c.devices.includes(udid)
                if (included)
                    this.delete(udid,c.capability,true)
            })

            // delete from all capabilities and devices and adapters list
            this.deleteFromDeviceList(udid)
            this.emitCapabiltyChanged()                            
            this.updateUserSettings()
        }
        this.emitDeviceDeleted(deviceSettings)
        this.twinControllers?.updateHints()

    }


    getUdid(deviceSettings:IncyclistDeviceSettings) {
        const udids = Object.keys(this.adapters)
        const udid = udids.find( key=> this.adapters[key]?.isEqual(deviceSettings))
        return udid;
    }

    /**
     * Wifi/mDNS devices are identified essentially by name (see `BleDeviceSettings` - there is no
     * dedicated wifi identity type). `IncyclistDeviceAdapter.isEqual()` now requires the address to
     * match too whenever both sides carry one, so a re-announcement under a *different* address (e.g.
     * a DHCP lease change) is no longer picked up by `getUdid()` / the `isEqual()` lookup in `add()`.
     *
     * This is the fallback that restores the "same device, address just changed" reconciliation for
     * wifi devices - gated by a session-scoped signal from the discovery layer
     * (`DirectConnectInterface.hasNameCollision()`): as long as no *second*, independently observed
     * address has been seen for this name in the current scan session, a single differing address is
     * treated as an IP change on the existing persisted device rather than a new/second device (see
     * FIXES_BACKLOG #14). If the discovery layer *has* seen two distinct addresses for this name this
     * session, that is proof of two physical devices sharing the same (generic) name - this method
     * returns undefined so the caller falls through to creating a new, separate device entry.
     *
     * The `hasNameCollision` call is guarded defensively: an older, not-yet-upgraded `incyclist-devices`
     * build won't expose it, in which case this simply behaves as "no collision known" (i.e. matches by
     * name alone, the pre-fix fallback), rather than throwing.
     */
    protected getUdidForWifiAddressChange(deviceSettings:IncyclistDeviceSettings):string|undefined {
        const settings = deviceSettings as BleDeviceSettings
        if (settings?.interface!=='wifi' || !settings.name)
            return undefined

        const dc = this.getDirectConnectInterface() as unknown as {hasNameCollision?:(name:string)=>boolean}
        if (typeof dc?.hasNameCollision==='function' && dc.hasNameCollision(settings.name))
            return undefined

        return this.settings.devices?.find( d=> {
            const s = d.settings as BleDeviceSettings
            return s?.interface==='wifi' && s.name===settings.name
        })?.udid
    }

    /**
     * Compares two device settings for device identity (same physical device), independent of any
     * udid currently assigned. Unlike {@link getUdid}, this does not require the device to still be
     * registered in {@link adapters} - it builds a throwaway adapter purely for the comparison, so it
     * keeps working even after a device has been fully deleted (adapter/settings row purged).
     */
    isEqualDeviceSettings(a:IncyclistDeviceSettings, b:IncyclistDeviceSettings):boolean {
        if (!a || !b)
            return false;
        const adapter = this.getAdapterFromSetting(a)
        return adapter?.isEqual(b) ?? false
    }

    setDisplayName( deviceSettings:IncyclistDeviceSettings, displayName?:string) {
        const udid =this.getUdid(deviceSettings) 
        if (!udid) 
            return;

        const device = this.settings.devices?.find(d=>d.udid===udid)
        if (displayName) {
            device.displayName = displayName
        }
        else {
            const adapter = this.adapters[udid]
            device.displayName= adapter?.getUniqueName()    
        }
        this.updateUserSettings();
        this.emitCapabiltyChanged()
        
    }

    getAdapter( udid:string) {
        return this.adapters[udid]
    }

    /**
     * provides information if for all requires capabilities a device has been selected, so that a training can be started
     * 
    */
    canStartRide():boolean {
        
        const {devices, capabilities} = this.settings||{}
        if (!devices || !capabilities)
            return false;

        const canStart =  (            
            this.getSelected(IncyclistCapability.Control)!==undefined || 
            this.getSelected(IncyclistCapability.Power)!==undefined || 
            this.getSelected(IncyclistCapability.Speed)!==undefined
        )

        
        return canStart

    }

    getModeSettings( requestedUdid?:string, requestedMode?:string ):DeviceModeInfo {
        
        const {capabilities,devices} = this.settings

        if (!this.isInitialized())
            return;

        try {
            const udid = requestedUdid ||
                capabilities.find( d=>d.capability===IncyclistCapability.Control && !d.disabled && !this.isExcluded(d.capability))?.selected ||
                capabilities.find( d=>d.capability===IncyclistCapability.Power && !d.disabled && !this.isExcluded(d.capability))?.selected ||
                capabilities.find( d=>d.capability===IncyclistCapability.Speed && !d.disabled && !this.isExcluded(d.capability))?.selected

            if (!udid)
                return;

            const device = devices.find( d=> d.udid===udid)
            if (!device)
                return;

            let mode:string,settings
            let modeObj:CyclingMode
            let modes: typeof CyclingMode[] = []

            const adapter = this.getAdapterFromSetting(device.settings) 
            if (!adapter) {
                this.logEvent({message:'Error: could not find adapter', requestedUdid, requestedMode, devices, adapters:Object.keys(this.adapters)?.join(',')})
                return;
            }

            if (adapter.updateCyclingModeConfig)
                adapter.updateCyclingModeConfig()

            if (adapter.getSupportedCyclingModes) {
                modes = adapter.getSupportedCyclingModes()               
            }
            const options = modes.map( M=> adapter.createMode(M))

            mode = requestedMode || device.mode 
            if (!mode) {
                modeObj = adapter.getDefaultCyclingMode()
                mode = modeObj?.getName()
            }
            else {
                modeObj = options.find( m=> m.getName()===mode)
            }


            settings = (device.modes ? device.modes[mode]: undefined) ?? {}
            if (!settings && modeObj) {
                settings = modeObj.getSettings()
            }

            
            const isERG = modeObj?.isERG()===true
            const isSIM = modeObj?.isSIM()===true

            return {udid,mode,settings,isERG,isSIM,options} 

        }
        catch(err) {
            this.logError(err,'getModeSettings()', {requestedUdid, requestedMode})
            return;
        }
    }

    setMode(udid:string, mode:string) {

        this.logEvent({message:'set device mode',udid,mode})

        if (!this.isInitialized())
            return;

        const device = this.settings.devices.find( d=> d.udid===udid)
        if (!device) {
            return;
        }
        
        const {modes={}} = device
        device.mode = mode;
        const settings = modes[mode]

        this.updateUserSettings()
        this.emitModeChanged(udid,mode,settings)
       
    }

    setModeSettings(udid:string, mode:string, settings) {
        this.logEvent({message:'set device mode settings',udid,mode,settings})
        if (!this.isInitialized())
            return;

        const device = this.settings.devices.find( d=> d.udid===udid)
        if (!device)
            return;
        
        const {modes={}} = device
        modes[mode] = settings;
        device.modes = modes;
        device.mode = mode;

        this.updateUserSettings()
        this.emitModeChanged(udid,mode,settings)
       
    }

    emitModeChanged(udid:string,mode:string, settings) {
        this.emit('mode-changed', udid,mode,settings)
    }

    /**
     * provides the list of adapters (to be used by the {@link DeviceRideService} and {@link DevicePairingService} )
     * 
     * @param onlySelected if set to true, only Adapters of selected devices will be returned
     * 
     * @returns The AdapterInfo List or an empty array
     */

    getAdapters(onlySelected=true):AdapterInfo[] {

        if (!onlySelected) {
            const udids = Object.keys(this.adapters)
            if (!udids||udids.length===0)
                return  []

            const info = []
            udids.forEach( udid=> {
                const adapter = this.adapters[udid]
                if (!adapter)
                    return;
                info.push( {udid,adapter,capabilities:adapter.getCapabilities()})
            })
            
            return info;
        }

        const {capabilities=[],devices=[]} = this.settings||{}
        const adapters: AdapterInfo[] = []

        capabilities.forEach( c=> {
            if (c.disabled || !c.selected || this.isExcluded(c.capability))
                return;

            if (!devices.some( d=> d.udid===c.selected))
                return;

            const adapter = this.adapters[c.selected]            
            if (!adapter)
                return;
            const idx = adapters.findIndex( a => a.udid===c.selected)

            if (idx===-1) {
                adapters.push( {udid:c.selected, adapter, capabilities:[c.capability]})
            }
            else {
                adapters[idx].capabilities.push(c.capability)
            }
        })
        return adapters;

    }

     /**
     * provides the list of all adapters (to be used by the DeviceRideService)
     * 
     */

    getAllAdapters():AdapterInfo[] {
        const adapters: AdapterInfo[] = []

        const udids = Object.keys(this.adapters)
        if (!udids)
            return []

        udids.forEach( udid => {
            const adapter = this.adapters[udid]
            if (!adapter)
                return
            adapters.push( {udid, adapter, capabilities:adapter.getCapabilities()})
        })
        return adapters;

    }

    getSimulatorAdapterId(): string|undefined {
        const adapters = this.getAllAdapters()

        const found =  adapters.find( a => a.adapter.getInterface()==='simulator')

        return found ? found.udid: undefined
    }
    
    getSelected(capability:ExtendedIncyclistCapability): IncyclistDeviceAdapter|undefined {
        const {capabilities} = this.settings||{}
        if ( !capabilities)
            return;

        const found = capabilities.find( c => c.capability===capability)
        if (!found || found.disabled || !found.selected || this.isExcluded(capability))
            return

        const udid = found.selected
        return this.adapters[udid]
    }


    getSelectedDevices(capability?:IncyclistCapability): Array<{capability:IncyclistCapability,selected?:string }>{
        let capabilites = this.settings?.capabilities ?? []
        if (capability) {
            capabilites = capabilites.filter(c=>c.capability===capability)
        }

        return capabilites.filter( c=>c.capability!=='bike' && c.disabled!==true && c.selected && !this.isExcluded(c.capability)).map( c => {
            const {capability,selected} = c
            return {capability: capability as IncyclistCapability,selected}
        })
    }

    // -------------------------------------- Session exclusions (never persisted)

    /**
     * Excludes a single capability from the effective selection for the rest of the app
     * session (or, with `scope:'until-next-pairing'`, until the Pairing page is next opened).
     * The exclusion binds to that capability's currently selected device; it has no effect if
     * nothing is selected for it.
     */
    excludeCapability(capability:IncyclistCapability, opts:ExclusionOptions):void {
        const udid = this.settings?.capabilities?.find( c=>c.capability===capability)?.selected
        if (!udid)
            return

        this.setExclusion(capability, udid, opts)
    }

    /**
     * Excludes every capability this device is currently selected for - not just the one the
     * caller cares about, since a multi-capability device (e.g. a smart trainer) would
     * otherwise keep blocking a fallback through the capabilities it's still "selected" for.
     */
    excludeDevice(udid:string, opts:ExclusionOptions):void {
        const capabilities = (this.settings?.capabilities??[]).filter( c=>c.selected===udid)
        capabilities.forEach( c=> this.setExclusion(c.capability as IncyclistCapability, udid, opts))
    }

    /** Turns a capability's exclusion back off. Does not change the persisted selection. */
    includeCapability(capability:IncyclistCapability):void {
        const hadExclusion = this.exclusions.some( e=>e.capability===capability)
        this.exclusions = this.exclusions.filter( e=>e.capability!==capability)
        if (hadExclusion)
            this.emitCapabiltyChanged(capability)
    }

    /** Clears every exclusion matching `filter`, or all of them if no filter is given. */
    clearExclusions(filter?:ExclusionFilter):void {
        if (this.removeExclusions(filter))
            this.emitCapabiltyChanged()
    }

    /** A snapshot of every currently active exclusion. */
    getExclusions():CapabilityExclusion[] {
        return [...this.exclusions]
    }

    /** The raw, persisted selection for display (e.g. "Your trainer: Tacx Neo 2T"), ignoring disabled/excluded. */
    getConfiguredSelection(capability:IncyclistCapability):string|undefined {
        return this.settings?.capabilities?.find( c=>c.capability===capability)?.selected
    }

    /** Whether the device currently selected for this capability - not any other remembered device - is excluded right now. */
    protected isExcluded(capability:ExtendedIncyclistCapability):boolean {
        const setting = this.settings?.capabilities?.find( c=>c.capability===capability)
        return this.findExclusion(setting)!==undefined
    }

    /**
     * The exclusion that currently applies to this capability record, if any. It only applies
     * while the capability's persisted selection is still the device it was raised against, so
     * an exclusion that outlives a selection change can never suppress a different device.
     */
    protected findExclusion(setting:{capability:ExtendedIncyclistCapability, selected?:string}|undefined):CapabilityExclusion|undefined {
        if (!setting?.selected)
            return undefined
        return this.exclusions.find( e=>e.capability===setting.capability && e.udid===setting.selected)
    }

    protected setExclusion(capability:IncyclistCapability, udid:string, opts:ExclusionOptions):void {
        const {reason, scope, wasConnected=false} = opts
        this.removeExclusions({capability})
        this.exclusions.push({capability, udid, reason, scope, wasConnected, since:Date.now()})
        this.emitCapabiltyChanged(capability)
    }

    /** @returns whether any exclusion was actually removed */
    protected removeExclusions(filter?:ExclusionFilter):boolean {
        if (!filter) {
            if (this.exclusions.length===0)
                return false
            this.exclusions = []
            return true
        }

        const remaining = this.exclusions.filter( e=> !(
            (filter.capability===undefined || e.capability===filter.capability) &&
            (filter.udid===undefined || e.udid===filter.udid) &&
            (filter.scope===undefined || e.scope===filter.scope)
        ))
        if (remaining.length===this.exclusions.length)
            return false

        this.exclusions = remaining
        return true
    }

    //  Interface methods

    initWifiInterface() {
        const wifi = this.settings?.interfaces?.find( i=> i.name === 'wifi')

        if (!this.doesAppSupportsWifi()) {
            if (wifi) {
                this.logEvent({message:'interface disabled',interface:'wifi'})
                wifi.enabled = false
                wifi.invisible = true;
            }
            return;
        }

        if (!wifi) {
            this.addWifiInterface()
        }
        else {
            const wifiEnforcedVisible = this.getUserSettings().get('wifiEnforcedVisible',false)

            const invisible = wifiEnforcedVisible ? false : !this.isWindows()
            const enabled = this.isWindows() ? (wifi.enabled??false) : true
            const idx = this.settings.interfaces.indexOf(wifi)
            this.settings.interfaces[idx] = {name:'wifi',enabled,invisible}

        }

        const wifiDevices = this.settings.devices.filter(d => d?.settings?.interface === 'wifi')

        const dc = this.getDirectConnectInterface()
        wifiDevices.forEach( d=> {
            const settings: BleDeviceSettings = d.settings as BleDeviceSettings
            dc.addKnownDevice(settings)
        })


    }

    confirmWifiInterface():void {
        this.getUserSettings().set('wifiConfirmed',true)
    }

    getEnabledInterfaces():Array<string> {
        const config = this.settings?.interfaces??[]
        return config.filter( i=> i?.enabled).map(i => i.name)
    }

    getInterfaceSettings(ifName:string):InterfaceSetting {
        if (!this.settings) this.settings={interfaces:[]}
        if (!this.settings.interfaces) this.settings.interfaces=[]
        const setting = this.settings.interfaces.find(i => i.name===ifName)
        return setting;
    }

    isInterfaceEnabled(ifName:string):boolean {
        const setting = this.getInterfaceSettings(ifName)
        if (!setting)
            return false;
        return setting.enabled

    }

    enableInterface(ifName:string):void {
        this.logEvent({message:'enable interface',ifName})
        const setting = this.getInterfaceSettings(ifName)
        if (setting)
            setting.enabled = true
        else 
            this.settings.interfaces.push( {name:ifName, enabled:true})

        this.updateUserSettings();
        this.emitInterfaceChanged(ifName)
        
    }

    disableInterface(ifName:string):void {
        this.logEvent({message:'disable interface',ifName})
        const setting = this.getInterfaceSettings(ifName)
        if (setting)
            setting.enabled = false
        else 
            this.settings.interfaces.push( {name:ifName, enabled:false})

        this.updateUserSettings();
        this.emitInterfaceChanged(ifName)
    }


    setInterfaceSettings(ifName, settings:InterfaceSetting):void {
        this.logEvent({message:'set interface settings',ifName,settings})

        if (settings.name && settings.name!==ifName)
            return;

        const idx = this.settings.interfaces.findIndex(i=>i.name===ifName)
        if (idx===-1)
            return;

        merge(this.settings.interfaces[idx], settings)

        this.updateUserSettings();
        this.emitInterfaceChanged(ifName)
    }

    // -------------------------------------- Protected methods below

    protected updateUserSettings() {
        this.checkNoExclusionLeak()
        this.getUserSettings().set('devices',this.settings.devices)
        this.getUserSettings().set('capabilities',this.settings.capabilities)
        this.getUserSettings().set('interfaces',this.settings.interfaces)
    }

    /**
     * Exclusions live only in {@link exclusions}, never in {@link settings}, so persisting
     * settings must never carry exclusion data. This is a safety net, not the mechanism: it
     * logs once per launch if a future bug ever attaches an `excluded` field to a persisted
     * capability record.
     */
    protected checkNoExclusionLeak() {
        if (this.exclusionLeakLogged)
            return

        const leaked = (this.settings?.capabilities??[]).some( c => (c as unknown as {excluded?:unknown}).excluded!==undefined)
        if (leaked) {
            this.exclusionLeakLogged = true
            this.logEvent({message:'pairing exclusion leaked'})
        }
    }


    protected  isLegacyConfiguration():boolean {
        return this.getUserSettings().get('gearSelection', 'removed') !== 'removed' || this.getUserSettings().get('connections', 'removed') !== 'removed';
    }


    protected initFromLegacy():void {

        try {
            const userSettings = this.getUserSettings()
            const legacy: LegacySettings= {};
    
            legacy.connections = userSettings.get('connections',{}) as LegacyDeviceConnectionSettings
            legacy.gearSelection = userSettings.get('gearSelection',{}) as LegacyDeviceSelectionSettings
            legacy.modeSettings =  userSettings.get('preferences.gear',{}) as LegacyModeSettings          
            const {gearSelection,connections, modeSettings={}} = legacy
            this.logEvent({message:'converting settings.json', gearSelection,connections})
    
            
            const all:Array<ExtendedIncyclistCapability> = [IncyclistCapability.Control,IncyclistCapability.Power, IncyclistCapability.Cadence,IncyclistCapability.Speed, IncyclistCapability.HeartRate ];
            const gears = clone(gearSelection||{});
    
            const {bikes=[], hrms=[]} = gears
            
            this.settings= {interfaces:[], devices:[], capabilities:[]}
            this.initCapabilties()

            this.buildInterfacesFromLegacy(legacy)
            const {interfaces,devices,capabilities} = this.settings;
    
    
            this.addBikesFromLegacy(bikes, devices, all, capabilities, modeSettings);
            this.addHrmsFromLegacy(hrms, devices, capabilities);
    
    
            if (gearSelection.disableHrm) {
                const hrmCapability = capabilities.find( c=>c.capability===IncyclistCapability.HeartRate)
                if (hrmCapability) {
                    hrmCapability.disabled=true
                }
                else 
                    capabilities.push( {capability:IncyclistCapability.HeartRate, devices:[], selected:undefined, disabled:true})
            }
    
            this.removeLegacySettings().catch( err=>{ this.logError(err,'init()') })

            this.settings = { devices, capabilities, interfaces}
            this.updateUserSettings()
    
    
        }
        catch(err) {
            this.logError(err,'init()')
        }



    }

    private addHrmsFromLegacy(hrms: any, devices: DeviceListEntry[], capabilities: CapabilitySetting[]) {
        hrms.forEach(hrm => {
            // delete some legay properties
            const isSelected = hrm.selected;
            delete hrm.selected;
            delete hrm.displayName;
            // special case ANT - we need to remove name 
            if (hrm.interface === 'ant')
                delete hrm.name;

            let adapter;
            try {
                adapter = this.getAdapterFromSetting(hrm);
            }
            catch (err) {
                this.logEvent({ message: 'error', fn: 'initFromLegacy#hrm', error: err.message, hrm, stack: err.stack });
            }
            if (!adapter) {
                return;
            }

            const hrmSettings = adapter.getSettings();
            // special case ANT - we need to remove legacy protocol information as otherwise profile would be incorrectly interpreted
            if (hrm.interface === 'ant')
                delete hrmSettings.protocol;

            const existing = devices.find(device => {
                const equal = adapter.isEqual(device.settings);
                return equal;
            });
            let udid = existing?.udid;
            if (!existing) {
                udid = generateUdid();
                devices.push({ udid, settings: hrmSettings });
                this.adapters[udid] = adapter;
            }
            this.addToCapability(udid, IncyclistCapability.HeartRate);
            if (isSelected) {
                const cap = IncyclistCapability.HeartRate;
                if (adapter.hasCapability(cap)) {
                    const selectedDevice = capabilities.find(c => c.capability === cap);
                    selectedDevice.selected = udid;
                }

            }
        });
    }

    private addBikesFromLegacy(bikes: any, devices: DeviceListEntry[], all: ExtendedIncyclistCapability[], capabilities: CapabilitySetting[], modeSettings: LegacyModeSettings) {
        bikes.forEach(bike => {
            if (bike.protocol === 'Simulator')
                bike.interface = 'simulator';

            // delete some legay properties
            const isSelected = bike.selected;
            const legacyProtocol = bike.protocol;
            const legacyProfile = bike.profile;

            delete bike.selected;
            delete bike.displayName;
            // special case ANT - we need to remove name as all necessar information is in the DeviceId
            if (bike.interface === 'ant')
                delete bike.name;


            let adapter;
            try {
                adapter = this.getAdapterFromSetting(bike);
            }
            catch (err) {
                this.logEvent({ message: 'error', fn: 'initFromLegacy#bike', error: err.message, bike, stack: err.stack });

            }

            if (!adapter) {
                return;
            }
            const bikeSettings = adapter.getSettings();
            // special case ANT - we need to remove legacy protocol information as otherwise profile would be incorrectly interpreted
            if (bike.interface === 'ant')
                delete bikeSettings.protocol;

            const existing = devices.find(device => adapter.isEqual(device.settings));
            const sameNameIdx = devices.findIndex(device => device.settings.interface === bikeSettings.interface && device.settings.name === bikeSettings.name && !adapter.isEqual(device.settings));
            const sameNameDevice = sameNameIdx !== -1 ? devices[sameNameIdx] : undefined;

            let udid = existing?.udid;
            let deviceEntry;

            if (!existing) {
                udid = generateUdid();
                if (!sameNameDevice) {
                    deviceEntry = { udid, settings: bikeSettings };
                    devices.push(deviceEntry);
                }
                else {
                    deviceEntry = { udid, settings: bikeSettings, displayName: adapter.getUniqueName() };
                    devices.push(deviceEntry);
                    sameNameDevice.displayName = this.adapters[sameNameDevice.udid].getUniqueName();
                }

                this.adapters[udid] = adapter;
            }

            // ensure that devices is included in capability device list, also ensures that capabilty exists
            const target = all.filter(c => c !== IncyclistCapability.HeartRate);
            target.forEach((cc: ExtendedIncyclistCapability) => {

                if (cc !== IncyclistCapability.Control || adapter.hasCapability(cc))
                    this.addToCapability(udid, cc);

                if (isSelected) {
                    const cap = cc;
                    if (adapter.hasCapability(cap)) {
                        const selectedDevice = capabilities.find(c => c.capability === cap);

                        selectedDevice.selected = udid;
                    }
                }
            });


            const key = legacyProfile ? `${legacyProtocol}-${legacyProfile}` : legacyProtocol;
            const modeInfo = modeSettings[key];
            if (modeInfo && deviceEntry) {
                deviceEntry.modes = {};
                deviceEntry.modes[modeInfo.mode] = modeInfo.settings;
                deviceEntry.mode = modeInfo.mode;
            }

        });
    }

    protected buildInterfacesFromLegacy(legacy:LegacySettings) {
        const {connections} = legacy

        if (!this.settings.interfaces) this.settings.interfaces=[]
        const {interfaces} = this.settings;
    
        const get = ( (x,def) =>  x??def)

        interfaces.push( {name:'ant', enabled:connections?.ant?.enabled||true})
        interfaces.push( {name:'ble', enabled:true})
        interfaces.push( {name:'serial', enabled:get(connections?.serial?.enabled,true),protocol:connections?.serial?.protocols?.find(p=>p.selected).name })
        interfaces.push( {name:'tcpip', enabled:get(connections?.tcpip?.enabled,false),protocol:'Daum Premium', port:51955})
        this.initWifiInterface()

    }

    protected verifyCapabilityExists(capability) {
        const {capabilities} = this.settings
        const found = capabilities.find( c=>c.capability===capability)
        if (!found) {
            capabilities.push( {capability,devices:[],disabled:false,selected:undefined})
        }
    }

    protected verifyCapabilitySettings() {
        const {capabilities} = this.settings


        const bikeCapIdx = capabilities.findIndex(c=>c.capability==='bike');

        // remove bike capability - it's not used anymore
        this.verifyCapabilityExists(IncyclistCapability.Control)
        this.verifyCapabilityExists(IncyclistCapability.Power)
        this.verifyCapabilityExists(IncyclistCapability.HeartRate)
        this.verifyCapabilityExists(IncyclistCapability.Speed)
        this.verifyCapabilityExists(IncyclistCapability.Cadence)
        this.verifyCapabilityExists(IncyclistCapability.AppControl)

        if (bikeCapIdx!==-1) {
            capabilities.splice( bikeCapIdx,1)
        }
    }

    protected initCapabilties():void {

        const target:Array<ExtendedIncyclistCapability> = [IncyclistCapability.Control,IncyclistCapability.Power, IncyclistCapability.Cadence,IncyclistCapability.Speed, IncyclistCapability.HeartRate ];

        if (!this.settings)
            this.settings = {}

        if (!this.settings.capabilities)
            this.settings.capabilities = [];

        target.forEach( capability => {
            if (!this.settings.capabilities.some( c=> c.capability===capability ))
                this.settings.capabilities.push({capability,devices:[],selected:undefined,disabled:false})
        })
    }

    protected initInterfaces():void {
        if (!this.settings)
            this.settings = {}
        this.settings.interfaces = this.settings.interfaces??[];

        const features = this.getAppState().getAppFeatures()
        const isEnabled = (i) => {
            if (features?.interfaces==='*')
                return true
            return features?.interfaces?.includes(i)
        }

        const isConfigured = (name:string) =>{
            return this.settings.interfaces.find( i=>i.name===name )
        }

        if (isEnabled('ant') && !isConfigured('ant')) 
            this.settings.interfaces.push( {name:'ant', enabled:true})

        if (isEnabled('ble') && !isConfigured('ble')) 
            this.settings.interfaces.push( {name:'ble', enabled:true})

        if (isEnabled('serial') && !isConfigured('serial'))
            this.settings.interfaces.push( {name:'serial', enabled:true, protocol:'Daum Classic'})

        if (isEnabled('tcpip') && !isConfigured('tcpip'))
            this.settings.interfaces.push( {name:'tcpip', enabled:false, protocol:'Daum Premium', port:51955})

        if (isEnabled('wifi') && !isConfigured('wifi'))
            this.initWifiInterface()
    }

    protected doesAppSupportsWifi():boolean {
        const features = this.getAppState().getAppFeatures()
        const isEnabled = (i) => {
            if (features?.interfaces==='*')
                return true
            return features?.interfaces?.includes(i)
        }

        if (this.getAppChannel()==='mobile')
            return isEnabled('wifi')
        
        try {
            const version = this.getAppVersion()
            return semver.gte(version,'0.9.10')    
        }
        catch {
            return false
        }
    }

    protected getAppVersion():string {
        const {appInfo} = getBindings()
        return appInfo?.getAppVersion()??'0.0.0'
    }
    protected getAppChannel():string {
        const {appInfo} = getBindings()
        return appInfo?.getChannel()
    }

    protected isWindows():boolean {
        const {appInfo} = getBindings()

        // istanbul ignore next
        if (!appInfo) {
            return false
        }
        const os = appInfo.getOS()
        return os.platform==='win32'
    }

    protected isMobile():boolean {
        const {appInfo} = getBindings()

        // istanbul ignore next
        if (!appInfo) {
            return false
        }
        const channel = appInfo.getChannel()
        return channel==='mobile'
    }

    protected addWifiInterface():void {

        const wifiEnforcedVisible = this.getUserSettings().get('wifiEnforcedVisible',false)

        const enabled = !this.isWindows()
        const invisible = wifiEnforcedVisible ? false : !this.isWindows()

        this.settings.interfaces.push( {name:'wifi',enabled,invisible} )
        this.logEvent({message:'interface added',interface:'wifi', enabled})   
    }


    protected async removeLegacySettings() {

        this.getUserSettings().set('connections', 'removed',false) // old app versions will not respect NULL and wil loverwrite with previous content
        this.getUserSettings().set('gearSelection', 'removed',false) // old app versions will not respect NULL and wil loverwrite with previous content
        this.getUserSettings().set('preferences.gear','removed',false)            
        await this.getUserSettings().save()

        this.getUserSettings().set('connections',null,false)
        this.getUserSettings().set('gearSelection',null,false)
        this.getUserSettings().set('preferences.gear',null,false)
        await this.getUserSettings().save()

    }


    protected getDeviceConfigurationInfo():DeviceConfigurationInfo {
        const configuration:DeviceConfigurationInfo = {}

        try {
            const {capabilities=[],devices=[]} = this.settings;
            const {adapters} = this
    
            const info:CapabilityInformation[] = capabilities.map( c=> {

                const exclusion = this.findExclusion(c)

                const ci:CapabilityInformation = {

                    capability: c.capability,
                    disabled: c.disabled||false,
                    excluded: exclusion ? {reason:exclusion.reason, scope:exclusion.scope} : undefined,
                    devices: (c.devices??[]).filter( udid => devices.find( d=> d.udid===udid)).map( udid=>  {
                        const adapter = adapters[udid]
                        const device = devices.find( d=> d.udid===udid)
                        const mode = device.mode
                        const modeSetting = device.modes ? device.modes[mode] : undefined
                        const interfaceName = device.settings.interface as string
                        const name = device?.displayName??adapter?.getUniqueName()??adapter?.getName()
                        return { udid, name,interface:interfaceName, selected:udid===c.selected, mode, modeSetting}
                    })
                }
                return ci;
            })
            
    
    
            info.forEach( ci =>{
                const c:string = ci.capability.toString()
                configuration[c] = ci
            })
    
        }
        catch(err) {
            this.logError(err,'getDeviceConfigurationInfo')
        }

        return configuration;
    }

    protected emitCapabiltyChanged( capability?:ExtendedIncyclistCapability ) {
        const configuration = this.getDeviceConfigurationInfo()
        this.emit('capability-changed',configuration,capability)
    }
    
    protected emitInitialized() {

        const configuration = this.getDeviceConfigurationInfo()
        this.emit('initialized',configuration, this.settings.interfaces)
    }


    private selectSingleDevice(udid: string, capability: ExtendedIncyclistCapability) {
        this.addToCapability(udid, capability);

        // mark device udid as selected in capability, remove disabled flag
        const capSettings = this.settings.capabilities?.find(c => c.capability === capability);
        capSettings.selected = udid;
        if (capSettings.disabled)
            delete capSettings.disabled;
        if (capability!=='bike')
            this.removeExclusions({capability:capability as IncyclistCapability}) // a manual pick clears any exclusion on this capability
    }


    protected deleteFromDeviceList(udid:string) {
        // delete from all capabilities and devices and adapters list
        const {devices=[]} = this.settings||{}
        delete this.adapters[udid]

        const deviceIdx = devices.findIndex(d=>d.udid===udid)
        if (deviceIdx!==-1)  {
            devices.splice(deviceIdx,1)
        }
    }


    protected addToCapability( udid:string, capability: ExtendedIncyclistCapability) {

        if (capability==='bike')
            return;

        if (!this.settings)
            this.settings = {}
        if (!this.settings.capabilities)
            this.settings.capabilities= []
        
        const {capabilities} = this.settings;
        const record = capabilities.find(c=>c.capability===capability)
        if (!record) {
            capabilities.push( {capability, devices:[udid], selected:udid})
        }
        else if (!record.devices?.length) {
            record.devices.push(udid)
            record.selected = udid
        }            

        else if (!record.devices?.includes(udid)) {
            record.devices.push(udid)
        }            

    }


    protected isDisabled(capability:ExtendedIncyclistCapability): boolean {
        const info = this.getCapabilityInfo(capability)
        if (!info)
            return true;

        return info.disabled
    }

    protected getCapabilityInfo(capability:ExtendedIncyclistCapability): CapabilityListDetails {
        const {capabilities} = this.settings||{}
        const adapters=[]
        let selectedIdx

        if ( !capabilities)
            return {adapters,disabled:true};

        const found = capabilities.find( c => c.capability===capability)
        if (!found)
            return {adapters,disabled:true}

        const disabled = found.disabled
        found.devices.forEach( (udid,idx)=> {
            adapters.push( this.adapters[udid])
            if (found.selected===udid)
                selectedIdx=idx;
        })
        return {adapters,selectedIdx,disabled}
    }



    protected emitInterfaceChanged(ifName:string) {
        const setting = this.getInterfaceSettings(ifName)
        if (setting) {
            this.emit('interface-changed', ifName, setting, this.settings.interfaces)
        }
    }

    protected emitDeviceDeleted(settings:IncyclistDeviceSettings) {
        this.emit('device-deleted', settings)
    }

    reset() {
        super.reset()
        this.getDeviceAccess().off?.('device-announced', this.onDeviceAnnouncedHandler)
        this.twinControllers?.reset()
        this.twinControllers = undefined
        this.settings = undefined
        this.exclusions = []
        this.exclusionLeakLogged = false
    }

    protected getAdapterFromSetting(settings) {
        return this.getAdapterFactory().create(settings)
    }


    @Injectable
    protected getUserSettings() {
        return useUserSettings()
    }

    @Injectable
    protected getAdapterFactory() {
        return AdapterFactory
    }

    @Injectable
    protected getDevicesFeatureToggle() {
        return useFeatureToggle()
    }

    @Injectable
    protected getDirectConnectInterface() {
        return InterfaceFactory.create('wifi')
    }

    @Injectable
    protected getAppState() {
        return useAppState()
    }

    @Injectable
    protected getDeviceAccess() {
        return useDeviceAccess()
    }

}

export const useDeviceConfiguration = ()=> new DeviceConfigurationService()


