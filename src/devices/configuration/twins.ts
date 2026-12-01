import { IncyclistCapability } from 'incyclist-devices'
import { DeviceListEntry, TwinConfigurationAccess, TwinDeviceSettings, TwinHalf, TwinSide, TwinAttachment } from './model'

type Halves = Partial<Record<TwinSide,TwinHalf>>

const OPPOSITE:Record<TwinSide,TwinSide> = { left: 'right', right: 'left' }

// controllers which can consist of two halves
const TWIN_MODELS = new Set(['Zwift Click', 'Zwift Ride'])

// how long a second half which matches as well may show up, before an added half is saved
const CONFIRMATION_DELAY = 15000

/**
 * Keeps one device entry per controller which consists of two halves (Zwift Click v2, Zwift Ride).
 *
 * Each half is a Bluetooth device of its own. Which side it is, is part of the settings the devices library announces.
 * Entries which have been saved by earlier versions know neither the side nor the other half: they are migrated as the
 * halves are found, with or without a device search.
 *
 * Two saved halves are only merged once both have been found in the same session, as nothing else tells which left half
 * belongs to which right one. For a single saved half the other one is added if there is exactly one candidate
 */
export class TwinControllers {

    // settings of the halves found in this session, by address
    protected found = new Map<string,TwinDeviceSettings>()
    // addresses which have reported that they are not a half of a controller
    protected excluded = new Set<string>()
    // halves which have been added to a controller, but are not saved yet
    protected attachments = new Map<string,TwinAttachment>()
    // controllers for which more than one other half has been found
    protected ambiguous = new Set<string>()
    // the partner hints given to the adapters
    protected hints = new Map<string,string>()

    constructor(protected config:TwinConfigurationAccess) {}

    /**
     * Applies a found half to the saved devices. It never adds a device
     *
     * @param settings the settings announced by the devices library
     * @param udid     the saved device they belong to, if there is one
     */
    migrate(settings:TwinDeviceSettings, udid?:string):void {
        if (!settings?.side || !settings.address)
            return

        const controller = this.assign(settings, udid)
        if (controller)
            this.merge(controller, settings)
        this.updateHints()
    }

    /**
     * Applies a device which has been found by a search to the configuration
     *
     * @param settings the settings announced by the devices library
     * @param udid     the device they belong to, if it is known already
     * @returns the udid of the controller, or `undefined` if the settings describe a device of its own which still has
     *          to be added
     */
    apply(settings:TwinDeviceSettings, udid?:string):string|undefined {
        if (!settings?.side || !settings.address)
            return udid

        const controller = this.assign(settings, udid)

        const attachment = controller ? this.attachments.get(controller) : undefined
        if (attachment && attachment.half.address===settings.address)
            attachment.reportedBySearch = true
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
        if (!settings?.side || this.isUndecided(udid))
            return udid

        const own = this.getSettings(udid)
        const side = this.getSingleSide(own)
        if (!side || !this.isFound(own,side))
            return udid

        // only merge if there is no doubt about which two halves belong together
        const partners = this.findSingles(own, OPPOSITE[side])
        if (partners.length!==1 || this.findSingles(own, side).length!==1 || this.isUndecided(partners[0].udid))
            return udid

        return this.mergeEntries(udid, partners[0].udid)
    }

    /**
     * Takes note of a device which has reported that it is not a half of a controller
     */
    exclude(address:string):void {
        this.excluded.add(address)
        this.updateHints()
    }

    /**
     * Where exactly two separately saved devices share the name of a controller, each one is told that the other one may
     * be its second half, so that both can be connected before their sides are known. This is never saved
     */
    updateHints():void {
        const hints = this.collectHints()

        this.config.getDevices().forEach( ({udid}) => {
            const partner = hints.get(udid)
            if (this.hints.get(udid)===partner?.address)
                return

            const adapter = this.config.getAdapter(udid) as unknown as { setPartnerHint?:(half?:TwinHalf)=>void }
            // older versions of the devices library do not support hints
            if (!adapter?.setPartnerHint)
                return

            adapter.setPartnerHint(partner)
            if (partner)
                this.hints.set(udid, partner.address)
            else
                this.hints.delete(udid)
            this.config.refresh(udid)
        })
    }

    /**
     * Forgets everything which is known about a device which has been removed
     */
    remove(udid:string):void {
        clearTimeout(this.attachments.get(udid)?.timer)
        this.attachments.delete(udid)
        this.ambiguous.delete(udid)
        this.hints.delete(udid)
    }

