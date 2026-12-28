import { DeviceAccessService, useDeviceAccess } from "../access/service";
import { AddDeviceResult, AdapterInfo, CapabilityExclusion, CapabilityInformation, DeviceConfigurationInfo, DeviceConfigurationService, IncyclistDeviceSettings, InterfaceSetting, useDeviceConfiguration} from "../configuration";
import { CapabilityData, DevicePairingData, DevicePairingStatus, DeviceSelectState,  InternalPairingState,  PairingActivity, ScanKind, PairingProps, PairingSettings, PairingState, SelectDeviceMode, SelectionImpact, SelectionConflict, ConflictDismissal, ConflictResolution, SearchEndReason, SearchStatus  } from "./model";
import { isCapabilityActive } from "./capability";
import {  DeviceData,  DeviceSettings,  IncyclistCapability, IncyclistDeviceAdapter } from "incyclist-devices";
import { AdapterStateInfo, DeviceRideService, useDeviceRide } from "../ride";
import { getPairingStartTimeout } from "../ride/timeouts";
import clone from "../../utils/clone";
import { IncyclistService } from "../../base/service";
import { EnrichedInterfaceSetting } from "../access";
import { sleep } from "../../utils/sleep";
import { Injectable } from "../../base/decorators";
import { useUnitConverter } from "../../i18n";


const Units = [
    { capability:IncyclistCapability.HeartRate, unit:'bpm', value:'heartrate', decimals:0},
    { capability:IncyclistCapability.Power, unit:'W', value:'power', decimals:0},
    { capability:IncyclistCapability.Speed, unit:'km/h', value:'speed', decimals:1, convert:'speed'},
    { capability:IncyclistCapability.Cadence, unit:'rpm', value:'cadence', decimals:0},
]

// the Pairing page's search for devices during the open visit
interface SearchState {
    phase: 'none' | 'running' | 'ended'
    index: number
    // the rider asked for another search, which hasn't started yet
    requested: boolean
    startedAt?: number
    stopReason?: 'complete' | 'rider_stop'
    // when something to ride with was first found during the running search
    rideCapableSince?: number
    stopOfferTimer?: ReturnType<typeof setTimeout>
    // devices connected when the rider started another search: shown as connected while it runs
    carried: Set<string>
}

const getInterfaceSettings = (ifName,v) => {
    if(!v)
        return {}
    return v.find(i=>i.name===ifName)
}

export interface Services{
    configuration?: DeviceConfigurationService
    access?: DeviceAccessService
    ride?: DeviceRideService

}

/**
 * Service to be used by device pairing screens
 * 
 * Device pairing is required to select the devices to be used by the user and verify the connection to all selected devices/sensors and interfaces
 * 
 * If the user already has selected devices (in previous launches) and at least a SmartTrainer or PowerMeter is connected, 
 * then the service will just try to connect with the devices/sensors.
 * 
 * If there are no devices (no SmartTrainer/Powermeter) configured yet, then the service will trigger a full scan
 * 
 * The service also allows to enable/disable the Interfaces (ant, ble,serial, tcpip) that should be used for the scan and verifies the connection state of these interfaces.
 * If an interface gets disabled by the user, then all device/sensors on this interface are exluded from pairing/scanning
 * 
 * This service depends on
 *  - [DeviceConfiguration Service](./doc/classes/DeviceConfigurationService.md)
 *  - [DeviceAccess Service](./doc/classes/DeviceAccessService.md)
 *  - DeviceRide Service
 * 
 * 
 * 
 * @noInheritDoc
 * 
 */
export class DevicePairingService  extends IncyclistService{

    protected static _instance: DevicePairingService
    protected static checkCounter =0
    protected static scanCounter =0

    protected configuration: DeviceConfigurationService
    protected access: DeviceAccessService
    protected rideService: DeviceRideService
    protected pairingConfirmed: boolean = false


    // number of stopPairing()/stopScanning() calls that have not returned yet, see getActivity()
    protected stopOps = 0
    // Owner of the direct mode loop (run -> pair/scan -> run). A new Pairing visit gets a new token, which
    // ends the loops of the visit before - except for a running attempt that the new visit adopts
    protected loopToken:object = {}

    protected settings: PairingSettings={}
    protected state:InternalPairingState = { initialized:false, deleted:[]}
    protected deviceSelectState:DeviceSelectState|null = null

    // a selected capability that stays 'waiting' with nothing pairing or scanning is logged once per start
    protected static readonly STALLED_AFTER_MS = 30*1000
    protected stalledTimer?: ReturnType<typeof setTimeout>
    protected stalledLogged = false

    // an attempt that hasn't settled once its slowest device's own pairing timeout has passed by
    // this margin is dropped, so the loop never waits on a hung device start. Logged once per visit.
    protected static readonly ATTEMPT_HUNG_MARGIN_MS = 15*1000
    protected attemptHungLogged = false

    // direct mode: the loop's wait before its next attempt, which a reconnect request cuts short
    protected retryDelay?: { skip: ()=>void }
    // an attempt has ended, and the devices it didn't connect are still being stopped
    protected windingDownAttempt = false

    // whether a Pairing page visit is open - see setVisitOpen()
    protected visitOpen = false
    protected visitOpenedAt?: number

    // selection conflicts raised during the open visit, oldest first, one per device
    protected pendingConflicts: Array<{udid:string, conflict:SelectionConflict}> = []
    protected static conflictCounter = 0
    // the conflict steps of picks in a device list that the rider hasn't closed yet
    protected manualConflicts = new Map<string, {udid:string, capability:IncyclistCapability, conflict:SelectionConflict}>()
    // detection-triggered conflicts not yet shown: held back until none has arrived for a short
    // while, so a burst of detections opens one dialog, not a quick series of them
    protected settlingConflicts: Array<{udid:string, conflict:SelectionConflict}> = []
    protected conflictSettleTimer?: ReturnType<typeof setTimeout>
    protected static readonly CONFLICT_SETTLE_MS = 2000

    // the Pairing page's search for devices, while a visit is open - see getSearchStatus()
    protected static readonly SEARCH_DURATION_MS = { desktop: 60*1000, mobile: 30*1000 }
    protected static readonly STOP_OFFER_DELAY_MS = 2000
    protected search: SearchState = DevicePairingService.initialSearchState()


    protected onPairingStartedHandler = this.onPairingStarted.bind(this)
    protected onPairingSuccessHandler = this.onPairingSuccess.bind(this)
    protected onPairingErrorHandler = this.onPairingError.bind(this)
    protected onDeviceDataHandler = this.onDeviceData.bind(this)
    protected onScanningDataHandler 
    protected onInterfaceConfigChangedHandler  = this.onInterfaceConfigChanged.bind(this)
    protected onConfigurationUpdateHandler = this.onConfigurationUpdate.bind(this)
    protected onInterfaceStateChangedHandler = this.onInterfaceStateChanged.bind(this)
    protected onDeviceDetectedHandler = this.onDeviceDetected.bind(this)

    public usage: 'page' | 'direct' = 'direct'

    static getInstance():DevicePairingService{
        if (!DevicePairingService._instance)
        DevicePairingService._instance = new DevicePairingService()
        return DevicePairingService._instance
    }

    constructor( services?:Services) {

        super('Pairing')

        // inject external dependencies // LEGACY - remove !
        if (services) {
            this.configuration = services.configuration
            this.access = services.access
            this.rideService = services.ride
        }
        else {
            this.configuration = this.getDeviceConfiguration()
            this.access = this.getDeviceAccess()
            this.rideService = this.getDeviceRide()
        }

        this.state.initialized = false;
    }

   /**
     * Starts the pairing process
     * 
     * It will use the {@link DeviceConfigurationService} to read the current device and interface configuration
     * Depending on the device configuration, it will either trigger Pairing(connection with devices/sensors) 
     * or it will trigger a full scan. The full scan will timeout every 30s and will be repeated until either {@link stop} is called or sufficient devices were detected
     * 
     * @param onStateChanged callback to be called whenever the Pairing state changes which would require a re-rendering
     * 
     * @example 
     * const service = useDevicePairing()
     * service.start( (state:PairingState)=>{ 
     *   console.log('New State:', state)
     * })
     * 
     * @throws  
     * Does not throw errors
     * 
     * 
    */

    async start( onStateChanged: (newState:PairingState)=>void) {

        this.pairingConfirmed = false
        this.stalledLogged = false

        // an attempt that is still running from the visit before keeps the loop that drives it
        if (this.state.check?.promise===undefined)
            this.loopToken = {}
        
        if (this.state.stopped) {
            // cleanup on 2nd launch
            this.state.stopped = false;
            // `deleted` is not cleared here: a rider's per-capability delete is a saved choice (it's
            // written to settings), and its guard against auto-reselection is meant to last the whole
            // app session - not just until the Pairing page is next closed and reopened, which is what
            // `stopped` actually tracks (stop() sets it on every ordinary page close, not only on exit).
        }

        


        if (this.state.interfaces) {
            this.initConfigHandlers();  

            this.state.interfaces = this.access.enrichWithAccessState(this.state.interfaces);
        }

        try {
            await this.loadConfiguration();
            this.updateCapabilityConfig()
            this.adoptRunningAttempt()

            const alreadyInitialized =  this.settings.onStateChanged!==undefined && this.settings.onStateChanged!==null
            this.settings.onStateChanged = onStateChanged
    

            if (alreadyInitialized) {
                this.emitStateChange(this.state)
                this.emitStartStatus()
                return;
            }
               
    
            this.initConfigHandlers();  
            this.state.interfaces.forEach( i=> {
                if (!this.isInterfaceEnabled(i.name)  )
                    this.unselectOnInterface(i.name)
                    
            })
    
            
            this.emitStateChange(this.state)
            this.emitStartStatus()

            if (this.usage==='page')  {
                this.emit('page-ready')
            }
            else {
                this.run().catch( err=>{ this.logError(err,'start') })
            }


        }
        catch (err) { // istanbul ignore next
            this.logError(err,'start')
        }
    }

    protected async loadConfiguration() {
        await this.waitForInit();
        const { capabilities, interfaces } = this.getDeviceConfiguration().load();

        this.state.capabilities = this.mappedCapabilities(capabilities);
        this.state.interfaces = this.access.enrichWithAccessState(interfaces);
        this.state.canStartRide = this.getDeviceConfiguration().canStartRide();
        this.state.stopRequested = false;
        this.state.stopped = false;

        this.logCapabilities();
    }

    protected initConfigHandlers() {
        this.removeConfigHandlers()
        this.getDeviceConfiguration().on('interface-changed', this.onInterfaceConfigChangedHandler);
        this.getDeviceConfiguration().on('capability-changed', this.onConfigurationUpdateHandler);
        this.access.on('interface-changed', this.onInterfaceStateChangedHandler);
    }
    protected removeConfigHandlers() {
        this.getDeviceConfiguration().off('interface-changed', this.onInterfaceConfigChangedHandler);
        this.getDeviceConfiguration().off('capability-changed', this.onConfigurationUpdateHandler);
        this.access.off('interface-changed', this.onInterfaceStateChangedHandler);
    }

   /**
     * Stops the pairing process
     * 
     * Stop should be called as soon as the user leaves the Device Pairing Screen, as
     * this will free resources (event handlers) 
     * Also: The method will pause the devices, so that communication can be properly resumed once that ride is started/resumed
     * 
     * @example 
     * const service = useDevicePairing()
     * await service.stop())
     * 
     * @throws  
     * Does not throw errors
     * 
    */

   async stop(adapters:Array<string>=[],forExit:boolean=false ):Promise<void> {

        this.clearStalledTimer()
        const adapterFilter = adapters??[]

        if (!forExit) {
            this.logEvent({message:'Stop Pairing (Skip)'})
        }
        try {
            this.state.stopRequested = true;
            
            if (forExit)
                await this.stopForExit()
            else
                await this.leave()

            const adapters = this.state?.adapters??[]
            this.pauseAdapters(adapters.filter( a=> !adapterFilter.includes(a.udid)));

            this.removeConfigHandlers()
            this.settings = {}
            this.state.initialized = false
            this.state.waiting = false;
            // an attempt that is still running keeps its record (and finishes on its own), anything else is dropped
            if (forExit || this.state.check?.promise===undefined)
                this.state.check = null;
            this.state.scan = null;
            
            this.state.stopRequested = false;
            this.state.stopped = true
        }
        catch (err) { // istanbul ignore next
            this.logError(err,'stop')
        }          
    }

    async exit() {
        return await this.stop([],true)
    }

    // Leaving the Pairing page (Skip, Cancel, OK, Simulate): scans end, a pairing attempt whose device start
    // was already issued is left to finish, nothing new starts.
    protected async leave():Promise<void> {
        const inFlight = this.getActivity()
        this.logEvent({message:'leave pairing', attemptId:inFlight.pairing?.attemptId, scanId:inFlight.scanning?.scanId})
        this.discardPreparingAttempt()
        await this.stopScanning()
    }

    protected async stopForExit():Promise<void> {
        await this.stopScanning()
        await this._stop()
    }

    // an attempt record without a device start never starts anything after the leave
    protected discardPreparingAttempt() {
        if (this.state.check && this.state.check.promise===undefined) {
            if (this.state.check.to)
                clearTimeout(this.state.check.to)
            delete this.state.check
        }
    }

    /**
     * What the service is doing with the devices at the moment, independent of whether the Pairing page is open
     */
    getActivity():PairingActivity {
        const check = this.state?.check
        const scan = this.state?.scan
        return {
            pairing: check?.promise!==undefined && check.id!==undefined ? { attemptId:check.id, ageMs:Date.now()-(check.startedAt??Date.now()), udids:check.udids??[] } : undefined,
            scanning: scan?.id!==undefined ? { scanId:scan.id, kind:scan.kind } : undefined,
            stopping: this.stopOps>0
        }
    }

    protected async trackStop<T>(fn:()=>Promise<T>):Promise<T> {
        this.stopOps++
        try {
            return await fn()
        }
        finally {
            this.stopOps--
        }
    }

    // a running attempt of a visit that was left: shown as connecting again, and no second one is started
    protected adoptRunningAttempt() {
        const { pairing } = this.getActivity()
        if (!pairing)
            return

        const udids = pairing.udids
        const adapters = this.getDeviceConfiguration().getAdapters(false).filter( ai=>udids.includes(ai.udid))
        this.setPairingConnectState(adapters)
        this.logEvent({message:'pairing attempt adopted', attemptId:pairing.attemptId, ageMs:pairing.ageMs, platform:this.getPlatform()})
    }

