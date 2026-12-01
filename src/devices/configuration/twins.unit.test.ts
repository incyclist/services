import { TwinControllers } from './twins'
import { CapabilitySetting, DeviceListEntry, TwinDeviceSettings } from './model'

const ride = { interface: 'ble', protocol: 'zwift-play', name: 'Zwift Ride' } as const

const L = { ...ride, address: 'L1', id: 'L1', side: 'left' } as TwinDeviceSettings
const R = { ...ride, address: 'R1', id: 'R1', side: 'right' } as TwinDeviceSettings
const L2 = { ...L, address: 'L2', id: 'L2' } as TwinDeviceSettings
// what older app versions saved: no side
const legacy = (s:TwinDeviceSettings) => { const copy = { ...s }; delete copy.side; return copy }

const addresses = (s:TwinDeviceSettings) => [s.address, s.halves?.left?.address, s.halves?.right?.address]

// the parts of the device configuration which are used, adapters behave like those of the devices library
class Configuration {
    devices:DeviceListEntry[] = []
    capabilities:CapabilitySetting[] = [{ capability: 'app_control', selected: undefined, devices: [] }]
    adapters:Record<string,any> = {}
    forgotten:any[] = []
    discarded:any[] = []
    // the saved settings, as they were at each write
    writes:DeviceListEntry[][] = []
    refreshed:string[] = []
    added:TwinDeviceSettings[] = []
    logs:string[] = []
    protected nextId = 0

    twins = new TwinControllers({
        getDevices: () => this.devices,
        getCapabilities: () => this.capabilities,
        getAdapter: udid => this.adapters[udid],
        createAdapter: settings => this.createAdapter(settings) as any,
        forgetAdapter: adapter => { this.forgotten.push(adapter) },
        discardAdapter: adapter => { this.discarded.push(adapter) },
        changed: () => { this.writes.push(structuredClone(this.devices)) },
        refresh: udid => { this.refreshed.push(udid) },
        addDevice: settings => { this.added.push(settings); this.find(settings) },
        removeDevice: udid => {
            delete this.adapters[udid]
            this.devices = this.devices.filter( d=> d.udid!==udid)
        },
        log: event => { this.logs.push(event.message) }
    })

    createAdapter(settings:TwinDeviceSettings) {
        const adapter = {
            settings: { ...settings },
            hint: undefined as unknown,
            setPartnerHint(half:unknown) { this.hint = half },
            getSettings() { return this.settings },
            isEqual(other:TwinDeviceSettings) {
                return addresses(this.settings).some( a=> !!a && addresses(other).includes(a))
            }
        }
        return adapter
    }

    // an entry which has been saved earlier
    saved(udid:string, settings:TwinDeviceSettings, selected = false) {
        this.adapters[udid] = this.createAdapter(settings)
        this.devices.push({ udid, settings: { ...settings } })
        const controller = this.capabilities[0]
        controller.devices.push(udid)
        if (selected)
            controller.selected = udid
    }

    udidOf(settings:TwinDeviceSettings):string|undefined {
        return Object.keys(this.adapters).find( key=> this.adapters[key].isEqual(settings))
    }

    // a device has been announced, outside of a search
    announce(settings:TwinDeviceSettings):void {
        this.twins.migrate(settings, this.udidOf(settings))
    }

    // a device has been found by a search, in the order the configuration service processes it
    find(settings:TwinDeviceSettings):string {
        this.announce(settings)
        let udid = this.udidOf(settings)
        udid = this.twins.apply(settings, udid)
        if (!udid) {
            udid = `new-${++this.nextId}`
            this.saved(udid, settings, this.capabilities[0].selected===undefined)
        }
        return this.twins.merge(udid, settings)
    }

    entry(udid:string) { return this.devices.find( d=> d.udid===udid) }
    settingsOf(udid:string) { return this.entry(udid).settings as TwinDeviceSettings }
    get controller() { return this.capabilities[0] }
}

const R2 = { ...R, address: 'R2', id: 'R2' } as TwinDeviceSettings
// longer than the time in which a second candidate can show up
const CONFIRMED = 16000

const pair = { left: { address: 'L1', id: 'L1' }, right: { address: 'R1', id: 'R1' } }
const savedPair = { ...ride, address: 'L1', id: 'L1', halves: pair } as TwinDeviceSettings

