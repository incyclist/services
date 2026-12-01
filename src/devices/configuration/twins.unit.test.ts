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
    logs:string[] = []
    protected nextId = 0

    twins = new TwinControllers({
        getDevices: () => this.devices,
        getCapabilities: () => this.capabilities,
        getAdapter: udid => this.adapters[udid],
        createAdapter: settings => this.createAdapter(settings) as any,
        forgetAdapter: adapter => { this.forgotten.push(adapter) },
        removeDevice: udid => {
            delete this.adapters[udid]
            this.devices = this.devices.filter( d=> d.udid!==udid)
        },
        log: event => { this.logs.push(event.message) }
    })

    createAdapter(settings:TwinDeviceSettings) {
        const adapter = {
            settings: { ...settings },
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

    // a device has been found, in the order the configuration service processes it
    find(settings:TwinDeviceSettings):string {
        let udid = Object.keys(this.adapters).find( key=> this.adapters[key].isEqual(settings))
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

const pair = { left: { address: 'L1', id: 'L1' }, right: { address: 'R1', id: 'R1' } }
const savedPair = { ...ride, address: 'L1', id: 'L1', halves: pair } as TwinDeviceSettings

describe('TwinControllers', () => {
    let config:Configuration

    beforeEach( ()=>{ config = new Configuration() })

    describe('first launch', () => {

        test.each([[R,L],[L,R]])('both halves result in one entry, identified by the left half', (first, second) => {
            const udid = config.find(first)
            expect(config.find(second)).toBe(udid)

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

    describe('incomplete pair', () => {

        beforeEach( ()=>{ config.saved('twin', R, true) })

        test('a new half is used right away, but not saved while the known one is missing', () => {
            expect(config.find(L)).toBe('twin')

            expect(config.adapters.twin.settings).toEqual(savedPair)
            expect(config.settingsOf('twin')).toEqual(R)
            expect(config.devices).toHaveLength(1)
        })

        test('the pair is saved once both halves were found', () => {
            config.find(L)
            config.find(R)

            expect(config.settingsOf('twin')).toEqual(savedPair)
            expect(config.controller.selected).toBe('twin')
        })

        test('the adapter the devices library created for the new half is forgotten', () => {
            config.find(L)
            expect(config.forgotten).toHaveLength(1)
        })

        test('with two controllers lacking that half nothing is assigned', () => {
            config.saved('other', { ...R, address: 'R2', id: 'R2' })

            const udid = config.find(L)

            expect(udid).not.toBe('twin')
            expect(config.devices).toHaveLength(3)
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
            expect(config.forgotten).toHaveLength(1)
            expect(config.logs).toContain('twin controller: entries merged')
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