    /**
     * Tells the service whether a Pairing page visit is open.
     *
     * Opening a visit clears every exclusion scoped `until-next-pairing`, so the rider's devices
     * are re-evaluated from scratch. That happens on every call with `true`, also when a visit is
     * already open, so a visit that was never closed (crash, fast navigation) can't keep one alive.
     *
     * While a visit is open, a device excluded as `not-available` keeps being tried, and is taken
     * back into use as soon as it connects. Without an open visit neither happens: a device that
     * connects in the background, e.g. during ride start, stays excluded.
     *
     * @param open `true` when the Pairing page opens, `false` when it is left
     */
    setVisitOpen(open:boolean):void {
        try {
            if (open) {
                this.visitOpenedAt ??= Date.now()
                this.getDeviceConfiguration().clearExclusions({scope:'until-next-pairing'})
                // a new visit gets its own automatic search; opening an already open visit again doesn't
                if (!this.visitOpen) {
                    this.resetSearch()
                    this.attemptHungLogged = false
                }
            }
            else {
                delete this.visitOpenedAt
                // the rider left without answering: the current selection is kept
                this.dismissPendingConflicts('left_page')
                if (this.search.phase==='running')
                    this.endSearch('left_page')
            }
            this.visitOpen = open
        }
        catch(err) {
            this.logError(err,'setVisitOpen')
        }
    }

    /**
     * The state of the Pairing page's search for devices.
     *
     * While a visit is open, a search is a bounded thing: it runs once when the page opens (if the
     * saved devices can't make the ride ready), and ends when Resistance, Power, Speed, Cadence and
     * Heartrate all hold a device (a switched-off one counts as filled), when its time is up, or
     * when the rider stops it. Nothing searches again until the rider asks via {@link searchAgain}.
     */
    getSearchStatus():SearchStatus {
        const running = this.search.phase==='running'
        const ended = this.search.phase==='ended'
        const rideCapableFound = this.isRideCapableFound()
        const trainerFound = this.isTrainerFound()
        const missing = this.getMissingSearchCapabilities()

        const since = this.search.rideCapableSince
        const canStop = running && rideCapableFound && missing.length>0 && since!==undefined
            && Date.now()-since >= DevicePairingService.STOP_OFFER_DELAY_MS
        const canSearchAgain = ended && !trainerFound && !this.isScanning()

        return { running, ended, index:this.search.index, rideCapableFound, trainerFound, canStop, canSearchAgain, missing }
    }

    /**
     * Ends the running search, keeping every device found so far. Does nothing if no search is running.
     */
    stopSearch():void {
        try {
            if (this.search.phase!=='running')
                return
            this.search.stopReason = 'rider_stop'
            this.stopSearchScan()
        }
        catch(err) {
            this.logError(err,'stopSearch')
        }
    }

    /**
     * Starts another search after the last one ended. Devices that are connected stay shown as
     * connected while it runs, even though the search briefly stops them, and they are started
     * again once it ends.
     */
    searchAgain():void {
        try {
            if (!this.visitOpen || this.search.phase!=='ended' || this.isScanning())
                return

            const fromState = this.state.canStartRide ? 'ready_without_trainer' : 'nothing_found'
            this.logEvent({message:'pairing search again', fromState, searchIndex:this.search.index+1})

            this.search.phase = 'none'
            this.search.requested = true
            this.search.carried = new Set( (this.state.capabilities??[])
                .filter( c=> c.selected && c.connectState==='connected')
                .map( c=>c.selected))

            if (this.usage==='page')
                this.emit('search-again')
            else
                this.run().catch( err=>{ this.logError(err,'searchAgain') })
        }
        catch(err) {
            this.logError(err,'searchAgain')
        }
    }

    /**
     * Asks for the next connection attempt now. An attempt that is already running, or still
     * stopping the devices it didn't connect, is joined: nothing is cancelled and nothing else is
     * started, and the loop's own next attempt follows as usual. Between attempts, the next one
     * starts at once, exactly as the pairing loop would start it, so it tries the same devices and
     * leaves connected ones alone. Does nothing once pairing has nothing left to do.
     *
     * @returns the capabilities the attempt covers: the selected, switched-on ones that aren't connected
     */
    reconnectNow():IncyclistCapability[] {
        try {
            if (this.isPairingSettled())
                return []
            const capabilities = this.getReconnectCapabilities()
            if (!this.isPairing() && !this.windingDownAttempt)
                this.startNextAttempt()
            return capabilities
        }
        catch(err) {
            this.logError(err,'reconnectNow')
            return []
        }
    }

    protected getReconnectCapabilities():IncyclistCapability[] {
        return (this.state.capabilities??[])
            .filter( c=> isCapabilityActive(c) && c.connectState!=='connected')
            .map( c=> c.capability)
    }

    // page mode: the state machine's own retry; direct mode: the loop's pending retry, now
    protected startNextAttempt():void {
        if (this.usage==='page') {
            this.emit('retry')
            return
        }
        if (this.retryDelay)
            this.retryDelay.skip()
        else
            this.run().catch( err=>{ this.logError(err,'reconnectNow') })
    }

    /**
     * Whether the pairing loop may start a search now: always while no visit is open, and while a
     * visit is open only until its search has ended.
     */
    isSearchAllowed():boolean {
        return !this.visitOpen || this.search.phase!=='ended'
    }

    /**
     * Whether a search is running or the rider asked for one, so the pairing loop has to keep
     * searching even though the devices found so far may already be enough to ride.
     */
    isSearchPending():boolean {
        if (!this.visitOpen)
            return false
        return this.search.phase==='running' || (this.search.phase==='none' && this.search.requested)
    }

    protected static initialSearchState():SearchState {
        return { phase:'none', index:0, requested:false, carried:new Set() }
    }

    protected resetSearch():void {
        this.clearStopOfferTimer()
        this.search = DevicePairingService.initialSearchState()
    }

    protected getSearchDuration():number {
        const {desktop,mobile} = DevicePairingService.SEARCH_DURATION_MS
        return this.usage==='page' ? mobile : desktop
    }

    protected getPlatform():'desktop'|'mobile' {
        return this.usage==='page' ? 'mobile' : 'desktop'
    }

    // whether a scan belongs to the page's search (not to a device list, and only while a visit is open)
    protected isSearchScan(props:PairingProps):boolean {
        return this.visitOpen && !props.enforcedScan && !props.deviceList && !this.deviceSelectState
    }

    protected beginSearch():void {
        this.search.phase = 'running'
        this.search.index++
        this.search.requested = false
        this.search.startedAt = Date.now()
        delete this.search.stopReason
        delete this.search.rideCapableSince
        this.updateSearchProgress()
    }

    /**
     * Starts the search if it hasn't started yet, and ends it if its time is up.
     * @returns whether a scan should run for the search now
     */
    protected prepareSearchScan():boolean {
        if (this.search.phase==='ended')
            return false
        if (this.search.phase==='none')
            this.beginSearch()

        if (this.getSearchRemaining()<=0) {
            this.endSearch('time')
            return false
        }
        return true
    }

    protected getSearchRemaining():number {
        const elapsed = Date.now() - (this.search.startedAt ?? Date.now())
        return this.getSearchDuration() - elapsed
    }

    // a scan of the search has finished: decide whether the search ended, or the scan was only interrupted
    protected onSearchScanDone():void {
        if (this.search.phase!=='running')
            return
        if (this.search.stopReason) {
            this.endSearch(this.search.stopReason)
            return
        }
        // a small tolerance, as the interfaces' timers don't fire to the millisecond
        if (this.getSearchRemaining()<=500)
            this.endSearch('time')
    }

    protected endSearch(via:SearchEndReason):void {
        const startedAt = this.search.startedAt
        this.search.phase = 'ended'
        delete this.search.stopReason
        this.clearStopOfferTimer()

        this.restoreCarriedDevices()

        const capabilities = this.state.capabilities??[]
        this.logEvent({
            message:'pairing search ended',
            via,
            searchIndex: this.search.index,
            foundCapabilities: capabilities.filter( c=>c.selected).map( c=>c.capability).join(','),
            missingCapabilities: this.getMissingSearchCapabilities().join(','),
            trainerFound: this.isTrainerFound(),
            durationMs: startedAt===undefined ? 0 : Date.now()-startedAt,
            platform: this.getPlatform(),
        })
        this.emitStateChange()
    }

    // devices that were connected before a repeated search have been stopped by it: hand them back to
    // pairing so they are started again before the ride is ready
    protected restoreCarriedDevices():void {
        const carried = this.search.carried
        this.search.carried = new Set()
        if (carried.size===0)
            return

        const adapters = this.state.adapters??[]
        ;(this.state.capabilities??[]).forEach( c=> {
            if (!c.selected || !carried.has(c.selected))
                return
            const adapter = adapters.find( ai=>ai.udid===c.selected)?.adapter
            if (!adapter?.isStarted())
                c.connectState = 'waiting'
        })
    }

    protected isCarried(udid:string|undefined):boolean {
        return this.search.phase!=='ended' && udid!==undefined && this.search.carried.has(udid)
    }

    protected stopSearchScan():void {
        this.stopScanning().catch( err=>{ this.logError(err,'stopSearchScan') })
    }

    // called whenever the found devices may have changed while a search runs
    protected updateSearchProgress():void {
        if (this.search.phase!=='running')
            return

        if (this.getMissingSearchCapabilities().length===0) {
            if (!this.search.stopReason) {
                this.search.stopReason = 'complete'
                this.stopSearchScan()
            }
            return
        }

        if (this.search.rideCapableSince===undefined && this.isRideCapableFound()) {
            this.search.rideCapableSince = Date.now()
            // let the page know once Stop searching becomes available
            this.clearStopOfferTimer()
            this.search.stopOfferTimer = setTimeout( ()=>{
                delete this.search.stopOfferTimer
                this.emitStateChange()
            }, DevicePairingService.STOP_OFFER_DELAY_MS)
        }
    }

    protected clearStopOfferTimer():void {
        if (this.search?.stopOfferTimer)
            clearTimeout(this.search.stopOfferTimer)
        if (this.search)
            delete this.search.stopOfferTimer
    }

    // a slot counts as filled if it holds a device or the rider switched it off; Controller never counts
    protected getMissingSearchCapabilities():IncyclistCapability[] {
        return DevicePairingService.SEARCH_CAPABILITIES.filter( capability=> {
            const c = this.getCapability(capability)
            return !c?.selected && !c?.disabled
        })
    }

    protected static readonly SEARCH_CAPABILITIES:IncyclistCapability[] = [
        IncyclistCapability.Control, IncyclistCapability.Power, IncyclistCapability.Speed,
        IncyclistCapability.Cadence, IncyclistCapability.HeartRate,
    ]

    protected isRideCapableFound():boolean {
        return [IncyclistCapability.Control, IncyclistCapability.Power, IncyclistCapability.Speed]
            .some( capability=> {
                const c = this.getCapability(capability)
                return Boolean(c?.selected) && !c?.disabled
            })
    }

    // a switched-off Resistance counts as found: the rider said they don't use a trainer
    protected isTrainerFound():boolean {
        const control = this.getCapability(IncyclistCapability.Control)
        return Boolean(control?.selected) || Boolean(control?.disabled)
    }

    /**
     * The selection conflicts raised during the open visit that the rider hasn't answered yet,
     * oldest first, one per device.
     */
    getPendingConflicts():SelectionConflict[] {
        return this.pendingConflicts.map( e=> clone(e.conflict))
    }

    /**
     * Answers a pending conflict: the device replaces the current one in each of the `replace`
     * capabilities, and every other row keeps the current device.
     *
     * The rows are checked again now, so a capability whose slot no longer holds a different
     * device (it was changed since the conflict was raised) is left alone. The selection itself
     * goes through {@link selectDevice}'s object mode.
     *
     * @param id the conflict's `id`
     * @param replace the capabilities in which the device should replace the current one
     * @param via `done` when the rider confirmed the choices; otherwise how it was closed - the
     * choices made so far apply either way, the same as {@link commitManualConflict}
     */
    async resolveConflict(id:string, replace:IncyclistCapability[], via:'done'|ConflictDismissal='done'):Promise<void> {
        try {
            const entry = this.takePendingConflict(id)
            if (!entry)
                return

            const {udid, conflict} = entry
            const toReplace = this.getReplaceableRows(udid, conflict, replace)

            if (toReplace.length>0) {
                const [first,...rest] = toReplace
                await this.selectDevice(first, udid, {others:'fill-empty', replace:rest})
            }
            this.logConflictResolved(conflict, via, toReplace.length)
        }
        catch(err) {
            this.logError(err,'resolveConflict')
        }
    }

    /**
     * Closes a pending conflict without changing anything: the current device is kept in every row.
     *
     * @param id the conflict's `id`
     * @param via whether the rider dismissed it, or left the page without answering
     */
    dismissConflict(id:string, via:ConflictDismissal='dismissed'):void {
        try {
            const entry = this.takePendingConflict(id)
            if (entry)
                this.logConflictResolved(entry.conflict, via, 0)
        }
        catch(err) {
            this.logError(err,'dismissConflict')
        }
    }

    /**
     * Checks the pending conflicts again after the rider changed a selection somewhere other than in
     * the conflict itself (a pick in a device list, a switch, a delete). A row whose slot no longer
     * holds a different device - it now holds the conflicting device, is empty, or is switched off -
     * drops out. A conflict with no rows left is removed and logged as `superseded`. Rows are never
     * added and no conflict is raised here; the rest of the queue keeps its order.
     *
     * @param changed the capabilities whose selection changed; every pending conflict is checked if not given
     */
    reevaluatePendingConflicts(changed?:IncyclistCapability[]):void {
        try {
            this.pendingConflicts = this.pendingConflicts.filter( entry=> this.reevaluateConflict(entry, changed))
        }
        catch(err) {
            this.logError(err,'reevaluatePendingConflicts')
        }
    }

    // whether the entry is still pending; its rows are narrowed to the ones that still conflict
    protected reevaluateConflict(entry:{udid:string, conflict:SelectionConflict}, changed?:IncyclistCapability[]):boolean {
        const {udid, conflict} = entry
        const asked = conflict.conflicts.map( c=>c.capability)
        if (changed && !asked.some( c=>changed.includes(c)))
            return true

        const current = this.computeSelectionImpact(udid, asked).conflicts
        if (current.length===0) {
            this.logConflictResolved(conflict, 'superseded', 0)
            return false
        }
        conflict.conflicts = current
        return true
    }