describe('TwinControllers', () => {
    let config:Configuration

    beforeEach( ()=>{ 
        jest.useFakeTimers()
        config = new Configuration() 
    })
    afterEach( ()=>{ 
        config.twins.reset()
        jest.useRealTimers() 
    })

    describe('first launch', () => {

        test.each([[R,L],[L,R]])('both halves result in one entry, identified by the left half', (first, second) => {
            const udid = config.find(first)
            expect(config.find(second)).toBe(udid)
            jest.advanceTimersByTime(CONFIRMED)

            expect(config.devices).toHaveLength(1)
            expect(config.settingsOf(udid)).toEqual(savedPair)
            expect(config.controller).toMatchObject({ selected: udid, devices: [udid] })
        })

        test('a single half is saved with its side', () => {
            const udid = config.find(R)
            expect(config.settingsOf(udid)).toMatchObject({ address: 'R1', side: 'right' })
            expect(config.settingsOf(udid).halves).toBeUndefined()
        })
    })

    describe('later launches', () => {

        beforeEach( ()=>{ config.saved('twin', savedPair, true) })

        test.each([[L,R],[R,L]])('either half is recognised, nothing changes', (first, second) => {
            expect(config.find(first)).toBe('twin')
            expect(config.find(second)).toBe('twin')

            expect(config.devices).toHaveLength(1)
            expect(config.settingsOf('twin')).toEqual(savedPair)
            expect(config.controller.selected).toBe('twin')
        })

        test.each([L,R])('one half alone belongs to the saved controller', (half) => {
            expect(config.find(half)).toBe('twin')
            expect(config.settingsOf('twin')).toEqual(savedPair)
        })
    })

    describe('a single saved half', () => {

        beforeEach( ()=>{ config.saved('twin', R, true) })

        test.each(['announce','find'] as const)('the other half is used right away, but not saved yet (%s)', (how) => {
            config.announce(R)
            config[how](L)

            expect(config.adapters.twin.settings).toEqual(savedPair)
            expect(config.settingsOf('twin')).toEqual(R)
            expect(config.refreshed).toContain('twin')
            expect(config.devices).toHaveLength(1)
        })

        test.each([[R,L],[L,R]])('the pair is saved 15 s after both halves were found', (first, second) => {
            config.announce(first)
            config.announce(second)

            jest.advanceTimersByTime(14000)
            expect(config.settingsOf('twin')).toEqual(R)

            jest.advanceTimersByTime(2000)
            expect(config.settingsOf('twin')).toEqual(savedPair)
            expect(config.writes).toHaveLength(1)
            expect(config.controller.selected).toBe('twin')
        })

        test('nothing is saved while the own half is missing', () => {
            config.announce(L)
            jest.advanceTimersByTime(60000)

            expect(config.settingsOf('twin')).toEqual(R)
            expect(config.writes).toHaveLength(0)
        })

        test('announcing the halves again does not postpone or skip the confirmation', () => {
            config.announce(R)
            config.announce(L)
            jest.advanceTimersByTime(10000)
            config.announce(L)
            config.announce(R)

            expect(config.settingsOf('twin')).toEqual(R)
            jest.advanceTimersByTime(6000)
            expect(config.settingsOf('twin')).toEqual(savedPair)
        })

        test('a second candidate removes the added half and nothing is saved', () => {
            config.announce(R)
            config.announce(L)
            config.announce(L2)
            jest.advanceTimersByTime(60000)

            expect(config.adapters.twin.settings).toEqual(R)
            expect(config.settingsOf('twin')).toEqual(R)
            expect(config.devices).toHaveLength(1)
            expect(config.added).toEqual([])
            expect(config.logs).toContain('twin controller: half removed')
        })

        test('no half is added again after a second candidate', () => {
            config.announce(R)
            config.announce(L)
            config.announce(L2)
            config.announce(L)
            config.announce(R)
            jest.advanceTimersByTime(60000)

            expect(config.settingsOf('twin')).toEqual(R)
        })

        test('during a search both candidates are listed as devices of their own, nothing is merged', () => {
            config.find(R)
            expect(config.find(L)).toBe('twin')

            const second = config.find(L2)

            expect(second).not.toBe('twin')
            expect(config.added).toEqual([L])
            expect(config.devices).toHaveLength(3)
            expect(config.settingsOf('twin')).toEqual(R)
        })

        test('a candidate after the pair has been saved changes nothing', () => {
            config.announce(R)
            config.announce(L)
            jest.advanceTimersByTime(CONFIRMED)

            config.announce(L2)

            expect(config.settingsOf('twin')).toEqual(savedPair)
        })

        test('the adapter the devices library created for the new half is forgotten', () => {
            config.announce(L)
            expect(config.forgotten).toHaveLength(1)
        })

        test('with two controllers lacking that half nothing is assigned', () => {
            config.saved('other', R2)

            const udid = config.find(L)

            expect(udid).not.toBe('twin')
            expect(config.devices).toHaveLength(3)
        })
    })

    describe('a single entry saved by an earlier version', () => {

        beforeEach( ()=>{ config.saved('twin', legacy(R), true) })

        test('its side is saved as soon as it is found, and no device is added', () => {
            config.announce(R)

            expect(config.settingsOf('twin')).toEqual(R)
            expect(config.writes).toHaveLength(1)
        })

        test.each([[R,L],[L,R]])('the other half is added, whatever is found first', (first, second) => {
            config.announce(first)
            config.announce(second)
            jest.advanceTimersByTime(CONFIRMED)

            expect(config.devices).toHaveLength(1)
            expect(config.settingsOf('twin')).toEqual(savedPair)
        })

        test('two candidates found before the own side is known: none is added', () => {
            config.announce(L)
            config.announce(L2)
            config.announce(R)
            jest.advanceTimersByTime(CONFIRMED)

            expect(config.settingsOf('twin')).toEqual(R)
        })

        test('a half of another model is not added', () => {
            config.announce(R)
            config.announce({ ...L, name: 'Zwift Click' })
            jest.advanceTimersByTime(CONFIRMED)

            expect(config.settingsOf('twin')).toEqual(R)
        })
    })

    describe('partner hints', () => {

        const hint = (udid:string) => config.adapters[udid].hint

        beforeEach( ()=>{
            config.saved('l', legacy(L))
            config.saved('r', legacy(R), true)
        })

        test('two entries with the same name are told about each other, nothing is saved', () => {
            config.twins.updateHints()

            expect(hint('l')).toEqual({ address: 'R1', id: 'R1' })
            expect(hint('r')).toEqual({ address: 'L1', id: 'L1' })
            expect(config.refreshed).toEqual(['l','r'])
            expect(config.writes).toHaveLength(0)
        })

        test('a refresh only happens when a hint changes', () => {
            config.twins.updateHints()
            config.twins.updateHints()

            expect(config.refreshed).toHaveLength(2)
        })

        test('entries which already have opposite sides still get one', () => {
            config = new Configuration()
            config.saved('l', L)
            config.saved('r', R)

            config.twins.updateHints()

            expect(hint('l')).toEqual({ address: 'R1', id: 'R1' })
        })

        test.each([
            ['one', 1],
            ['three', 3],
            ['four', 4],
        ])('no hint with %s entries', (_name, count) => {
            config = new Configuration()
            const entries = [L,R,L2,R2].slice(0,count)
            entries.forEach( (s,i) => config.saved(`${i}`, legacy(s)))

            config.twins.updateHints()

            entries.forEach( (_s,i) => expect(hint(`${i}`)).toBeUndefined())
        })

        test('the hint is dropped if both report the same side', () => {
            config = new Configuration()
            config.saved('l', legacy(L))
            config.saved('l2', legacy(L2))
            config.twins.updateHints()

            config.announce(L)
            config.announce(L2)

            expect(hint('l')).toBeUndefined()
            expect(hint('l2')).toBeUndefined()
            expect(config.devices).toHaveLength(2)
        })

        test('the hint is dropped for a device which reports that it is not a half', () => {
            config.twins.updateHints()

            config.twins.exclude('R1')

            expect(hint('l')).toBeUndefined()
            expect(hint('r')).toBeUndefined()
        })
    })

    describe('entries saved by earlier versions', () => {

        test.each([
            ['right', 'r', 'r'],
            ['left', 'l', 'l'],
            ['none', undefined, 'l'],
        ])('two entries with the %s one selected are merged', (_name, selected, expected) => {
            config.saved('l', legacy(L), selected==='l')
            config.saved('r', legacy(R), selected==='r')

            config.find(R)
            config.find(L)

            expect(config.devices.map( d=>d.udid)).toEqual([expected])
            expect(config.settingsOf(expected)).toEqual(savedPair)
            expect(config.controller.devices).toEqual([expected])
            expect(config.controller.selected).toBe(selected ? expected : undefined)
            expect(config.discarded).toHaveLength(1)
            expect(config.logs).toContain('twin controller: entries merged')
        })

        test.each([
            ['right', 'r', 'r'],
            ['left', 'l', 'l'],
            ['none', undefined, 'l'],
        ])('are migrated without a search, with the %s one selected', (_name, selected, expected) => {
            config.saved('l', legacy(L), selected==='l')
            config.saved('r', legacy(R), selected==='r')
            config.twins.updateHints()

            config.announce(L)
            config.announce(R)

            expect(config.devices).toEqual([{ udid: expected, settings: savedPair }])
            expect(config.controller).toEqual({ capability: 'app_control', devices: [expected], selected: selected ? expected : undefined })
            expect(config.added).toEqual([])
            // the merge is a single write
            expect(config.writes.at(-1)).toEqual(config.devices)
            expect(config.writes.filter( w=> w.length===1)).toHaveLength(1)
        })

        test('an interrupted migration is completed by a later launch', () => {
            config.saved('l', legacy(L))
            config.saved('r', legacy(R), true)
            config.announce(R)
            const saved = structuredClone(config.devices)

            // next launch: only the saved settings remain
            config = new Configuration()
            saved.forEach( d=> config.saved(d.udid, d.settings as TwinDeviceSettings, d.udid==='r'))
            config.twins.updateHints()
            expect(config.adapters.r.hint).toEqual({ address: 'L1', id: 'L1' })
            config.announce(L)
            config.announce(R)

            expect(config.devices).toEqual([{ udid: 'r', settings: savedPair }])
        })

        test('migrated settings stay as they are on later launches', () => {
            config.saved('twin', savedPair, true)
            config.twins.updateHints()

            config.announce(L)
            config.announce(R)
            jest.advanceTimersByTime(CONFIRMED)

            expect(config.writes).toHaveLength(0)
            expect(config.adapters.twin.hint).toBeUndefined()
        })

        test('one left and one right found among four entries are merged', () => {
            [L,R,L2,R2].forEach( (s,i) => config.saved(`${i}`, legacy(s), i===1))

            config.announce(L)
            config.announce(R)

            expect(config.devices.map( d=>d.udid)).toEqual(['1','2','3'])
        })

        test('with two controllers switched on nothing is merged once both of a side are found', () => {
            [L,L2,R,R2].forEach( (s,i) => config.saved(`${i}`, legacy(s)))

            config.announce(L)
            config.announce(L2)
            config.announce(R)
            config.announce(R2)

            expect(config.devices).toHaveLength(4)
        })

        test('first generation Clicks stay as they are', () => {
            const click = { ...legacy(L), name: 'Zwift Click' } as TwinDeviceSettings
            config.saved('a', click, true)
            config.saved('b', { ...click, address: 'C2', id: 'C2' })

            config.announce(click)
            config.announce({ ...click, address: 'C2', id: 'C2' })
            jest.advanceTimersByTime(CONFIRMED)

            expect(config.devices).toHaveLength(2)
            expect(config.writes).toHaveLength(0)
        })

        test('a half which had been saved with the wrong side is corrected', () => {
            config.saved('a', { ...L, side: 'right' })

            config.announce(L)

            expect(config.settingsOf('a')).toEqual(L)
        })

        test('a disabled capability stays disabled and a stored name is dropped', () => {
            config.saved('l', legacy(L))
            config.saved('r', legacy(R), true)
            config.entry('r').displayName = 'Zwift Ride R1'
            config.controller.disabled = true

            config.find(L)
            config.find(R)

            expect(config.controller.disabled).toBe(true)
            expect(config.entry('r').displayName).toBeUndefined()
        })

        test('are left untouched while only one of them is found', () => {
            config.saved('l', legacy(L))
            config.saved('r', legacy(R), true)

            config.find(R)

            expect(config.devices).toHaveLength(2)
            expect(config.settingsOf('r')).toMatchObject({ side: 'right' })
        })

        test('only the left and right half which are found together are merged', () => {
            config.saved('l', legacy(L))
            config.saved('r', legacy(R), true)
            config.saved('l2', legacy(L2))

            config.find(L)
            config.find(R)

            expect(config.devices.map( d=>d.udid)).toEqual(['r','l2'])
        })

        test('nothing is merged if two halves of the same side are found', () => {
            config.saved('l', legacy(L))
            config.saved('l2', legacy(L2))
            config.saved('r', legacy(R), true)

            config.find(L)
            config.find(L2)
            config.find(R)

            expect(config.devices).toHaveLength(3)
        })

        test('a half which was removed earlier is added again', () => {
            config.saved('r', legacy(R), true)

            config.find(R)
            config.find(L)
            jest.advanceTimersByTime(CONFIRMED)

            expect(config.devices).toHaveLength(1)
            expect(config.settingsOf('r')).toEqual(savedPair)
        })
    })

    describe('other devices', () => {

        test('devices without a side are not touched', () => {
            const click = { ...ride, name: 'Zwift Click', address: 'C1' } as TwinDeviceSettings
            config.saved('a', click)

            expect(config.find(click)).toBe('a')
            expect(config.find({ ...click, address: 'C2' })).not.toBe('a')
            expect(config.devices).toHaveLength(2)
        })

        test('halves of different models are not merged', () => {
            config.find(L)
            config.find({ ...R, name: 'Zwift Click' })

            expect(config.devices).toHaveLength(2)
        })
    })
})