    /**
     * Stops all pending activities
     */
    reset():void {
        this.attachments.forEach( a => clearTimeout(a.timer))
        this.attachments.clear()
        this.ambiguous.clear()
        this.hints.clear()
        this.found.clear()
        this.excluded.clear()
    }

    // assigns a found half to a saved controller, returns the udid of that controller
    protected assign(settings:TwinDeviceSettings, udid?:string):string|undefined {
        this.found.set(settings.address, settings)

        if (!udid) {
            this.rejectSecondCandidate(settings)
            const controller = this.findControllerLacking(settings)
            if (controller)
                this.attach(controller, settings)
            return controller
        }

        this.addHalf(udid, settings)
        this.confirmLater(udid)
        this.attachFoundHalf(udid)
        return udid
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

    protected isTwinModel(settings?:TwinDeviceSettings):boolean {
        return settings?.interface==='ble' && settings.protocol==='zwift-play' && TWIN_MODELS.has(settings.name)
    }

    protected getSingleSide(settings?:TwinDeviceSettings):TwinSide|undefined {
        const sides = Object.keys(this.getHalves(settings)) as TwinSide[]
        return sides.length===1 ? sides[0] : undefined
    }

    protected isFound(settings:TwinDeviceSettings, side:TwinSide):boolean {
        const half = this.getHalves(settings)[side]
        return !!half && this.found.has(half.address)
    }

    // a controller with an added half which is not saved yet, or with several candidates for it
    protected isUndecided(udid:string):boolean {
        return this.attachments.has(udid) || this.ambiguous.has(udid)
    }

    // entries of the same model which are a single, found half of the given side
    protected findSingles(model:TwinDeviceSettings, side:TwinSide):DeviceListEntry[] {
        return this.config.getDevices().filter( d=> {
            const settings = this.getSettings(d.udid)
            return this.isSameModel(settings,model) && this.getSingleSide(settings)===side && this.isFound(settings,side)
        })
    }

    // entries of a model which only know one half
    protected findIncomplete(model:TwinDeviceSettings):DeviceListEntry[] {
        return this.config.getDevices().filter( d=>
            this.isSameModel(d.settings as TwinDeviceSettings, model) && !(d.settings as TwinDeviceSettings).halves)
    }

    protected isSaved(address:string):boolean {
        return this.config.getDevices().some( d=> {
            const {address:own, halves} = d.settings as TwinDeviceSettings
            return [own, halves?.left?.address, halves?.right?.address].includes(address)
        })
    }

    // found halves of a model and side which no saved device knows
    protected findUnknownHalves(model:TwinDeviceSettings, side:TwinSide):TwinDeviceSettings[] {
        return [...this.found.values()].filter( s=>
            this.isSameModel(s,model) && s.side===side && !this.isSaved(s.address))
    }

    // the only saved controller of a model, if the found half is the only candidate for its missing one
    protected findControllerLacking(settings:TwinDeviceSettings):string|undefined {
        const incomplete = this.findIncomplete(settings)
        if (incomplete.length!==1)
            return

        const {udid} = incomplete[0]
        if (this.isUndecided(udid) || this.getSingleSide(this.getSettings(udid))!==OPPOSITE[settings.side])
            return

        return this.findUnknownHalves(settings, settings.side).length===1 ? udid : undefined
    }

    // a controller whose side is known only now may lack a half which has been found before
    protected attachFoundHalf(udid:string):void {
        const own = this.getSettings(udid)
        const side = this.getSingleSide(own)
        if (!side || !this.isTwinModel(own) || this.isUndecided(udid))
            return

        const [candidate] = this.findUnknownHalves(own, OPPOSITE[side])
        if (candidate && this.findControllerLacking(candidate)===udid)
            this.attach(udid, candidate)
    }

    // the half is used right away, but only saved once there is no doubt that it is the right one
    protected attach(udid:string, settings:TwinDeviceSettings):void {
        const adapter = this.config.getAdapter(udid)
        const own = this.getSettings(udid)
        if (!adapter || !own)
            return

        // the devices library may have created an adapter for the half, which must not shadow the controller
        const separate = this.config.createAdapter(settings)
        if (separate && separate!==adapter)
            this.config.forgetAdapter(separate)

        const {side,address,id} = settings
        this.attachments.set(udid, { half: { address, id }, side, settings, previous: own, reportedBySearch: false })
        adapter.settings = this.withHalves(own, { ...this.getHalves(own), [side]: { address, id } })

        this.config.log({message:'twin controller: half assigned', udid, side, address})
        this.config.refresh(udid)
        this.confirmLater(udid)
    }

    // starts the confirmation time, once the saved half and the added one both have been found
    protected confirmLater(udid:string):void {
        const attachment = this.attachments.get(udid)
        if (!attachment || attachment.timer || !this.found.has(attachment.previous.address))
            return

        attachment.timer = setTimeout( ()=> { this.confirm(udid) }, CONFIRMATION_DELAY)
    }

    protected confirm(udid:string):void {
        this.attachments.delete(udid)
        const settings = this.getSettings(udid)
        if (settings && this.save(udid, settings))
            this.config.changed(udid)
    }

    // with a second candidate for the missing half, none of the two is used
    protected rejectSecondCandidate(settings:TwinDeviceSettings):void {
        const entry = [...this.attachments.entries()].find( ([,a])=>
            a.side===settings.side && a.half.address!==settings.address && this.isSameModel(a.settings, settings))
        if (!entry)
            return

        const [udid, attachment] = entry
        clearTimeout(attachment.timer)
        this.attachments.delete(udid)
        this.ambiguous.add(udid)

        const adapter = this.config.getAdapter(udid)
        if (adapter)
            adapter.settings = attachment.previous
        this.config.log({message:'twin controller: half removed', udid, reason:'more than one candidate',
            address:attachment.half.address, second:settings.address})
        this.config.refresh(udid)

        // a search would have listed the first one, if it had not been taken for the missing half
        if (attachment.reportedBySearch)
            this.config.addDevice(attachment.settings)
    }

    protected addHalf(udid:string, settings:TwinDeviceSettings):void {
        const adapter = this.config.getAdapter(udid)
        const own = this.getSettings(udid)
        if (!adapter || !own)
            return

        const next = this.getSettingsWithHalf(own, settings)
        if (next!==own)
            adapter.settings = next

        if (this.save(udid, next))
            this.config.changed(udid)
    }

    protected getSettingsWithHalf(own:TwinDeviceSettings, settings:TwinDeviceSettings):TwinDeviceSettings {
        const {side,address,id} = settings
        // both halves of a complete controller are known
        if (own.halves?.left && own.halves.right)
            return own

        const halves = { ...this.getHalves(own) }
        if (halves[side]?.address===address)
            return own

        // the half has been saved with the other side
        if (halves[OPPOSITE[side]]?.address===address)
            delete halves[OPPOSITE[side]]

        return this.withHalves(own, { ...halves, [side]: { address, id } })
    }

    // A pair is only saved once both halves were found in this session. Until then it applies to this session only.
    // Returns true if the saved settings have changed
    protected save(udid:string, settings:TwinDeviceSettings):boolean {
        const entry = this.getEntry(udid)
        if (!entry || this.attachments.has(udid))
            return false

        const {halves} = settings
        if (halves && !(this.isFound(settings,'left') && this.isFound(settings,'right')))
            return false

        const saved = entry.settings as TwinDeviceSettings
        const unchanged = saved.address===settings.address && saved.side===settings.side && Boolean(saved.halves)===Boolean(halves)
        entry.settings = settings
        if (halves && !saved.halves) {
            // a stored name would hide the one which tells the halves that are covered
            delete entry.displayName
            this.config.log({message:'twin controller: pair saved', udid, left:halves.left.address, right:halves.right.address})
        }
        return !unchanged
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
        this.remove(drop)
        if (droppedAdapter)
            this.config.discardAdapter(droppedAdapter)

        this.config.getAdapter(keep).settings = settings
        this.save(keep, settings)

        this.config.log({message:'twin controller: entries merged', udid:keep, removed:drop})
        this.config.changed(keep)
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

    // the partner each device should be told about
    protected collectHints():Map<string,TwinHalf> {
        const hints = new Map<string,TwinHalf>()
        const singles = this.config.getDevices().filter( d=> {
            const settings = d.settings as TwinDeviceSettings
            return this.isTwinModel(settings) && !settings.halves && !!settings.address
        })

        TWIN_MODELS.forEach( name => {
            const pair = singles.filter( d=> (d.settings as TwinDeviceSettings).name===name)
            if (pair.length!==2 || !this.canBePair(pair))
                return

            pair.forEach( (entry,idx) => {
                const {address,id} = pair[1-idx].settings as TwinDeviceSettings
                hints.set(entry.udid, {address,id})
            })
        })
        return hints
    }

    protected canBePair(entries:DeviceListEntry[]):boolean {
        const settings = entries.map( d=> d.settings as TwinDeviceSettings)
        if (settings.some( s=> this.excluded.has(s.address)))
            return false

        const [first, second] = settings.map( s=> s.side)
        return !first || first!==second
    }
}