    /**
     * Starts the conflict step of a pick in a device list: what picking `udid` for `capability` would
     * take from slots that hold a different device. Nothing changes yet; the step ends with
     * {@link commitManualConflict}.
     *
     * @param capability the capability whose list the device was picked in
     * @param udid the picked device
     * @returns the conflict to ask about, or `undefined` if the pick takes nothing from another device
     */
    startManualConflict(capability:IncyclistCapability, udid:string):SelectionConflict|undefined {
        try {
            const {filled, conflicts} = this.previewSelectDevice(capability, udid)
            if (conflicts.length===0)
                return undefined

            const deviceName = this.getCapabilityDevice(capability,udid)?.name
                ?? this.getDeviceConfiguration().getAdapter(udid)?.getUniqueName() ?? ''
            const conflict:SelectionConflict = {id:this.nextConflictId(udid), origin:'manual', deviceName, filled, conflicts}
            this.manualConflicts.set(conflict.id, {udid, capability, conflict})
            this.logConflictShown(conflict, conflicts.length, 0)
            return clone(conflict)
        }
        catch(err) {
            this.logError(err,'startManualConflict')
            return undefined
        }
    }

    /**
     * Ends the conflict step of a pick in a device list: the device is selected for the capability it
     * was picked for, fills every slot that is empty now, and replaces the current device only in the
     * `replace` rows. A row whose slot changed since the step started is left alone.
     *
     * @param id the conflict's `id`
     * @param replace the capabilities in which the picked device should replace the current one
     * @param via `done` when the rider confirmed the choices; otherwise how the step was closed - the
     * choices made so far apply either way
     */
    async commitManualConflict(id:string, replace:IncyclistCapability[], via:'done'|ConflictDismissal='done'):Promise<void> {
        try {
            const entry = this.manualConflicts.get(id)
            if (!entry)
                return
            this.manualConflicts.delete(id)

            const {udid, capability, conflict} = entry
            const toReplace = this.getReplaceableRows(udid, conflict, replace)
            await this.selectDevice(capability, udid, {others:'fill-empty', replace:toReplace})
            this.logConflictResolved(conflict, via, toReplace.length)
        }
        catch(err) {
            this.logError(err,'commitManualConflict')
        }
    }

    // the rows to replace that still conflict at commit time; rows whose slot changed since the
    // conflict was raised are left alone, and logged as stale
    protected getReplaceableRows(udid:string, conflict:SelectionConflict, replace:IncyclistCapability[]):IncyclistCapability[] {
        const asked = conflict.conflicts.map( c=>c.capability)
        const stillConflicting = new Set(this.computeSelectionImpact(udid, asked).conflicts.map( c=>c.capability))

        const stale = asked.filter( c=> !stillConflicting.has(c)).length
        if (stale>0)
            this.logEvent({message:'device select conflict stale', origin:conflict.origin, conflictCount:stale})

        return (replace??[]).filter( c=> stillConflicting.has(c))
    }

    protected dismissPendingConflicts(via:ConflictDismissal):void {
        const pending = this.pendingConflicts
        this.pendingConflicts = []
        pending.forEach( e=> { this.logConflictResolved(e.conflict, via, 0) })
        // anything still settling was never shown, so there's nothing to log - just drop it
        this.clearConflictSettleTimer()
    }

    protected takePendingConflict(id:string):{udid:string, conflict:SelectionConflict}|undefined {
        const idx = this.pendingConflicts.findIndex( e=>e.conflict.id===id)
        if (idx===-1)
            return undefined
        const [entry] = this.pendingConflicts.splice(idx,1)
        return entry
    }

    /**
     * A detected device was added: logs the empty slots it filled, and raises a conflict for the
     * slots it's newly known for that already hold a different device. Capabilities it was
     * retracted from again (deleted earlier in this session) are left out of both.
     */
    protected onDeviceAdded(udid:string, added:AddDeviceResult, retracted:IncyclistCapability[]):void {
        try {
            const autoSelected = added.autoSelected.filter( a=> !retracted.includes(a.capability))
            autoSelected.forEach( a=> {
                this.logEvent({message:'device auto selected', capability:a.capability, rule:a.rule, visitOpen:this.visitOpen})
            })

            const newlyKnown = added.newlyKnown.filter( c=> !retracted.includes(c))
            this.raiseDetectionConflict(udid, newlyKnown, autoSelected.map( a=>a.capability))
        }
        catch(err) {
            this.logError(err,'onDeviceAdded')
        }
    }

    // only a device that's newly known for a capability is asked about it, so a device already known
    // for it is never asked again; nothing is replaced until the rider answers
    protected raiseDetectionConflict(udid:string, newlyKnown:IncyclistCapability[], filled:IncyclistCapability[]):void {
        if (newlyKnown.length===0)
            return

        const {conflicts} = this.computeSelectionImpact(udid, newlyKnown)
        if (conflicts.length===0)
            return

        const deviceName = this.getCapabilityDevice(newlyKnown[0],udid)?.name
            ?? this.getDeviceConfiguration().getAdapter(udid)?.getUniqueName() ?? ''

        if (!this.visitOpen) {
            // no page to ask on: keep the current selection, as if the rider had left the page
            const conflict:SelectionConflict = {id:this.nextConflictId(udid), origin:'detection', deviceName, filled, conflicts}
            this.logConflictShown(conflict, conflicts.length, 0)
            this.logConflictResolved(conflict, 'left_page', 0)
            return
        }

        // held back until none has arrived for a short while: a burst (typically only on the first
        // visit a rider's devices are all seen) opens one dialog, not a quick series of them
        this.mergeIntoConflictList(this.settlingConflicts, udid, deviceName, filled, conflicts)
        if (this.conflictSettleTimer)
            clearTimeout(this.conflictSettleTimer)
        this.conflictSettleTimer = setTimeout( ()=> { this.settleDetectionConflicts() }, DevicePairingService.CONFLICT_SETTLE_MS)
        this.conflictSettleTimer.unref?.()
    }

    // moves every conflict that settled into the visible queue, oldest first, and shows the first one
    protected settleDetectionConflicts():void {
        delete this.conflictSettleTimer
        const settled = this.settlingConflicts
        this.settlingConflicts = []

        settled.forEach( ({udid, conflict}) => {
            const merged = this.mergeIntoConflictList(this.pendingConflicts, udid, conflict.deviceName, conflict.filled, conflict.conflicts)
            this.logConflictShown(merged, merged.conflicts.length, this.pendingConflicts.length-1)
            this.emit('selection-conflict', clone(merged))
        })
    }

    protected clearConflictSettleTimer():void {
        if (this.conflictSettleTimer)
            clearTimeout(this.conflictSettleTimer)
        delete this.conflictSettleTimer
        this.settlingConflicts = []
    }

    // one entry per device: a device that raises another conflict in the same visit gets its rows added to its entry
    protected mergeIntoConflictList(list:Array<{udid:string, conflict:SelectionConflict}>, udid:string, deviceName:string, filled:IncyclistCapability[], conflicts:SelectionConflict['conflicts']):SelectionConflict {
        const existing = list.find( e=>e.udid===udid)?.conflict
        if (!existing) {
            const conflict:SelectionConflict = {id:this.nextConflictId(udid), origin:'detection', deviceName, filled, conflicts}
            list.push({udid, conflict})
            return conflict
        }

        filled.filter( c=> !existing.filled.includes(c)).forEach( c=> existing.filled.push(c))
        conflicts.filter( c=> !existing.conflicts.some( e=>e.capability===c.capability)).forEach( c=> existing.conflicts.push(c))
        return existing
    }

    protected nextConflictId(udid:string):string {
        return `${udid}:${++DevicePairingService.conflictCounter}`
    }

    // capability names and counts only: device names are never logged
    protected logConflictShown(conflict:SelectionConflict, conflictCount:number, queued:number):void {
        this.logEvent({
            message:'device select conflict shown',
            origin: conflict.origin,
            conflictCount,
            conflictCapabilities: conflict.conflicts.map( c=>c.capability).join(','),
            queued,
        })
    }

    protected logConflictResolved(conflict:SelectionConflict, resolution:ConflictResolution, replacedCount:number):void {
        this.logEvent({
            message:'device select conflict resolved',
            origin: conflict.origin,
            resolution,
            replacedCount,
            conflictCount: conflict.conflicts.length,
        })
    }

    /**
     * Whether pairing has nothing left to do: every active capability is connected, and no device
     * excluded as `not-available` is still being waited for while a visit is open.
     *
     * Both pairing modes use this to decide whether to keep trying, so they agree on it.
     */
    isPairingSettled():boolean {
        return this.checkPairingComplete() && !this.isAwaitingExcludedDevice()
    }

    /** Whether a visit is open and a device excluded as `not-available` should still be tried. */
    protected isAwaitingExcludedDevice():boolean {
        if (!this.visitOpen)
            return false
        return this.getRevertableExclusions().length>0
    }

    protected getRevertableExclusions(udid?:string):CapabilityExclusion[] {
        return this.getDeviceConfiguration().getExclusions()
            .filter( e=> e.reason==='not-available' && (udid===undefined || e.udid===udid))
    }

    /**
     * A device excluded as `not-available` has connected. If a visit is open, it's taken back into
     * use for every capability it was excluded from.
     */
    protected revertExclusionsOnConnect(udid:string):void {
        try {
            if (!this.visitOpen || !udid)
                return

            const reverted = this.getRevertableExclusions(udid)
            if (reverted.length===0)
                return

            const configuration = this.getDeviceConfiguration()
            reverted.forEach( e=> { configuration.includeCapability(e.capability) })

            const now = Date.now()
            const since = Math.min(...reverted.map(e=>e.since))
            this.logEvent({
                message:'pairing fallback reverted',
                msSinceOpen: this.visitOpenedAt===undefined ? undefined : now-this.visitOpenedAt,
                msSinceFallback: now-since,
            })
            this.emit('exclusion-reverted', {udid, capabilities: reverted.map(e=>e.capability)})
        }
        catch(err) {
            this.logError(err,'revertExclusionsOnConnect')
        }
    }

    /**
     * The adapters of excluded devices that are still trying to connect. A device that is still in
     * use for a capability that isn't excluded is not included.
     */
    protected getExcludedPairingAttempts():AdapterInfo[] {
        try {
            const configuration = this.getDeviceConfiguration()
            const excluded = new Set(configuration.getExclusions().map(e=>e.udid))
            if (excluded.size===0)
                return []

            const inUse = new Set(configuration.getSelectedDevices().map(d=>d.selected))
            return (this.state?.adapters??[])
                .filter( ai=> excluded.has(ai.udid) && !inUse.has(ai.udid) && !ai.adapter?.isStarted())
        }
        catch(err) {
            this.logError(err,'getExcludedPairingAttempts')
            return []
        }
    }

    protected async stopPairingAttempts(adapters:AdapterInfo[]):Promise<void> {
        await Promise.allSettled( adapters.map( ai=> ai.adapter.stop()))
    }


    async prepareStart(adapterFilter:Array<string>=[]):Promise<void> {
        const stillPairing = this.isPairing()
        const stillScanning = this.isScanning()
        const adapters = this.state?.adapters??[]

        this.logEvent({message:'Stop Pairing (OK)', stillPairing,stillScanning})
        try {
            this.pauseAdapters(adapters.filter( a=> !adapterFilter.includes(a.udid)));

            // the ride won't use an excluded device, so a connection attempt still running for one is stopped
            const excludedAttempts = this.getExcludedPairingAttempts()
            if (excludedAttempts.length>0)
                await this.stopPairingAttempts(excludedAttempts)

            // Pairing is intentionally left running in the background here: the user is only
            // skipping the pairing *page*, not asking to abandon devices that may still connect.
            // Do NOT remove the pairing callbacks or discard state.check while a pairing operation
            // is genuinely in flight - they are the only way the background operation can still
            // update this.state.capabilities and be recognized as already-paired (via
            // isPairing()/checkPairingComplete()) if the Devices page is reopened before it completes.

            this.discardPreparingAttempt()
            await this.stopScanning()

            this.removeConfigHandlers()
            this.settings = {}
            this.state.initialized = false
            this.state.waiting = false;
            if (!stillPairing || this.state.check?.promise===undefined) {
                this.state.check = null;
            }
            this.state.scan = null;
            this.state.stopRequested = false;
            this.state.stopped = true
        }
        catch (err) { // istanbul ignore next
            this.logError(err,'prepareStart')
        }          
    }

   /**
     * Starts a device selection
     * 
     * Incyclist UI provides a screen to select a device/sensor of a certain capability (Control, Power, Heartrate, Speed, Cadence)
     * When this screen is shown, the service will automatically perform a background scan (no timeout)
     * to add any devices that can be detected
     * 
     * This method should be called to trigger this process. 
     * 
     * Whenever this is called, any ongoing pairing (initiated by {@link start}) will be stopped and restarted once {@link stopDeviceSelection} or {@link selectDevice} has been called
     * 
     * [!WARNING] There can be only one active device selection process. Calling this method twice without subsequent calls to {@link stopDeviceSelection} or {@link selectDevice} will lead to an unpredicated state
     * 
     * @param capability the capability to be managed <br><br> One of ( 'control', 'power', 'heartrate', 'speed', 'cadence')
     * @param onDeviceSelectStateChanged callback to be called whenever the content of the device list has changed and a re-render is required
     * 
     * @returns The initial state 
     * 
     * @example 
     * const service = startDeviceSelection(IncyclistCapability.Control, (state) => {
     *    console.log( 
     *         'Capability:', state.capability, 
     *         'Devices:', state.devices.map(d=>d.name).join(',') 
     *    )
     * })
     * 
     * @throws  
     * Does not throw errors
     * 
    */
   startDeviceSelection(capability:IncyclistCapability,onDeviceSelectStateChanged:(newState:DeviceSelectState)=>void):DeviceSelectState {

        try {
            // opening the list to browse does not switch the capability back on by itself: only
            // picking a device (select()) or the tile's own toggle (disableCapability(,false)) does
            const capabilityData = this.getCapability(capability)

            this.settings = Object.assign( this.settings||{}, {onDeviceSelectStateChanged,capabilityForScan:capability})
            const devices = capabilityData?.devices||[]
            // a device deleted from this capability still shows here - deleting only stops it from
            // being picked automatically again, never from being picked deliberately
            const available = devices.filter( d=> this.isInterfaceEnabled(d.interface))

            const startScan = async () => {
                if( devices.length>0)
                    await this.stopAdaptersWithCapability(capability)

                // awaited: run() below checks isPairing() itself and would otherwise trigger its own,
                // redundant concurrent stopPairing() call for the same device
                await this.stopPairing().catch( err=>{ this.logError(err, 'startDeviceSelection') })
                this.emitStateChange({capabilities:this.state.capabilities})

                if( devices.length>0)
                    await this.stopAdaptersWithCapability(capability)

                await this.run({enforcedScan:true} )
            }

            this.deviceSelectState = {capability, devices:available}

            if (devices.length===0) {
                startScan().catch( err=>{ this.logError(err, 'startDeviceSelection') })
            }
            else {

                this.pauseScanDelay()
                  .then( ()=> {
                    if (this.deviceSelectState)
                        return startScan()
                })
                  .catch( err=>{ this.logError(err, 'startDeviceSelection') })
            }

            return this.deviceSelectState
        }
        catch (err) { // istanbul ignore next
            this.logError(err, 'startDeviceSelection')
            return {capability, devices:[]}
        }
    }

