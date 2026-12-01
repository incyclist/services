/**
 * Controllers with two halves, with the real devices library on a fake BLE binding: settings which have been saved by
 * earlier versions are migrated without any user action, and every key is reported exactly once while that happens.
 *
 * Needs a version of incyclist-devices which supports controllers with two halves
 */
import { BUTTON_MESSAGES, FakeBleBinding, FakeZwiftRide, Side } from '../../../__tests__/devices/zwiftRide'

type Selected = Side|'none'

const ADDRESSES:Record<Side,string> = { left: 'AA:00:00:00:00:01', right: 'AA:00:00:00:00:02' }
const SIDES:Side[] = ['left','right']
const keysOf = (...sides:Side[]) => sides.flatMap( side => Object.keys(BUTTON_MESSAGES[side]))
const ALL_KEYS = keysOf('left','right')

// what earlier versions saved: neither side nor halves
const oldEntry = (side:Side) => ({
    udid: side,
    settings: { interface: 'ble', protocol: 'zwift-play', name: 'Zwift Ride', id: ADDRESSES[side], address: ADDRESSES[side] }
})

const migrated = (udid:string) => [{
    udid,
    settings: {
        interface: 'ble', protocol: 'zwift-play', name: 'Zwift Ride', id: ADDRESSES.left, address: ADDRESSES.left,
        halves: {
            left: { address: ADDRESSES.left, id: ADDRESSES.left },
            right: { address: ADDRESSES.right, id: ADDRESSES.right },
        }
    }
}]

describe('migration of a Zwift Ride saved by an earlier version', () => {

    let ride:FakeZwiftRide
    let store:Record<string,any>
    let keys:string[]
    let services:any
    let adapter:any

    const wait = (ms:number) => jest.advanceTimersByTimeAsync(ms)

    const saveSettings = (selected:Selected, sides:Side[]=SIDES) => {
        store = {
            devices: sides.map(oldEntry),
            capabilities: [{
                capability: 'app_control', devices: [...sides],
                selected: selected==='none' ? undefined : selected
            }],
            interfaces: [{ name: 'ble', enabled: true }],
        }
    }

    // a fresh app: own instances of the libraries, which share nothing with the previous test
    const launchApp = async () => {
        jest.resetModules()
        const { Inject } = require('../../base/decorators')
        const { useDeviceConfiguration } = require('./service')
        const { useDeviceAccess } = require('../access/service')

        Inject('UserSettings', {
            init: jest.fn().mockResolvedValue(true),
            get: (key:string, defValue:unknown) => store[key]===undefined ? defValue : structuredClone(store[key]),
            getValue: (_key:string, defValue:unknown) => defValue,
            set: (key:string, value:unknown) => { store[key] = structuredClone(value) },
        })

        const configuration = useDeviceConfiguration()
        const access = useDeviceAccess()
        await configuration.init()
        access.initInterface('ble', new FakeBleBinding(ride), { enabled: true })
        services = { Inject, configuration, access }
    }

    // starts a ride right away, without a device search or the pairing page
    const startRide = async () => {
        adapter = services.configuration.getSelected('app_control')
        adapter.on('key-pressed', (_settings:unknown, event:{key:string}) => { keys.push(event.key) })
        const started = adapter.start()
        await wait(500)
        await expect(started).resolves.toBe(true)
    }

    const press = async (...sides:Side[]) => {
        keys = []
        for (const side of sides) {
            for (const key of Object.keys(BUTTON_MESSAGES[side])) {
                ride[side].powered && ride.press(side, key)
                await wait(200)
            }
        }
        // copies which arrive late must not be counted
        await wait(1000)
        return keys
    }

    beforeEach( ()=>{
        jest.useFakeTimers()
        ride = new FakeZwiftRide(ADDRESSES)
        keys = []
    })

    afterEach( async ()=>{
        ride.halves.forEach( half => half.switchOff())
        services?.configuration.reset()
        services?.Inject('UserSettings', null)
        jest.clearAllTimers()
        jest.useRealTimers()
    })

    describe.each([
        ['', false],
        [', halves announce manufacturer data', true],
    ])('two saved halves%s', (_name, withManufacturerData) => {

        beforeEach( ()=> { ride.withManufacturerData = withManufacturerData })

        describe.each(SIDES)('%s one selected', (selected) => {

            test.each([
                ['switched on again', true],
                ['right half silenced by the previous session', false],
            ])('every key is reported once, early and late (%s)', async (_state, passingOn) => {
                ride.passingOn = passingOn
                saveSettings(selected)
                await launchApp()
                await startRide()

                expect(await press('left','right')).toEqual(ALL_KEYS)
                await wait(20000)
                expect(await press('left','right')).toEqual(ALL_KEYS)

                expect(store.devices).toEqual(migrated(selected))
                expect(store.capabilities[0]).toEqual({ capability: 'app_control', devices: [selected], selected })
            })

            test('keys keep arriving after a health check restart', async () => {
                saveSettings(selected)
                await launchApp()
                await startRide()
                await wait(20000)

                const restarted = adapter.restart()
                await wait(10000)
                await restarted

                expect(await press('left','right')).toEqual(ALL_KEYS)
            })

            test.each(SIDES)('keys keep arriving after the link to the %s half dropped', async (dropped) => {
                saveSettings(selected)
                await launchApp()
                await startRide()
                await wait(20000)

                ride[dropped].drop()
                await wait(10000)

                expect(await press('left','right')).toEqual(ALL_KEYS)
            })

            test.each(SIDES)('a %s half which is switched on late is added', async (late) => {
                ride[late].powered = false
                saveSettings(selected)
                await launchApp()
                adapter = services.configuration.getSelected('app_control')
                adapter.on('key-pressed', (_settings:unknown, event:{key:string}) => { keys.push(event.key) })
                const started = adapter.start()
                await wait(10000)
                await expect(started).resolves.toBe(true)

                const present:Side = late==='left' ? 'right' : 'left'
                expect(await press(present)).toEqual(keysOf(present))

                ride[late].powered = true
                await wait(60000)

                expect(await press('left','right')).toEqual(ALL_KEYS)
                expect(store.devices).toEqual(migrated(selected))
            })
        })

        test('with none selected the settings are migrated without starting a controller', async () => {
            saveSettings('none')
            await launchApp()

            await wait(20000)

            expect(store.devices).toEqual(migrated('left'))
            expect(store.capabilities[0].selected).toBeUndefined()
        })
    })

    describe('already migrated', () => {

        test.each(SIDES)('a %s half which is switched on during the ride is added', async (late) => {
            ride[late].powered = false
            store = {
                devices: migrated('twin'),
                capabilities: [{ capability: 'app_control', devices: ['twin'], selected: 'twin' }],
                interfaces: [{ name: 'ble', enabled: true }],
            }
            await launchApp()
            adapter = services.configuration.getSelected('app_control')
            adapter.on('key-pressed', (_settings:unknown, event:{key:string}) => { keys.push(event.key) })
            const started = adapter.start()
            await wait(20000)
            await expect(started).resolves.toBe(true)

            ride[late].powered = true
            await wait(60000)

            expect(await press('left','right')).toEqual(ALL_KEYS)
            expect(store.devices).toEqual(migrated('twin'))
        })
    })

    describe.each(SIDES)('only the %s half saved', (saved) => {

        test('the other half is added and every key is reported once', async () => {
            saveSettings(saved, [saved])
            await launchApp()
            await startRide()

            await wait(60000)

            expect(await press('left','right')).toEqual(ALL_KEYS)
            expect(store.devices).toEqual(migrated(saved))
        })
    })
})
