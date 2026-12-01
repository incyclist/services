import { IncyclistCapability } from 'incyclist-devices'
import { DeviceListEntry, TwinConfigurationAccess, TwinDeviceSettings, TwinHalf, TwinSide } from './model'

type Halves = Partial<Record<TwinSide,TwinHalf>>

const OPPOSITE:Record<TwinSide,TwinSide> = { left: 'right', right: 'left' }

/**
 * Keeps one device entry per controller which consists of two halves (Zwift Click v2, Zwift Ride).
 *
 * Each half is a Bluetooth device of its own. Which side it is, is part of the settings the devices library announces.
 * Two halves are only saved as one controller once both have been found in the same session, as nothing else tells
 * which left half belongs to which right one
 */
export class TwinControllers {

    // addresses of the halves found in this session
    protected found = new Set<string>()

    constructor(protected config:TwinConfigurationAccess) {}

    /**
     * Applies a found device to the configuration
     *
     * @param settings the settings announced by the devices library
     * @param udid     the device they belong to, if it is known already
     * @returns the udid of the controller, or `undefined` if the settings describe a device of its own which still has
     *          to be added
     */
    apply(settings:TwinDeviceSettings, udid?:string):string|undefined {
        if (!settings?.side || !settings.address)
            return udid

        this.found.add(settings.address)

        const controller = udid ?? this.attachToIncomplete(settings)
        if (!controller)
            return

        this.addHalf(controller, settings)
        return controller
    }

    /**
     * Merges a device with the separately saved entry of its other half, if both were found
     *
     * @param udid     the device of the found settings
     * @param settings the settings announced by the devices library
     * @returns the udid which remains
     */
    merge(udid:string, settings:TwinDeviceSettings):string {
        if (!settings?.side)
            return udid

        const own = this.getSettings(udid)
        const side = this.getSingleSide(own)
        if (!side || !this.isFound(own,side))
            return udid

        // only merge if there is no doubt about which two halves belong together
        const partners = this.findSingles(own, OPPOSITE[side])
        if (partners.length!==1 || this.findSingles(own, side).length!==1)
            return udid

        return this.mergeEntries(udid, partners[0].udid)
    }

    protected getHalves(settings?:TwinDeviceSettings):Halves {
        if (settings?.halves)
            return settings.halves
        if (!settings?.side)
            return {}
        return { [settings.side]: { address: settings.address, id: settings.id } }
    }

    // the left half identifies a complete controller: it is the one to connect to, also for older app versions
    protected withHalves(settings:TwinDeviceSettings, halves:Halves):TwinDeviceSettings {
        const result:TwinDeviceSettings = { ...settings }

        if (halves.left && halves.right) {
            delete result.side
            return { ...result, address: halves.left.address, id: halves.left.id, halves }
        }

        delete result.halves
        return { ...result, side: halves.left ? 'left' : 'right' }
    }

    protected getSettings(udid:string):TwinDeviceSettings|undefined {
        const adapterSettings = this.config.getAdapter(udid)?.getSettings()
        return (adapterSettings ?? this.getEntry(udid)?.settings) as TwinDeviceSettings|undefined
    }

    protected getEntry(udid:string):DeviceListEntry|undefined {
        return this.config.getDevices().find( d=> d.udid===udid)
    }

    protected isSameModel(a:TwinDeviceSettings, b:TwinDeviceSettings):boolean {
        return a?.interface===b?.interface && a?.protocol===b?.protocol && a?.name===b?.name
    }

    protected getSingleSide(settings?:TwinDeviceSettings):TwinSide|undefined {
        const sides = Object.keys(this.getHalves(settings)) as TwinSide[]
        return sides.length===1 ? sides[0] : undefined
    }

    protected isFound(settings:TwinDeviceSettings, side:TwinSide):boolean {
        const half = this.getHalves(settings)[side]
        return !!half && this.found.has(half.address)
    }

    // entries of the same model which are a single, found half of the given side
    protected findSingles(model:TwinDeviceSettings, side:TwinSide):DeviceListEntry[] {
        return this.config.getDevices().filter( d=> {
            const settings = this.getSettings(d.udid)
            return this.isSameModel(settings,model) && this.getSingleSide(settings)===side && this.isFound(settings,side)
        })
    }

    // a new half which completes exactly one known controller that lacks it
    protected attachToIncomplete(settings:TwinDeviceSettings):string|undefined {
        const candidates = this.config.getDevices().filter( d=> {
            const known = this.getSettings(d.udid)
            return this.isSameModel(known,settings) && this.getSingleSide(known)===OPPOSITE[settings.side]
        })
        if (candidates.length!==1)
            return

        const {udid} = candidates[0]

        // the devices library may have created an adapter for the half, which must not shadow the controller
        const separate = this.config.createAdapter(settings)
        if (separate && separate!==this.config.getAdapter(udid))
            this.config.forgetAdapter(separate)

        this.config.log({message:'twin controller: half assigned', udid, side:settings.side, address:settings.address})
        return udid
    }

    protected addHalf(udid:string, settings:TwinDeviceSettings):void {
        const adapter = this.config.getAdapter(udid)
        const own = this.getSettings(udid)
        if (!adapter || !own)
            return

        const halves = this.getHalves(own)
        const {side,address,id} = settings
        const isNew = halves[side]?.address!==address
        const next = isNew ? this.withHalves(own, { ...halves, [side]: { address, id } }) : own
        if (isNew)
            adapter.settings = next

        this.save(udid, next)
    }

    // A pair is only saved once both halves were found in this session. Until then it applies to this session only
    protected save(udid:string, settings:TwinDeviceSettings):void {
        const entry = this.getEntry(udid)
        if (!entry)
            return

        const {halves} = settings
        if (halves && !(this.isFound(settings,'left') && this.isFound(settings,'right')))
            return

        const wasPair = !!(entry.settings as TwinDeviceSettings).halves
        entry.settings = settings
        if (halves && !wasPair) {
            // a stored name would hide the one which tells the halves that are covered
            delete entry.displayName
            this.config.log({message:'twin controller: pair saved', udid, left:halves.left.address, right:halves.right.address})
        }
    }

    protected mergeEntries(first:string, second:string):string {
        const controller = this.config.getCapabilities().find( c=> c.capability===IncyclistCapability.AppControl)
        const isSelected = (udid:string) => controller?.selected===udid
        const isLeft = (udid:string) => this.getSingleSide(this.getSettings(udid))==='left'

        const keep = [first,second].find(isSelected) ?? [first,second].find(isLeft)
        const drop = keep===first ? second : first

        const kept = this.getSettings(keep)
        const halves = { ...this.getHalves(this.getSettings(drop)), ...this.getHalves(kept) }
        const settings = this.withHalves(kept, halves)

        const droppedAdapter = this.config.getAdapter(drop)
        this.replaceInCapabilities(drop, keep)
        this.config.removeDevice(drop)
        if (droppedAdapter)
            this.config.forgetAdapter(droppedAdapter)

        this.config.getAdapter(keep).settings = settings
        this.save(keep, settings)

        this.config.log({message:'twin controller: entries merged', udid:keep, removed:drop})
        return keep
    }

    // selection and disabled state of a capability are preserved
    protected replaceInCapabilities(removed:string, kept:string):void {
        this.config.getCapabilities().forEach( c=> {
            if (c.selected===removed)
                c.selected = kept
            if (c.devices.includes(removed))
                c.devices = [...new Set(c.devices.map( udid=> udid===removed ? kept : udid))]
        })
    }
}