   /**
     * Stops the device selection process
     * 
     * Stop should be called as soon as the user closes the device selection screen. This will stop the current scan and will free all resources (event handlers) 
     * 
     * This method will also automatically restart the pairing process
     * 
     * @example 
     * const service = useDevicePairing()
     * await service.stopDeviceSelection())
     * 
     * @throws  
     * Does not throw errors
     * 
    */
   async stopDeviceSelection() {
        try {
            return await this._stopDeviceSelection( !this.isPairing())
        }
        catch (err) { // istanbul ignore next
            this.logError(err, 'stopDeviceSelection')
        }
    }

   /**
     * Should be called when the user has selcted a device. This device will then become the active(selected) device for this capability.
     * Typically the UI will close the Device selectio screen. Therefore, this method will also internally call {@link stopDeviceSelection}
     * 
     * This method will also automatically restart the pairing process
     * 
     * @param capability the capability to be managed <br><br> One of ( 'control', 'power', 'heartrate', 'speed', 'cadence')
     * @param udid The unique device ID of the device to be selected
     * @param mode `true` selects the device for every capability it supports (today's "for all"), `false` (default)
     * this slot only, and `{others:'fill-empty', replace}` fills whatever is empty and replaces only the named
     * capabilities - both re-evaluated at commit, see {@link previewSelectDevice}
     *
     * @example
     * const service = useDevicePairing()
     * await service.selectDevice('control,'508c6bf1-3f2f-4e8d-bcef-bc1910bd2f07', true)
     *
     * @throws
     * Does not throw errors
     *
    */
   async selectDevice(capability:IncyclistCapability,udid:string, mode:SelectDeviceMode=false):Promise<void> {

        let changed:boolean = false;

        try {
            const adapter = this.getDeviceAdapter(udid)
            if (!adapter)
                return;

            if (mode===true) {
                const capabilities = adapter.getCapabilities().filter( name=> this.wouldChangeCapability(name,udid) )

                capabilities.forEach( (c,idx) => {
                    const shouldEmit = (idx===capabilities.length-1)
                    const wasChanged = this.selectCapabilityDevice(c,udid,shouldEmit)
                    changed = changed || wasChanged
                })
            }
            else if (mode && typeof mode==='object') {
                changed = this.selectDeviceObjectMode(capability,udid,mode)
            }
            else {
                changed = this.selectCapabilityDevice(capability,udid)
            }

            if (changed) {
                this.emitStateChange({capabilities:this.state.capabilities})

            }

            this.checkCanStart()
            await this._stopDeviceSelection(changed)

        }
        catch (err) { // istanbul ignore next
            this.logError(err, 'selectDevice',{capability,udid,mode})
        }
    }

    /**
     * What picking `udid` for `capability` would also do to the device's other capabilities:
     * which empty slots it would fill, which already hold it, and which hold a different device.
     * Skips a capability that's `disabled` or has this udid on its session delete list - the
     * object mode never touches those either, see {@link selectDeviceObjectMode}.
     */
    previewSelectDevice(capability:IncyclistCapability, udid:string):SelectionImpact {
        const adapter = this.getDeviceAdapter(udid)
        if (!adapter)
            return {filled:[], unchanged:[], conflicts:[]}

        const candidates = adapter.getCapabilities().filter( c=> c!==capability )
        return this.computeSelectionImpact(udid,candidates)
    }

    /**
     * Classifies each of `candidateCapabilities` by what picking `udid` for it would do right
     * now: empty (`filled`), already this device (`unchanged`), or holding a different device
     * (`conflicts`). Shared by the manual preview above and, later, by detection - manual passes
     * every other capability the device supports, detection passes only the ones it's newly
     * known for.
     */
    protected computeSelectionImpact(udid:string, candidateCapabilities:IncyclistCapability[]):SelectionImpact {
        const filled: IncyclistCapability[] = []
        const unchanged: IncyclistCapability[] = []
        const conflicts: Array<{capability:IncyclistCapability, currentName:string}> = []

        candidateCapabilities.forEach( capability => {
            const c = this.getCapability(capability)
            if (!c || c.disabled)
                return

            if (c.selected===udid)
                unchanged.push(capability)
            else if (!c.selected) {
                // an empty slot only auto-fills; a capability the device was deleted from stays
                // empty here, but can still be reached directly (a tile, its own device list)
                if (!this.isOnDeletedList(capability,udid))
                    filled.push(capability)
            }
            else
                // occupied by a different device: always offered as a row the rider can choose to
                // use, even if this device was deleted from the capability before - the explicit
                // "Use" choice below is never blocked by an earlier delete
                conflicts.push({capability, currentName:c.deviceName})
        })

        return {filled, unchanged, conflicts}
    }

    /**
     * Selects `udid` for `capability`, then, for every other capability the device supports:
     * skips it if `disabled` or on this device's session delete list, otherwise fills it if
     * empty or replaces it if named in `mode.replace` - read fresh here rather than from a
     * caller's earlier {@link previewSelectDevice}, so a slot filled in the meantime is kept.
     */
    protected selectDeviceObjectMode(capability:IncyclistCapability, udid:string, mode:{others:'fill-empty', replace:IncyclistCapability[]}):boolean {
        const adapter = this.getDeviceAdapter(udid)
        const toFill = adapter.getCapabilities().filter( c=> {
            if (c===capability)
                return false
            const current = this.getCapability(c)
            if (!current || current.disabled)
                return false

            const isEmpty = !current.selected
            const shouldReplace = mode.replace.includes(c)
            // the rider explicitly chose "Use" for this row - a deliberate pick, never blocked by an
            // earlier delete. Filling an empty slot along the way is still auto-fill, and stays gated.
            if (shouldReplace)
                return true
            return isEmpty && !this.isOnDeletedList(c,udid)
        })

        // only the last select of the batch emits: every earlier one would be overwritten anyway by
        // the state refresh that emit triggers, and the config itself is already fully updated by
        // the time it fires
        const primaryIsLast = toFill.length===0
        let changed = this.selectCapabilityDevice(capability,udid,primaryIsLast)

        toFill.forEach( (c,idx) => {
            const isLast = idx===toFill.length-1
            const wasChanged = this.selectCapabilityDevice(c,udid,isLast)
            changed = changed || wasChanged
        })

        return changed
    }

   /**
     * Should be called when the user want to delete a device. This device will then be removed from this capability
     * 
     * In case the debice was previously selected, the next device (by order in list) will become active
     * 
     * As the user might want to delete multiple devices, the screen will typically remain open
     * 
     * This method does not stop an ongoing scan. The device is added to a session-lifetime exclude list for
     * this capability though, so even if it is detected again in the scan (e.g. a cached/replayed
     * announcement), it will not reappear under this capability - other capabilities the device supports
     * (that it wasn't separately deleted from) are unaffected and will still show the device if announced.
     *
     * @param capability the capability to be managed <br><br> One of ( 'control', 'power', 'heartrate', 'speed', 'cadence')
     * @param udid The unique device ID of the device to be selected
     * @param deleteAll if true, the device will be deleted in all capabilities it supports
     * 
     * @example 
     * const service = useDevicePairing()
     * await service.deleteDevice('control,'508c6bf1-3f2f-4e8d-bcef-bc1910bd2f07', true)
     * 
     * @throws  
     * Does not throw errors
     * 
    */
   async deleteDevice(capability:IncyclistCapability,udid:string, deleteAll:boolean=false):Promise<void> {
        try  {
            const cntSelected = this.numberOfSelectedCababilities(udid)
            const c = this.getCapability(capability)
            if (cntSelected===1 && c.selected===udid) {
                const adapter = this.getDeviceAdapter(udid)
                if (adapter)
                    adapter.stop();
            }

            if (deleteAll) {
                const adapter = this.getDeviceAdapter(udid)
                const capabilities = adapter.getCapabilities()
                


                capabilities?.forEach( (c,idx) => {
                    const shouldEmit = (idx===capabilities.length-1)
                    this.deleteCapabilityDevice(c,udid,shouldEmit)
                })

                
            }
            else {
                this.deleteCapabilityDevice(capability,udid)
                   
            }        
    
        }
        catch(err) { // istanbul ignore next
            this.logError(err, 'deleteDevice')
        }
    }

    /**
     * Should be called when the user wants to unselect all devices for a capability
     * 
     * 
     * @param capability the capability to be managed <br><br> One of ( 'control', 'power', 'heartrate', 'speed', 'cadence')
     * 
     * @example 
     * const service = useDevicePairing()
     * await service.unselectCapability('control)
     * 
     * @throws  
     * Does not throw errors
     * 
    */
    async unselectDevices(capability:IncyclistCapability):Promise<void> { 
        try  {
            const adapater = this.getDeviceConfiguration().getSelected(capability)
            // disable, don't unselect: the device stays remembered (getSelected()/getAdapters()
            // already ignore a disabled capability's selection), so switching the capability back
            // on restores the exact same device with no new scan. It also keeps a scan running
            // for a different capability from silently reselecting the same device meanwhile.
            this.getDeviceConfiguration().disableCapability(capability,true)

            if (adapater?.isStarted()) {
                this.restart().catch( err=>{ this.logError(err, 'unselectDevices') })
            }

        }
        catch(err) { // istanbul ignore next
            this.logError(err, 'deleteDevice')
        }

    }

    /**
     * Turns a capability the rider had switched off back on. The device is still remembered
     * (unselectDevices() only disables, it never unselects), so this restores the exact same
     * device with no new scan - restart() picks it straight back up.
     */
    useCapability(capability:IncyclistCapability):void {
        try {
            this.getDeviceConfiguration().disableCapability(capability,false)
            this.restart().catch( err=>{ this.logError(err,'useCapability') })
        }
        catch(err) { // istanbul ignore next
            this.logError(err, 'useCapability')
        }
    }


   /**
     * Should be called when the user has changed the iterface settings ( enabled/disabled and interface)
     * 
     * If the enable state has changed it will then 
     * - unselect all devices of the given interface from all capabilities
     * - stop and restart any ongoing pairing or device selection process
     * 
     * @param name the name of the interface <br><br> One of ( 'ant', 'ble', 'tcpip', 'serial', 'cadence')
     * @param settings The updated settings
     * 
     * @example 
     * const service = useDevicePairing()
     * await service.changeInterfaceSettings('serial',{enabled:'true, protocol:''Daum Classic})
     * 
     * @throws  
     * Does not throw errors
     * 
    */
   async changeInterfaceSettings (name:string,settings:InterfaceSetting) {
        try {
            
            
            const _interface = this.state.interfaces.find( i=>i.name===name)
            const changed = settings.enabled !== _interface.enabled

            if(!changed)
                return

            this.getDeviceConfiguration().setInterfaceSettings(name,settings)

            
        }
        catch (err) { // istanbul ignore next
            this.logError(err,'changeInterfaceSettings')
        }
    }

    /**
     * Determines if the system is ready to start a ride.
     * 
     * @returns {boolean} True if the ride can start, based on the current state.
     */
    isReadyToStart():boolean {        
        return this.pairingConfirmed;
    }

    setReadyToStart() {
        this.pairingConfirmed = true
    }

    /**
     * Withdraws the confirmation of the last Pairing page visit, so that the next ride start goes
     * through the Pairing page again (used when a ride was left with the control device disconnected).
     *
     * @returns `true` if the device was confirmed before
     */
    resetReadyToStart(info:{controlName:string, controlAdapterStarted:boolean, controlAdapterStopped:boolean}):boolean {
        if (!this.pairingConfirmed)
            return false

        this.pairingConfirmed = false
        this.logEvent({message:'ready to start reset', reason:'control device disconnected', ...info})
        return true
    }

    protected async restartPair() {
        if (!this.isPairing())
            return

        if (this.state.check?.to) 
            clearTimeout(this.state.check?.to)
        delete this.state.check;

        this.run().catch( err=>{ this.logError(err, 'restartPair') })
    }

    protected async restart() {


        const wasActive = this.isPairing() || this.isScanning()

        if (this.state.scanTo) {
            clearTimeout(this.state.scanTo)
            delete this.state.scanTo
            this.state.waiting = true
        }
        else {
            await this._stop();

        }

        if (this.state.tsPrevStart) {

            if (this.state.tsPrevStart===-1) {
                return
            }

            const timeSincePrev = Date.now()-this.state.tsPrevStart;
            if (timeSincePrev<3000) {
                this.state.tsPrevStart=-1
                await sleep( 3000-timeSincePrev)

                // D-1: -1 is only meant to block a *concurrent* restart() for the remainder of this
                // sleep - it used to rely on the run() call below (via startPairing()/
                // startScanning()) to replace it with a fresh timestamp, but both of those have
                // early-return paths (pairing already complete, already pairing, a scan path that
                // skips them) that never reach that line. When one of those paths was taken, -1
                // stuck around forever, and every later restart() hit the check above and bailed
                // out immediately - no pairing or scan ever ran again, leaving every tile 'waiting'.
                // The debounce window is over once this sleep ends, so release the sentinel here
                // regardless of what run() ends up doing.
                delete this.state.tsPrevStart
            }
        }
        
        

        if (wasActive) {
            await this.rideService.stop()

            await sleep(500)
            this.run().catch( err=>{ this.logError(err, 'restart') })
        }

        if (this.state.waiting) {
            this.state.waiting = false;
            // page mode: run() does nothing, the page's state machine decides what comes next
            if (this.usage==='page')
                this.emit('restart')
            else
                this.run().catch( err=>{ this.logError(err, 'restart') })
        }
    }

    protected async _stop() {

        if (this.usage!=='page') {
            if (this.isPairing())
                await this.stopPairing();
            if (this.isScanning())
                await this.stopScanning();

        }

        (this.state.capabilities??[]).forEach(c => {
            // a device connected before the rider searched again keeps showing as connected
            if (this.isCarried(c.selected) && c.connectState==='connected')
                return
            c.connectState='waiting'
        })
        this.state.waiting = true;
    }


    protected getCapability(capability:IncyclistCapability|CapabilityData):CapabilityData {
        const target = typeof capability==='object' ? capability.capability: capability

        const {capabilities=[]} = this.state

        return capabilities.find( c=>c.capability===target)       
    }

    // used only by manual/explicit selection paths (a tile, a device list, the legacy "for all" pick):
    // a capability the device was deleted from is still a valid target for a deliberate re-pick, so
    // this never consults the deleted list - only the auto-fill paths do
    protected wouldChangeCapability(capability:IncyclistCapability|CapabilityData, udid:string) {
        const c = this.getCapability(capability)
        if (!c) return false;

        return c.selected!==udid
    }

    protected getCapabilityDevice(capability:IncyclistCapability|CapabilityData,udid?:string):DevicePairingData {

        const c = this.getCapability(capability)
        if (!c?.devices)
            return

        if (udid) {
            return c.devices.find( d=> d.udid===udid && !this.isOnDeletedList(capability,udid))
        }
        else {
            return c.devices.find( d=> d.selected)
        }        
    }


    protected async onConfigLoaded  (capabilitiesLoaded:DeviceConfigurationInfo, interfacesLoaded:Array<InterfaceSetting>) {
        
        if (this.state.initialized)
            return

        this.state.capabilities = this.mappedCapabilities(capabilitiesLoaded)               
        this.state.canStartRide = this.getDeviceConfiguration().canStartRide()
        this.state.interfaces = this.access.enrichWithAccessState(interfacesLoaded)
        this.state.initialized = true;

        this.emitStateChange()
       
    }


    protected waitForInit():Promise<void> {
        if (this.state.initialized)
            return;

        return new Promise( done => {
            this.access = this.access || this.getDeviceAccess();
            this.rideService = this.rideService || this.getDeviceRide()
            this.onScanningDataHandler= this.rideService.onData.bind(this.rideService)

            if (this.getDeviceConfiguration().isInitialized()) {
                this.state.initialized = true;
                return done();
            }
            else {
                this.getDeviceConfiguration().once('initialized' ,(capabilitiesLoaded:DeviceConfigurationInfo, interfacesLoaded:Array<InterfaceSetting>)=>{
                    this.onConfigLoaded(capabilitiesLoaded,interfacesLoaded).catch( err=>{ this.logError(err,'waitForInit') })
                    done()
                })
                this.getDeviceConfiguration().init().catch( err=>{ this.logError(err,'waitForInit') })

            }
            
            
        })
    }
    
    protected getExternaState(toEmit?:PairingState ): PairingState {

        const newState = toEmit || this.state
        const state =  {...newState} as InternalPairingState

        // remove internal ino
        delete state.adapters
        delete state.check
        delete state.scan
        delete state.initialized
        delete state.props
        delete state.deleted
        delete state.waiting

        state.interfaces = state.interfaces?.filter( i=>!i.invisible)
        return state
    }

    protected emitStateChange(newState?:PairingState) {
        const {onStateChanged,onDeviceSelectStateChanged} = this.settings||{}

        
        this.checkCanStart()
        this.checkPairingStalled()

        // don't send any updates if we are stopping
        if (this.state.stopRequested)
            return;

        // we don't want to share adapters with consumer
        const state= this.getExternaState(newState)

        if (this.usage==='page') {
            this.emit('state-update')
        }
        

        if (onStateChanged && typeof onStateChanged ==='function') {
            onStateChanged( {...state})
        }
        this.emitPairingState()

        if (onDeviceSelectStateChanged && typeof onDeviceSelectStateChanged==='function')
            onDeviceSelectStateChanged( this.getDeviceSelectionState() )
    }

    /**
     * Tells any number of listeners about the current pairing state ('pairing-state', with the full
     * external state), in both usage modes. Unlike the single `onStateChanged` callback, which
     * belongs to whoever drives pairing, this is for readers that only observe. A listener that
     * throws is logged and never interrupts pairing.
     */
    protected emitPairingState() {
        try {
            if (this.listenerCount('pairing-state')===0)
                return
            this.emit('pairing-state', this.getExternaState())
        }
        catch(err) {
            this.logError(err,'emitPairingState')
        }
    }

    protected checkPairingStalled() {
        if (this.stalledLogged)
            return

        if (!this.isStalled()) {
            this.clearStalledTimer()
            return
        }

        if (!this.stalledTimer)
            this.stalledTimer = setTimeout( ()=>{ this.onPairingStalled() }, DevicePairingService.STALLED_AFTER_MS)
    }

    protected isStalled():boolean {
        if (this.isPairing() || this.isScanning())
            return false

        const selected = (this.state.capabilities??[]).filter( c=>isCapabilityActive(c) )
        return selected.length>0 && selected.every( c=>c.connectState==='waiting')
    }

    protected onPairingStalled() {
        delete this.stalledTimer
        if (this.stalledLogged || !this.isStalled())
            return

        this.stalledLogged = true
        // only enums, booleans and comma-joined interface/capability names and states: no object
        // arrays (a key must have one type across every event in the index), no device names or ids
        this.logEvent({
            message: 'pairing stalled',
            usage: this.usage,
            isPairing: this.isPairing(),
            isScanning: this.isScanning(),
            waiting: Boolean(this.state.waiting),
            sentinel: this.state.tsPrevStart===-1,
            interfaceStates: (this.state.interfaces??[]).map( i=>`${i.name}:${i.state}`).join(','),
            capabilityStates: (this.state.capabilities??[]).filter( c=>c.selected).map( c=>`${c.capability}:${c.connectState}`).join(','),
        })
    }

    protected clearStalledTimer() {
        if (this.stalledTimer)
            clearTimeout(this.stalledTimer)
        delete this.stalledTimer
    }

    protected emitStartStatus() {
        const {onStateChanged} = this.settings||{}
        const {canStartRide} = this.state

        if (this.usage==='page') {
            this.emit('state-update')
        }


        if (onStateChanged && typeof onStateChanged ==='function') {
            onStateChanged( {canStartRide})
        }
        this.emitPairingState()

    }

    protected onInterfaceConfigChanged (ifName:string,settings:InterfaceSetting)  {
        this.logEvent({message:'Interface Config changed', interface:ifName, settings})

        const prev = this.state.interfaces;
        if (!prev)
            return;

        try {
            const current = getInterfaceSettings(ifName,prev)
            
            if (settings.enabled && !current.enabled) {
                const {port,protocol} = settings
                this.access.enableInterface(ifName,undefined, {port:Number(port),protocol,autoConnect:true})
                    .catch( err=>{ this.logError(err,'onInterfaceConfigChanged()') })

                this.selectFromInterface(ifName)


            }
            else if (!settings.enabled && current.enabled) {
                this.access.disableInterface(ifName)
                    .catch( err=>{ this.logError(err,'onInterfaceConfigChanged()') })
                this.unselectOnInterface(ifName);
                this.unselectDisabledInterfaces()
    


                this.stopAdaptersOnInterface(ifName).catch(err=>{
                    this.logError(err,'stopAdaptersOnInterface()')
                })
            }
            else {
                return;
            }

            current.enabled = settings.enabled
            current.port = settings.port
            current.protocol = settings.protocol

            

            this.emitStateChange()


            this.restart().catch( err=>{ this.logError(err,'onInterfaceConfigChanged()') })

        }
        catch (err) { // istanbul ignore next
            this.logError(err,'onInterfaceConfigChanged()')
        }

    }

    protected mergeState(current,update) {
        const {connectState,value,unit} = current
        update.devices.forEach( d=>  {
        
            if (!current.devices || current.devices.length===0)
                return; 
            const device = current.devices.find( c=> c.udid===d.udid )
            
            if (device) {
                const {connectState, value,unit} = device
                Object.assign(d,{connectState, value,unit})
            }
        })
        
        Object.assign(current,{...update},connectState,value,unit)
   
    }

    protected onConfigurationUpdate (update:DeviceConfigurationInfo) {

        //this.logEvent({message:'Capability Config changed', capabilities:update})

        try {
            const {capabilities} = this.state||{};
            const keys = Object.keys(update)

            keys.forEach( key => {
                const capability = update[key]
                const current = capabilities.find( c=>c.capability===key)
                if (current)
                    this.mergeState(current,this.mappedCapability(capability))
                else {
                    console.log('# capability not found ',key)
                }

            })
            this.updateCapabilityConfig()

            this.checkCanStart()
            // the rider may have filled or switched off the last missing slot meanwhile
            this.updateSearchProgress()
        }
        catch (err) { // istanbul ignore next
            this.logError(err,'onConfigurationUpdate')   
        }     
        
        const {capabilities,canStartRide} = this.state||{};
        this.emitStateChange({canStartRide,capabilities })
    
    }

    protected async onInterfaceStateChanged  (ifName,ifDetails, interfacesNew? ) { 

        const prev = this.state.interfaces;
        const current = getInterfaceSettings(ifName,prev)
        const changed = ( current.state!==ifDetails.state || current.isScanning!==ifDetails.isScanning || current.enabled!==ifDetails.enabled)
        
        if (!changed) {
            return;
        }

        this.logEvent({message:'interface state changed', interface:ifName, state:ifDetails.state})

        try {
           

            if (interfacesNew) {
                this.onNewInterface(interfacesNew)
                return 
            }

            if (prev) {
                

                const { restartScan, restartPair } = this.checkRequiredActions(ifDetails, current, ifName); 
                const changedIdx = prev.findIndex( i=>i.name===ifName)
                if (changedIdx!==-1) {
                    prev[changedIdx].isScanning = ifDetails.isScanning
                    prev[changedIdx].state = ifDetails.state
                }

                if (restartScan) {
                    this.restart().catch( err=>{ this.logError(err,'onInterfaceStateChanged()') })
                }
                if (restartPair && this.isInterfaceInUse(ifName)) {
                    this.restartPair().catch( err=>{ this.logError(err,'onInterfaceStateChanged()') })
                }

                this.emitStateChange( {interfaces:this.state.interfaces})
                
            }

        }
        catch (err) { // istanbul ignore next
            this.logError(err,'onInterfaceChanged()')
        }
    }

    protected async reconnectInterface(ifName: string, delay?:number) {
        if (delay && delay>0)
            await sleep(delay)

        try {
            await this.access.connect(ifName)
        }
        catch (err) {
            this.logError(err, 'reconnectInterface')
        }
    }

    protected checkRequiredActions(ifDetails: any, current: any, ifName: any ) {
        let restartScan = false
        let restartPair = false

        if (ifDetails.state === 'disconnected' && current.state !== 'disconnected') {
            // set all devices to failed state
            this.failAdaptersOnInterface(ifName);
            if (this.isPairing()) {


                const pairing = this.getPairingInterfaces();
                if (pairing.includes(ifName)) {
              
                        current.state = 'disconnected';
                        this.emitStateChange({ interfaces: this.state.interfaces });
                        this.reconnectInterface(ifName,1000).catch( err=>{ this.logError(err,'reconnectInterface') })
                }

            }
        }
        else if (ifDetails.state === 'unavailable' && current.state !== 'unavailable') {
            // set all devices to failed state
            this.disableAdaptersOnInterface(ifName);
            this.unselectOnInterface(ifName);
        }
        else if (ifDetails.state !== 'unavailable' && current.state === 'unavailable') {
            this.enableAdaptersOnInterface(ifName);
        }
        else if (ifDetails.state === 'connected' && current.state !== 'connected' && !this.isPairing() && !this.state.canStartRide) {
            restartScan = true;
        }
        else if (ifDetails.state === 'connected' && current.state !== 'connected' && this.isPairingWaiting()) {
            restartPair = true;
        }
        return { restartScan, restartPair };
    }

    protected onNewInterface(interfacesNew) {
        const getData = (i) => ( {name:i.name, enabled:i.enabled,state:i.state} )

        if ( !this.state.interfaces)
            this.state.interfaces  = (interfacesNew.map(getData))
        else {                            
            interfacesNew.forEach( i=> this.onInterfaceStateChanged(i.name,i))
        }

    }

    protected isInterfaceEnabled(target:string|InterfaceSetting) {
        
        const name = (typeof target ==='string') ? target: target.name; 
        if(name==='simulator' || name==='wifi')
            return true;
        const {interfaces } = this.state
        return interfaces.some( i=> i.name===name && i.enabled && i.state!=='unavailable')
    }

    protected isInterfaceInUse(target:string|InterfaceSetting) {
        
        const name = (typeof target ==='string') ? target: target.name; 
        const {capabilities} = this.state
        const res = capabilities.find( c=> c.interface===name)
        return res
    }

    protected logCapabilities ( capabilities?:Array<CapabilityData>) {
        const ci = capabilities||this.state.capabilities
        ci.forEach( c=> {
            const {devices=[],disabled} = c;
            const deviceNames = devices.filter(d=>!this.isOnDeletedList(c.capability,d.udid)).map(d=>d.name).join(';')
            const selected = devices.find( d => d.selected)?.name
            this.logEvent({message:'capability info', capability:c.capability,  devices: deviceNames,selected,disabled })
        })        
        return capabilities
    }

    protected initPairingCallbacks():void {
        this.removePairingCallbacks()
        const rideService = this.getDeviceRide()
        rideService.on('pair-success',this.onPairingSuccessHandler)
        rideService.on('pair-error',this.onPairingErrorHandler)
        rideService.on('data', this.onDeviceDataHandler)
        
    }

    protected removePairingCallbacks():void {

        const rideService = this.getDeviceRide()
        rideService.off('pair-success',this.onPairingSuccessHandler)
        rideService.off('pair-error',this.onPairingErrorHandler)
        rideService.off('data', this.onDeviceDataHandler)
    }

    protected initScanningCallbacks():void {

        // startScanning() restarts without going through stopScanning(), so a registration from
        // the previous scan must not be left behind
        this.access.off('device',this.onDeviceDetectedHandler)
        this.access.off('data', this.onDeviceDataHandler)

        this.access.on('device',this.onDeviceDetectedHandler)
        this.access.on('data', this.onDeviceDataHandler)
    }

    protected removeScanningCallbacks():void {
        this.access?.off('device',this.onDeviceDetectedHandler)
        this.access?.off('data', this.onDeviceDataHandler)    
        this.deregisterScanningDataHandlers()
    }



    /**
     * @param keepConnectAttempts leave capabilities/devices untouched that are connecting or have failed.
     *  Used when the update is derived from a device merely being detected: the outcome of a connection
     *  attempt is reported by the ride service ('pair-success' / 'pair-error') and must not be overwritten.
     *  This is decided per capability/device entry, as one device can serve several capabilities of
     *  which only some are being connected.
     */
    protected onPairingStatusUpdate( udid:string, connectState:DevicePairingStatus,notify:boolean=true, keepConnectAttempts:boolean=false) {
        const capabilities=this.state.capabilities
        let changed = false;

        capabilities.forEach (c => {

            if (c.selected===udid && !(keepConnectAttempts && this.isConnectAttemptState(c.connectState))) {
                if (c.connectState!==connectState) {
                    c.connectState = connectState
                    changed = true
                }
                if (c.connectState==='failed') {
                    delete c.value;
                    delete c.unit;
                }
            }
            const device = this.getCapabilityDevice(c)
            if (device?.udid===udid && !(keepConnectAttempts && this.isConnectAttemptState(device.connectState))) {
                device.connectState = connectState
            }
        })
        if (notify && changed) {
            if (this.settings.onStateChanged && typeof this.settings.onStateChanged === 'function') {
                this.settings.onStateChanged({capabilities})
            }
        }
        // connect-state changes don't go through emitStateChange(): without this, an observer
        // would never see e.g. a pairing error that the next retry overwrites right away
        if (changed)
            this.emitPairingState()

        if (this.usage==='page') {
            this.emit('state-update')
        }

        // every connect path of both pairing modes (pairing success, detection during a scan,
        // an adapter found already running) ends up here
        if (connectState==='connected')
            this.revertExclusionsOnConnect(udid)
    }

    protected onPairingStarted() {

        const {capabilities} = this.state
        const toBeStarted = this.checkDevicePairingState();

        
        toBeStarted.forEach( ai=> {
            const {udid} = ai;
            // stopped by the search the rider started, not reconnecting: keep showing it as connected
            if (this.isCarried(udid))
                return
            this.onPairingStatusUpdate(udid,'connecting',false)
        })
        if (this.settings.onStateChanged && typeof this.settings.onStateChanged === 'function') {
            this.settings.onStateChanged({capabilities})
        }
    }

    protected checkDevicePairingState() {
        const {adapters=[],capabilities} = this.state
        const toBeStarted = [];


        // check connection state of all selected devices
        capabilities.forEach(c => {

            const udid = c.selected;
            const info = adapters.find(ai => ai.udid === udid);
            if (!info?.adapter)
                return;

            if (!info.adapter.isStarted()) {
                if (!toBeStarted.some(ai => ai.udid === udid))
                    toBeStarted.push(info);
            }
            else {
                if (info.adapter.isPaused()) {
                    info.adapter.resume();
                }
                if (c.connectState !== 'connected')
                    this.onPairingStatusUpdate(udid, 'connected', false);
            }

        });
        return toBeStarted;
    }

    protected onPairingSuccess(info:AdapterStateInfo|string) {
       
        const udid = typeof info==='string' ? info : info?.udid
        this.onPairingStatusUpdate(udid,'connected')
    }

    protected onPairingError(info:AdapterStateInfo|string) {
        const udid = typeof info==='string' ? info : info?.udid
        this.onPairingStatusUpdate(udid,'failed')        
    }

    protected verifyNoRecentData(data:DeviceData, udid:string):boolean {
        const prev = this.state.data?.find( i=>i.udid===udid) 
        if (prev && prev.ts>Date.now()-1000) {
            return false;
        }
        else {
            if (!prev) {
                this.state.data.push({udid,data,ts:Date.now()})
            }
            else {
                prev.data = data;
                prev.ts = Date.now()
            }
            return true
        }

    }

    protected onDeviceData(data:DeviceData, udid:string) {
        const capabilities=this.state.capabilities

        if (!this.state.data) {
            this.state.data=[]
        }


        const canProcess = this.verifyNoRecentData(data,udid)
        if (!canProcess) {
            return;
        }


        capabilities.forEach( c=> {

            if (this.isOnDeletedList(c,udid))
                return;

            const unitInfo = Units.find( ui=> ui.capability === c.capability)
            let device =this.getCapabilityDevice(c,udid)

            // did the device capabilities change?
            const alphabetical = (a, b) => a.localeCompare(b);
            const known = capabilities.filter( c=> c.devices.some( d=> d.udid===udid)).map(c=>c.capability).sort(alphabetical).join(';')
            const current = this.getDeviceAdapter(udid)?.getCapabilities().sort(alphabetical).join(';')

            if (known!==current) {
                this.getDeviceConfiguration().updateCapabilities(udid)
                // updateCapabilities() may have just registered this device under a
                // capability it didn't have yet - refetch so the connect state below applies
                device = this.getCapabilityDevice(c,udid)
            }




            if (unitInfo) {
                let value = data[unitInfo.value]?.toFixed(unitInfo.decimals)
                let unit = unitInfo.unit
                if (unitInfo.convert) {
                    const converted = this.convert(data[unitInfo.value],unitInfo.convert,unitInfo?.decimals)
                    value = converted.value
                    unit = converted.unit
                }

                if (c.selected===udid) {
                    c.value = value
                    c.unit = unit
                }
                if (device) {
                    device.value = value
                    device.unit = unit
                    device.connectState = 'connected'
                }
            }
           
        })

    
        this.emitStateChange({capabilities})
        if (this.usage==='page') {
            this.emit('state-update')
        }


    }

    protected convert(value:number, target:string, digits:number):{value:string, unit:string} {
        const [C,U] = this.getUnitConverter().getUnitConversionShortcuts()

        
        const numValue =  C(value,target)
        const unit= U(target)
        let strValue
        if (numValue===undefined || numValue===null || Number.isNaN(numValue))
            strValue = ''
        else    
            strValue = numValue.toFixed(digits??0)
        


        return {value:strValue,unit}
    }

    protected onDeviceDetected(deviceSettings:IncyclistDeviceSettings) {

        try {
            let added:AddDeviceResult|undefined
            const udid = this.getDeviceConfiguration().add(deviceSettings,{legacy:false, onAdded:(result)=>{ added=result }})
            this.logEvent({message:'device detected',device:deviceSettings,udid, isScanning:this.isScanning()})

            if(!udid) {
                this.logEvent({message:'device could not be added', reason:'add() failed'})
                return;
            }

            // add() just (re-)added this device to every capability it supports. If the user
            // deleted it from specific capabilities earlier in this session, retract it from
            // those capabilities only - a capability it was NOT deleted from should still show
            // the device if it's announced again (e.g. deleted from 'heartrate' but not 'power').
            // If it was deleted from every capability it supports, this naturally purges the
            // adapter/settings entirely too, via configuration.delete()'s own cascade - which also
            // means a *later* re-detection of the same physical device gets a brand-new udid (its
            // old adapter/settings row is gone, so add() can't recognize it). Match by settings
            // identity as a fallback so it's still recognized as "was deleted" and retracted again,
            // rather than reappearing under the new udid.
            const deletedCapabilities = (this.state.deleted||[])
                .filter( e=> e.udid===udid || (e.settings && this.getDeviceConfiguration().isEqualDeviceSettings(e.settings,deviceSettings)))
                .map( e=> e.capability)
            deletedCapabilities.forEach( capability => {
                this.getDeviceConfiguration().delete(udid,capability,true)
            })

            if (added)
                this.onDeviceAdded(udid, added, deletedCapabilities)

            const adapter = this.getDeviceConfiguration().getAdapter(udid)

            if (adapter) {
                adapter.onScanStart()
                this.usePreferredHalf(adapter)
                this.markConnected(adapter, udid);
    
                if (this.isScanning() && this.state.scan.adapters) {
                    
                    if ( !this.state.scan.adapters.some( a=>a.udid===udid)  ) {
                        const handler = ( deviceSettings:DeviceSettings, data:DeviceData)=>{
                            this.onDeviceData(data,udid)
                        }
                        adapter.on('data',handler)
                        this.state.scan.adapters.push( {udid,adapter, handler})
                    }
        
                }
    
                this.checkCanStart()
            }
            else {
                this.logEvent({message:'Could not get adapter', deviceSettings})
            }
            
            // a device that was merely announced is not necessarily connected: entries that are
            // connecting or have failed keep their state
            this.onPairingStatusUpdate(udid,'connected',true,true)

            this.updateSearchProgress()
        }
        catch(err) {
            this.logError(err,'onDeviceDetected')
        }
    }

    // a controller with two halves may be connected to the one which delivers only a part of the buttons
    private usePreferredHalf(adapter: IncyclistDeviceAdapter) {
        const twin = adapter as unknown as { usePreferredHalf?:()=>Promise<void> }
        twin.usePreferredHalf?.().catch( err=> this.logError(err,'usePreferredHalf'))
    }

    private markConnected(adapter: IncyclistDeviceAdapter, udid: string) {
        const capabilites = adapter.getCapabilities();

        capabilites.forEach(c => {

            if (this.isOnDeletedList(c,udid))
                return;

            const info = this.getCapability(c);
            if  (!info) {
                this.logEvent({message:'warning: capabability not found',c, caps:this.state.capabilities})
                return
            }
            let device = this.getCapabilityDevice(c, udid);

            if (device) {
                if (!this.isConnectAttemptState(device.connectState))
                    device.connectState = 'connected';
            }
            else {
                device = { udid, connectState: 'connected', selected: false, name: adapter.getUniqueName(), interface: adapter.getInterface() };
                info.devices.push(device);
            }

            if (info.selected === udid && !this.isConnectAttemptState(info.connectState)) {
                info.connectState = 'connected';
            }
        });
    }

    private isConnectAttemptState(connectState?:string):boolean {
        return connectState==='connecting' || connectState==='failed'
    }

    protected disconnectInterface(name:string):void {
        
        this.access.disableInterface(name)
            .catch ( (err) =>{ this.logError(err,'disableInterface')})
    }

    protected connectInterface(name:string):void {
        this.access.enableInterface(name)
            .catch ( (err) =>{ this.logError(err,'enableInterface')})
    }

    protected updateCapabilityConfig() {
        try {
            const {capabilities} = this.state

            capabilities.filter(c=>!!c).forEach(c => {
                if (c.connectState!=='connected' && c.selected && this.getDeviceAdapter(c.selected)?.isStarted() )
                    c.connectState = 'connected'

            })
        }
        catch(err) {
            console.log(err)
        }
    }


    protected checkCanStart():boolean {
        try {
            const prev = this.state.canStartRide
            const canStartRide = this.checkPairingSuccess()

            if (canStartRide!==prev) {
                this.state.canStartRide = canStartRide
                this.emitStartStatus()
            }
        }
        catch(err) {
            this.logError(err,'checkCanStart')
        }
        return this.state.canStartRide
    }

    /**
     * Determines if the pairing process was successful and the system is ready to start a ride.
     *
     * The method checks if at least one required device capability is connected using a priority hierarchy:
     * 1. Control device (smart trainer) - highest priority
     * 2. Power meter - if no control device is available
     * 3. Speed sensor - if neither control nor power devices are available
     *
     * The system is ready to start a ride only if:
     * - Device configuration is valid and ready
     * - Not currently scanning (or in page mode)
     * - At least one of the prioritized capabilities is connected
     *
     * @returns {boolean} True if pairing is successful and at least one required device is connected; false otherwise
     */
    checkPairingSuccess():boolean {
        const configReadyToRide = this.getDeviceConfiguration().canStartRide()

        if (!configReadyToRide || (this.isScanning() && this.usage!=='page' ))
            return false;

        const control = this.getCapability(IncyclistCapability.Control)
        const power = this.getCapability(IncyclistCapability.Power)
        const speed =  this.getCapability(IncyclistCapability.Speed)

        const controlActive = isCapabilityActive(control)
        const powerActive = isCapabilityActive(power)
        const speedActive = isCapabilityActive(speed)

        // a switched-off or excluded tier is skipped entirely, not treated as "still occupying
        // the slot" - a disabled Resistance tile with a connected power meter must not block
        // the ride on the power meter's tier
        const controlOK = (controlActive && control?.connectState==='connected')
        const powerOK = (!controlActive && powerActive && power?.connectState==='connected')
        const speedOK = (!controlActive && !powerActive && speedActive && speed?.connectState==='connected')

        const success = controlOK || powerOK || speedOK
            

        this.state.canStartRide = success
        return success
    }


    // returns true if all selected devices have been started
    checkPairingComplete():boolean {

        const incomplete = this.state.capabilities.find(c => {
            return (isCapabilityActive(c) && c.connectState !== 'connected')
        });

        return !incomplete
    }


    async stopScanning() {
        const props = this.state.props || {}
        if (this.isScanning()) {
            const scanId = this.state.scan.id
            this.removeScanningCallbacks()
            this.pauseAdapters(this.state.adapters);
            this.logEvent({ message: 'Stop Scanning', props });
            await this.trackStop( ()=>this.access.stopScan() )
            this.cleanupScan(scanId)
        }
    }

    async stopPairing() {
        const props = this.state.props || {}
        if (this.isPairing()) {
            const attemptId = this.state.check.id
            this.removePairingCallbacks()
            this.pauseAdapters(this.state.adapters);

            this.logEvent({ message: 'Stop Pairing', props, attemptId });
            await this.trackStop( ()=>this.rideService.cancelStart() )
            if (this.state.check?.id===attemptId)
                delete this.state.check
        }
    }

    protected async run(props:PairingProps={}):Promise<void> {
        
        if (this.usage==='page')
            return;

        this.emit('run')

        // an attempt of the visit before is still running: it keeps driving the loop
        if (this.state.check?.promise!==undefined && !this.deviceSelectState && !props.enforcedScan)
            return

        // pairing already ongoing ? stop previous paring
        if ((this.isPairing() || this.isScanning()) && !this.state.waiting)  {
            await this._stop()
        }
        if (this.state.stopRequested || this.state.stopped) {
            this.state.stopped = true;
            this.state.stopRequested = false
            return;
        }
        
        await this.waitForInit();
        await this.rideService.lazyInit()


        this.state.props= props 

        const adapters = this.state.adapters = this.getDeviceConfiguration().getAdapters(false)

        const goodToGo = await this.rideService.waitForPreviousStartToFinish()
        if (!goodToGo)  {
            return;
        }

        const configOKToStart = this.getDeviceConfiguration().canStartRide()


        if (this.state.stopRequested || this.state.stopped) {
            this.state.stopped = true;
            this.state.stopRequested = false
            return;
        }

        //await this.waitForInterfacesInitialized()

        // a running search (or one the rider asked for) keeps searching, even if what it found is enough to ride
        const searchPending = this.isSearchPending() && !this.deviceSelectState && !props.enforcedScan

        if (configOKToStart && !this.deviceSelectState && !props.enforcedScan && !searchPending)  {
            // ready to ride, but a device excluded as not available is still tried while the page is open
            if (this.checkPairingSuccess()!==true || this.isAwaitingExcludedDevice())
                await this.startPairing(adapters, props);
            else {
                this.logEvent({message:'Pairing completed'})
                this.prepareForRide()
            }

        }
        else if (searchPending || props.enforcedScan || this.deviceSelectState || this.isSearchAllowed()) {
            await this.startScanning(adapters, props);
        }
        // otherwise the page's search has ended: nothing searches until the rider asks again
    }

    getState() {
        return this.state
    }

    prepareForRide() {
        this.initPairingCallbacks()
        this.resumeAdapters()
        this.emitStateChange()

    }

    async startPairing(adapters: AdapterInfo[], props: PairingProps) {
        if (this.isPairingSettled())  {
            if (this.usage==='page')
                this.emit('pairing-done',{attemptId:undefined});
            return;
        }

        // a pairing operation from an earlier (possibly already-closed) session is still genuinely
        // running (see prepareStart()) - don't start a second, overlapping attempt against hardware
        // that may already be connecting/connected. The still-running operation will emit its own
        // 'pairing-done' once it completes, which a freshly (re-)registered page picks up.
        if (this.isPairing() && this.state.check?.promise !== undefined) {
            return;
        }

        if (this.usage!=='page' && this.isPairing() )  {
            return;
        }

        const preparing = DevicePairingService.checkCounter++
        const attemptId = preparing
        const token = this.loopToken
        this.state.check={id:attemptId, preparing}   // will cause that next call to isPairing() will be true
        this.state.interfaces = this.access.enrichWithAccessState(this.state.interfaces);
        
        this.emit('pairing-start',{attemptId});
        
        const { isReady, busyRequired } = this.isReadyToPair();


        if (!isReady) {
            this.logEvent({ message: 'Pairing: waiting for interfaces', interfaces:busyRequired?.name });

            this.state.check.to = setTimeout(() => {
                if (this.usage==='page') {
                    this.emit('pairing-done',{attemptId})
                    if (this.state.check?.id===attemptId)
                        delete this.state.check
                    return;
                }


                if ( (!this.isPairing() || this.state.check.preparing===preparing) && !this.isScanning()) {
                    

                    const { isReady } = this.isReadyToPair();
                    if (isReady) {
                        delete this.state.check                    
                        //this.run()
                    }
                    
                }
            }, 1000);

            return;
        }
        
        this.state.tsPrevStart = Date.now();

        // unpause /adapt connectState for started adapters
        this.setPairingConnectState(adapters)
        this.resumeForPairing(adapters)
        
        this.emitStateChange({capabilities:this.state.capabilities})

        const target = this.getPairingTarget(adapters)

        if ( this.usage!=='page' && this.isPairing() && this.state.check.preparing!==preparing) {
            return;
        }

        // every selected device is already connected for what it's requested for: nothing to start
        if (target.length===0) {
            this.completeAttempt(attemptId)
            await this.retryUnsettledPairing(token)
            return
        }

        this.initPairingCallbacks();
        const selectedAdapters = target.map(ai=>({...ai, isStarted:false}))
        this.setRequestedCapabilties(selectedAdapters)

        this.onPairingStarted();
        const attemptStartedAt = Date.now()
        const promise = this.rideService.startAdapters(selectedAdapters, 'pair');
        this.state.check={id:attemptId, promise, udids:target.map(ai=>ai.udid), startedAt:attemptStartedAt}


        this.logEvent({ message: 'Start Pairing', adapters, props, attemptId });
        let settled = true
        try {
            settled = await this.waitForAttempt(promise, target)
        }
        catch(err) {
            // a start that crashed is handled like a failed one, so the next attempt can follow
            this.logError(err,'startPairing')
        }

        // if pairing was interrupted and a scan was started we don't need to continue here
        if (this.usage!=='page' && this.isScanning())
            return;

        if (!settled)
            this.dropHungAttempt(target, attemptStartedAt, attemptId)

        await this.finishAttempt(target, adapters, props, settled, attemptId, token)
    }

    // resolves false if the attempt hasn't settled in time. A late result is then ignored.
    protected async waitForAttempt(promise:Promise<boolean>, target:AdapterInfo[]):Promise<boolean> {
        let watchdog: ReturnType<typeof setTimeout>|undefined
        const expired = new Promise<boolean>( done=>{
            watchdog = setTimeout( ()=>{ done(false) }, this.getAttemptTimeout(target))
        })

        try {
            return await Promise.race([ promise.then( ()=>true), expired ])
        }
        finally {
            clearTimeout(watchdog)
        }
    }

    // always later than the slowest device's own pairing timeout, so a device that is just slow isn't cut off
    protected getAttemptTimeout(target:AdapterInfo[]):number {
        const slowest = Math.max( ...target.map( ai=>getPairingStartTimeout(ai.adapter)))
        return slowest + DevicePairingService.ATTEMPT_HUNG_MARGIN_MS
    }

    // stops tracking the attempt; the devices that didn't connect are stopped without waiting for them
    protected dropHungAttempt(target:AdapterInfo[], attemptStartedAt:number, attemptId:number):void {
        if (!this.attemptHungLogged) {
            this.attemptHungLogged = true
            const hung = target.filter( ai=> !ai.adapter.isStarted())
                .map( ai=> ai.adapter.getSettings?.()?.interface)
                .filter( name=> name!==undefined)
            this.logEvent({
                message: 'pairing attempt hung',
                hungInterfaces: [...new Set(hung)].join(','),
                attemptMs: Date.now()-attemptStartedAt,
                platform: this.getPlatform(),
            })
        }

        // the pending start is the one of this attempt only as long as the attempt is the current one
        if (this.state.check?.id===attemptId)
            this.rideService.dropPendingStart()
    }

    protected async finishAttempt(target:AdapterInfo[], adapters:AdapterInfo[], props:PairingProps, settled:boolean, attemptId:number, token:object) {
        this.completeAttempt(attemptId)

        if (this.isPairingSettled())
            return

        this.logEvent({ message: 'Pairing done', adapters, props, attemptId });

        // only stop the devices of this attempt that didn't connect, never one that is connected.
        // A dropped attempt has already fired the stops of its devices: waiting for them could hang as well
        if (settled) {
            const failed = target.filter( ai=> !ai.adapter.isStarted()).map( ai=> ai.udid)
            this.windingDownAttempt = true
            try {
                await this.rideService.stopDevices(failed)
            }
            finally {
                this.windingDownAttempt = false
            }
        }

        await this.retryUnsettledPairing(token)
    }

    // the selected devices that still need to be started: not started yet, or started for fewer
    // capabilities than they are now requested for
    protected getPairingTarget(adapters: AdapterInfo[]): AdapterInfo[] {
        const selected = this.state.capabilities.map( c=>c.selected)

        return adapters.filter(ai => selected.includes(ai.udid) && this.needsPairingStart(ai))
    }

    protected needsPairingStart(ai: AdapterInfo): boolean {
        if (!ai.adapter.isStarted())
            return true

        // started outside of a tracked start: we can't tell what for, so start it again
        const started = this.rideService.getStartedCapabilities(ai.udid)
        if (!started)
            return true

        const requested = this.state.capabilities.filter( c=> c.selected===ai.udid).map(c=>c.capability)
        return requested.some( c=> !started.includes(c))
    }

    protected completeAttempt(attemptId?:number) {
        this.checkCanStart()

        // only the attempt that created the record may clear it
        if (this.state.check && (attemptId===undefined || this.state.check.id===attemptId))
            delete this.state.check

        this.emit('pairing-done',{attemptId});
    }

    // page mode: the page's state machine schedules the next attempt
    protected async retryUnsettledPairing(token?:object) {
        if (this.usage==='page' || this.isPairingSettled())
            return;

        await this.waitForRetry(this.getPairingRetryDelay());
        // the visit that owned this loop has been left
        if (token!==undefined && token!==this.loopToken)
            return
        if (!this.state.scan)
            this.run().catch( err=>{ this.logError(err,'startPairing') })
    }

    protected waitForRetry(ms:number):Promise<void> {
        return new Promise<void>( done=>{
            const delay = { skip: ()=>{ finish() } }
            const finish = ()=>{
                clearTimeout(timer)
                if (this.retryDelay===delay)
                    delete this.retryDelay
                done()
            }
            const timer = setTimeout(finish, ms)
            this.retryDelay = delay
        })
    }

    protected setRequestedCapabilties(selectedAdapters: AdapterInfo[]) {
        selectedAdapters.forEach ( ai => {  
            const requested = this.state.capabilities.filter( c=> c.selected===ai.udid)  ?? []
            ai.capabilities = requested.map(c => c.capability);
            ai.isControl = requested.some(c => c.capability === 'control' || c.capability === 'power' || c.capability==='speed');
        })
    }

    private isReadyToPair() {
        const requiredInterfaces = this.getPairingInterfaces();



        const busyRequired = this.state.interfaces
            .filter(i => requiredInterfaces.includes(i.name))
            .find(i => i.enabled && i.state !== 'connected' && i.state !== 'unavailable');

        const isReady = true //busyRequired === undefined;

        return { isReady, busyRequired };
    }

    private setPairingConnectState(adapters: AdapterInfo[]) {
        this.state.capabilities.forEach(c => {
            c.connectState = c.connectState==='connected' ? 'connected' : 'waiting' 
        })


        const all = adapters??[]
        all.forEach(ai => {

            if (ai.adapter.isStarted() ) {
                this.state.capabilities.forEach(c => {
                    if (c.selected === ai.udid)
                        c.connectState = 'connected';
                    const device = this.getCapabilityDevice(c, ai.udid);
                    if (device)
                        device.connectState = 'connected';
                });
            }
            else {
                this.state.capabilities.forEach(c => {
                    if (c.selected === ai.udid)
                        c.connectState = 'connecting';

                    const device = this.getCapabilityDevice(c, ai.udid);
                    if (device)
                        device.connectState = 'connecting';
                });
            }

        });
    }
    private resumeForPairing(adapters: AdapterInfo[]) {

        const started = adapters.filter(ai => ai.adapter.isStarted());
        started.forEach(ai => {
            if (ai.adapter.isPaused())
                ai.adapter.resume();
        });
    }    

    async startScanning(adapters: AdapterInfo[], props: PairingProps) {
        this.state.interfaces = this.access.enrichWithAccessState(this.state.interfaces);


        let interfaces = this.state.interfaces.filter( i => this.isInterfaceEnabled(i) && i.state==='connected' )
                            .map(i=>i.name)


        if (this.isScanning()) {
            if (this.usage==='page')
                this.emit('scanning-done',{scanId:undefined})
            return;
        }

        const isSearch = this.isSearchScan(props)
        if (isSearch && !this.prepareSearchScan()) {
            if (this.usage==='page')
                this.emit('scanning-done',{scanId:undefined})
            return;
        }

        const preparing = DevicePairingService.scanCounter++
        const scanId = preparing
        const kind:ScanKind = this.getScanKind(isSearch,props)
        const token = this.loopToken
        this.state.scan={id:scanId, kind, preparing, adapters:[]}   // will cause that next call to isPairing() will be true


        if (interfaces.length===0) {
            this.scheduleScanRetryWhenNoInterfaces(preparing)
            return;
        }


        this.emit('scanning-start',{scanId})
        this.emitStateChange({capabilities:this.state.capabilities})

        this.state.tsPrevStart = Date.now();

        // multiple scans can be triggered within a few ms

        if (this.usage!=='page' &&  this.isScanning() && this.state.scan.preparing!==preparing)
            return;


        await this.stopInterfacesForScan(interfaces, props)

        // the page was left (or the scan stopped) while the interfaces were being stopped: nothing starts anymore
        if (this.state.scan?.id!==scanId) {
            this.logEvent({message:'scan dropped before start', scanId})
            return
        }

        this.logEvent({message:'Start Scanning',interfaces:interfaces.join(','),props, scanId})
        this.initScanningCallbacks()

        let timeout = props.enforcedScan ? 1000*60*60 /*1h*/ : undefined
        if (isSearch)
            timeout = Math.max(this.getSearchRemaining(),1000)
        interfaces = this.state.interfaces.filter( i => this.isInterfaceEnabled(i) && i.state==='connected' )
                            .map(i=>i.name)
        const promise = this.access.scan({interfaces,excludeDisabled:true},{includeKnown:props.enforcedScan, timeout, timeoutAllInterfaces:isSearch})
        this.state.scan = {id:scanId, kind, promise, adapters:[]}
        this.onPairingStarted()

        await this.awaitScanPromise(promise, scanId)
        await this.onScanEnded(props, scanId, isSearch, token)

    }

    protected async onScanEnded(props: PairingProps, scanId:number, isSearch:boolean, token:object) {
        // a newer scan has replaced this one: its owner continues
        const superseded = this.isScanning()
        if (isSearch && !superseded)
            this.onSearchScanDone()

        this.emit('scanning-done',{scanId})
        this.emitStateChange({capabilities:this.state.capabilities})

        if (this.usage==='page' || superseded || token!==this.loopToken)
            return

        await this.restartAfterScan(props, scanId, token)
    }

    protected getScanKind(isSearch:boolean, props:PairingProps):ScanKind {
        if (isSearch)
            return 'search'
        return props.enforcedScan ? 'enforced' : 'deviceList'
    }

    protected scheduleScanRetryWhenNoInterfaces(preparing: number) {
        if (this.state.scanTo)
            return;

        this.state.scanTo = setTimeout(() => {
            delete this.state.scanTo
            if (this.usage==='page') {
                this.emit('scanning-done',{scanId:undefined})
                if (this.state.scan?.id===preparing)
                    delete this.state.scan
                return;
            }

            if ( !this.isPairing() && (!this.isScanning()  || this.state.scan.preparing===preparing)) {
                delete this.state.scan
                this.run().catch( err=>{ this.logError(err,'startScanning') })
            }
        }, 1000);
    }

    protected async stopInterfacesForScan(interfaces: string[], props: PairingProps) {
        this.logEvent({message:'Stopping Adapters',interfaces:interfaces.join(','),props})
        const stopPromises = []
        interfaces.forEach( i=> stopPromises.push(this.stopAdaptersOnInterface(i)))
        await Promise.allSettled(stopPromises)
        this.deregisterScanningDataHandlers()
    }

    protected async awaitScanPromise(promise: Promise<DeviceSettings[]>, scanId?:number) {
        try {
            await promise
            this.cleanupScan(scanId)
            this.checkCanStart()

        }
        catch(err) {
            this.logError(err,'start()->scan')
        }
    }

    protected async restartAfterScan(props: PairingProps, scanId?:number, token?:object) {
        // after timeout, re-start to either trigger pairing or scan again
        // we don't do this for enforced scans, as the don't have timeouts, i.e. are always trigger manually
        if (!props.enforcedScan) {

            this.cleanupScan(scanId)
            await sleep(500)
            if (token!==undefined && token!==this.loopToken)
                return
            this.run().catch( err=>{ this.logError(err,'startScanning') })
        }
    }

    protected deregisterScanningDataHandlers() {
        const ai = this.state.scan?.adapters
        if (!ai)
            return;

        ai.forEach( a=> {
            try {
                a.adapter?.onScanStop()
                a.adapter?.off('data',a.handler) 
            } 
            catch { // ignore
            }
        })

        delete this.state.scan.adapters
    }

    protected cleanupScan(scanId?:number) {
        // a scan of an earlier visit must not clean up the one that follows
        if (scanId!==undefined && this.state?.scan && this.state.scan.id!==scanId)
            return
        this.deregisterScanningDataHandlers()
        if (this.state?.scan)
            delete this.state.scan;
    }
    

    protected getPairingRetryDelay():number {
        return 1000;
    }

    protected getScanDelay():number {
        return 2000; // 2s delay
    }

    protected async pauseScanDelay():Promise<boolean> {

        const delay = this.getScanDelay()
        await sleep(delay)
        const interrupted = this.deviceSelectState!==undefined && this.deviceSelectState!==null


        return interrupted
    }

    protected getAdaptersOnInterface( ifaceName:string):AdapterInfo[]{
        const {adapters=[]} = this.state


        const target = adapters.filter( ai=> ai.adapter.getInterface()===ifaceName)
        return target
    }


    protected async stopAdaptersOnInterface( ifaceName:string, maxRetry=3) {
        
        let target = this.getAdaptersOnInterface(ifaceName)
        let tryCnt =0

        if (!target || target.length===0)
            return;

        do {
            const promises = target.map( ai => ai.adapter.stop())
            await Promise.allSettled(promises)

            target = target.filter(ai=> !ai.adapter.isStopped())
        }
        while (++tryCnt<maxRetry && target && target.length>0)
        

    }

    protected failAdaptersOnInterface(name:string) {
        const target = this.getAdaptersOnInterface(name)
        const {capabilities} = this.state

        target.forEach( ai => {
            const {udid} = ai;
            capabilities.forEach( c=> {
                const device = this.getCapabilityDevice(c,udid)
                if (device && !device.interfaceInactive) {
                    device.connectState = 'failed'
                    if (c.selected===udid) {
                        c.connectState = 'failed'
                    }
                }
            })
        })
    }

    protected disableAdaptersOnInterface(name:string) {
        const target = this.getAdaptersOnInterface(name)
        const {capabilities} = this.state


        target.forEach( ai => {
            const {udid} = ai;
            capabilities.forEach( c=> {
                const device = this.getCapabilityDevice(c,udid)
                if (device) {
                    device.interfaceInactive = true
                }
            })
        })
    }    

    protected enableAdaptersOnInterface(name:string) {
        const target = this.getAdaptersOnInterface(name)
        const {capabilities} = this.state

        target.forEach( ai => {
            const {udid} = ai;
            capabilities.forEach( c=> {
                const device = this.getCapabilityDevice(c,udid)                
                if(device)
                    delete device.interfaceInactive 
            })
        })
    }



    protected unselectDisabledInterfaces() {
        const disabled = this.getDisabledInterfaces()
        disabled.forEach( i => this.unselectOnInterface(i.name) )    
    }

    
    protected unselectOnInterface(name: string) {
        const impactedCapabilties = this.getCapabilitiesUsingInterface(name);
        const enabledInterfaces = this.getEnabedInterfaces().filter(i => i.name !== name).map(i => i.name);

        impactedCapabilties.forEach(c => {
            const available = c.devices
                .filter(d => d.interface !== name && enabledInterfaces.includes(d.interface))
                .filter(d=>!this.isOnDeletedList(c,d.udid))

            if (!available?.length) {
                this.getDeviceConfiguration().unselect(c.capability, true);
            }
            else {
                this.getDeviceConfiguration().select(available[0].udid, c.capability, { emit: true });
            }
        });
    }

    protected selectFromInterface(name: string) {
        const impactedCapabilties = this.state.capabilities.filter( c=> !c.selected)
        const enabledInterfaces = this.getEnabedInterfaces().filter(i => i.name !== name).map(i => i.name);

        impactedCapabilties.forEach(c => {
            const available = c.devices
                .filter(d => d.interface === name || enabledInterfaces.includes(d.interface))
                .filter(d=>!this.isOnDeletedList(c,d.udid))


            if (available?.length>0) {
                this.getDeviceConfiguration().select(available[0].udid, c.capability, { emit: true });
            }
        });
    }


    protected getCapabilitiesUsingInterface(name: string):CapabilityData[] {
        return this.state.capabilities.filter(c => {
            return this.getCapabilityDevice(c)?.interface === name;
        });
    }

    protected getEnabedInterfaces():EnrichedInterfaceSetting[] {
        return this.state.interfaces.filter(i => i.enabled===true)
    }
    protected getDisabledInterfaces():EnrichedInterfaceSetting[] {
        return this.state.interfaces.filter(i => !i.enabled)
    }

    protected getPairingInterfaces():Array<string> {
        const interfaces = this.state.capabilities.map (ci=>ci.interface)
        const selected = []
        interfaces.forEach( i=> {
            if (!selected.includes(i))
                selected.push(i)
        })
        return selected;
    }



    protected getDeviceAdapter(udid:string) {
        const {adapters=[]} = this.state
        const target = adapters.find( ai=> ai.udid===udid )
        if (target?.adapter)
            return target?.adapter

        if (this.getDeviceConfiguration().getAdapter(udid)) {
            // Pairing Service and Device Config are out of sync, reload adapaters
            this.state.adapters = this.getDeviceConfiguration().getAdapters(false)            
            return this.getDeviceConfiguration().getAdapter(udid)
        }
    }

    protected async stopAdaptersWithCapability( capability:IncyclistCapability|CapabilityData,udid?:string) {

        const c = this.getCapability(capability)
        if(!c)
            return;
        
        const {adapters=[],capabilities} = this.state
        const maxRetries = 3;

        let target =  udid ? 
            adapters.filter( ai=> ai.udid!==udid && ai.adapter.hasCapability(c.capability) && ai.adapter.getInterface()!=='simulator' ) :
            adapters.filter( ai=> ai.adapter.hasCapability(c.capability) && ai.adapter.getInterface()!=='simulator' )
       
        // if one of the device is an Ant-Device, wee need to stop all other Ant-Devices
        // as Ant does not allow parallel scanning and pairing
        if (target.some( ai=>ai.adapter.getInterface()==='ant'))
            await this.stopAdaptersOnInterface('ant')
        
        const devicesToBeStopped =target
        let tryNo = 0;
        do {
            if (target) {
                const promises = target.map( ai => ai.adapter.stop())
                await Promise.allSettled(promises)
            }

            target = target.filter(ai=> !ai.adapter.isStopped())
        }
        while ( ++tryNo<maxRetries && target && target.length>0)

        devicesToBeStopped.forEach( ai=> {
            capabilities.forEach(c=> {
                if (c.selected===ai.udid)
                    c.connectState = 'paused'
            })
    
        })

       
    }


    protected pauseAdapters(adapters: AdapterInfo[],enforced=false) {
        if (!adapters)
            return;

        const capabilities = this.state.capabilities??[];

        capabilities.forEach(c => {
            if (!enforced && !c.selected && c.connectState === 'failed')
                return;
            const adapter = adapters.find(ai => ai.udid === c.selected)?.adapter;
            adapter?.pause();

        });
    }

    protected resumeAdapters(adapters: AdapterInfo[]=this.state.adapters) {
        if (!adapters?.length)
            return;

        const capabilities = this.state.capabilities??[];

        capabilities.forEach(c => {
            if (!c.selected && c.connectState === 'failed')
                return;
            const adapter = adapters.find(ai => ai.udid === c.selected)?.adapter;
            adapter?.resume();

        });
    }


    protected getDeviceSelectionState():DeviceSelectState {
        const capability = this.settings.capabilityForScan
        const capabilityData = this.getCapability(capability)
        
        const devices = capabilityData?.devices||[]
        const available = devices.filter( d=> this.isInterfaceEnabled(d.interface))
        const isScanning = this.isScanning()
        return {capability, devices:available,isScanning}

    }

    protected emitDeviceSelectState(c:CapabilityData) {

        const devices = c.devices
        const update = clone({capability:c, devices})
        const {onDeviceSelectStateChanged} = this.settings

        if(onDeviceSelectStateChanged)
            onDeviceSelectStateChanged(update)

        this.checkCanStart()

    }

    protected selectCapabilityDevice(capability:IncyclistCapability,udid:string, emitUpdate:boolean=true):boolean {

        if (!this.wouldChangeCapability(capability,udid))
            return;

        // a deliberate (re-)pick overrides an earlier delete, so later redetections stop fighting it
        this.removeFromDeletedList(capability,udid)

        const c = this.getCapability(capability)
        const device = this.getCapabilityDevice(capability,udid)
        c.value = device?.value
        this.getDeviceConfiguration().select(udid,capability,{emit:emitUpdate})

        if (emitUpdate)
            this.emitStateChange( {capabilities:this.state.capabilities})
            
        return true;
    }

    protected deleteCapabilityDevice(capability:IncyclistCapability,udid:string,shouldEmit:boolean=true) { 
        const c = this.getCapability(capability)

        
        
        const target = this.getCapabilityDevice(c,udid)
        if (!target)
            return;

        // device is currently selected
        if (c.selected===udid) {
            this.getDeviceConfiguration().unselect(capability,shouldEmit)
            c.value = undefined;
            c.connectState = undefined
        }
        
        // captured before delete() runs: if this is the device's last remaining capability,
        // delete() purges its adapter/settings entirely, so the udid can't be relied on to
        // recognize the same physical device again - the settings snapshot is the fallback.
        const settings = this.getDeviceAdapter(udid)?.getSettings?.() as IncyclistDeviceSettings

        // the 3rd parameter of DeviceConfigurationService.delete() is `forceSingle`, not `shouldEmit`.
        // deleteCapabilityDevice always deletes the device from this one capability only, so it must
        // always force a single-capability delete - otherwise, deleting the 'control'/'bike' capability
        // would cascade into removing the device from every capability it supports.
        this.getDeviceConfiguration().delete(udid,capability,true)
        this.addToDeletedList(capability,udid,settings)
        this.emitStateChange( {capabilities:this.state.capabilities})
    }

    isScanning() {
        return this.state.scan!==undefined && this.state.scan!==null
    }

    isPairing() {
        return this.state.check!==undefined && this.state?.check!==null
    }

    protected isPairingWaiting() {
        return this.isPairing() && this.state.check.to
    }

    protected async _stopDeviceSelection(changed:boolean) {
        this.deviceSelectState = null

        const wasScanning = this.isScanning()
        const stop = changed || this.isScanning()

        if (stop)
            await this._stop()

        this.emitStateChange({capabilities:this.state.capabilities})
        
        if (stop) {
            if (wasScanning)
                await this.stopAdaptersWithCapability(this.settings.capabilityForScan)
            this.run().catch( err=>{ this.logError(err,'_stopDeviceSelection') })
        }
    }

    private numberOfSelectedCababilities(udid: string) {
        return (this.state.capabilities || []).map(c => c.selected === udid ? 1 : 0).reduce((a, c) => a + c, 0);
    }

    protected addToDeletedList(capability:IncyclistCapability|CapabilityData,udid:string,settings?:IncyclistDeviceSettings ) {
        if (this.isOnDeletedList(capability,udid))
            return;

        const c = this.getCapability(capability)
        this.state.deleted.push( { capability:c.capability,udid,settings })
    }

    // a rider picking the device again - a tile, a device list, or a conflict step's "Use" - is a
    // deliberate choice that overrides an earlier delete; it stops a later redetection from quietly
    // retracting that choice again
    protected removeFromDeletedList(capability:IncyclistCapability|CapabilityData,udid:string ):void {
        const c = this.getCapability(capability)
        if (!c || !this.state.deleted?.length)
            return
        this.state.deleted = this.state.deleted.filter( e=> !(e.capability===c.capability && e.udid===udid))
    }

    protected isOnDeletedList(c:IncyclistCapability|CapabilityData,udid:string ):boolean {
        const capability = this.getCapability(c)

        return this.state.deleted.some( e=> e.capability===capability.capability && e.udid===udid)
    }

    mappedCapability (c:CapabilityInformation):CapabilityData {

        const {devices} = c;
    
        const mapped = {...c} as unknown  as CapabilityData
    
        // deviceName/interface must agree with selected - all three describe the same device, so
        // they have to come from the same (deleted-filtered) list, never a mix of the two
        const available = devices.filter( d=> !this.isOnDeletedList(c.capability as IncyclistCapability,d.udid))

        mapped.deviceNames = available.map(d=>d.name).join(';')
        mapped.selected = available.find( d => d.selected)?.udid
        mapped.deviceName = available.find( d => d.selected)?.name
        mapped.interface = available.find( d => d.selected)?.interface
        mapped.devices = devices as Array<DevicePairingData>
    
        return mapped
    }
    
    protected mappedCapabilities (capabilities:DeviceConfigurationInfo):Array<CapabilityData> {
        const caps = []
        const ci = capabilities ? Object.keys(capabilities) || [] : []
        ci.forEach( name=> {
            const c = capabilities[name]
            caps.push(this.mappedCapability(c))
        })        
        return caps
    }

    reset() {
        super.reset()

        if (this.state?.scanTo) {
            this.state.scanTo.unref()
            clearTimeout(this.state.scanTo)
        }

        if (this.state?.check?.to) {
            this.state.check.to.unref()
            clearTimeout(this.state.check.to)
        }
        this.removePairingCallbacks()
        this.removeScanningCallbacks()
        this.visitOpen = false
        delete this.visitOpenedAt
        this.attemptHungLogged = false
        this.pendingConflicts = []
        this.manualConflicts.clear()
        this.clearConflictSettleTimer()
        this.resetSearch()
    }

    @Injectable
    protected getUnitConverter() {
        return useUnitConverter()
    }

    @Injectable
    protected getDeviceConfiguration() {
        return this.configuration??useDeviceConfiguration()
    }

    @Injectable
    protected getDeviceAccess() {
        return this.access??useDeviceAccess()
    }

    @Injectable
    protected getDeviceRide() {
        return this.rideService??useDeviceRide()
    }

    
}


export const useDevicePairing = () => DevicePairingService.getInstance()



