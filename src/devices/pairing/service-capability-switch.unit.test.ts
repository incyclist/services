/* eslint-disable @typescript-eslint/no-explicit-any */
import { EventEmitter } from 'node:events'
import { AdapterFactory, IncyclistCapability, SerialPortProvider } from 'incyclist-devices'
import { Inject } from '../../base/decorators'
import { DeviceConfigurationService, ExtendedIncyclistCapability } from '../configuration'
import { PairingPageStateMachine } from '../page/mobile/statemachine'
import { DevicePairingService } from './service'

/**
 * Switching a capability off or on while the mobile Pairing page is done pairing: runs the service
 * together with the page's state machine, as neither shows the problem alone. The service resets
 * the capabilities to 'waiting', and only the state machine can start the attempt that follows.
 */

const wait = (ms: number) => new Promise(done => setTimeout(done, ms))

const CAPABILITIES: ExtendedIncyclistCapability[] = [
    IncyclistCapability.Control, IncyclistCapability.Power, IncyclistCapability.Cadence,
    IncyclistCapability.Speed, IncyclistCapability.HeartRate, IncyclistCapability.AppControl
]

class FakeRide extends EventEmitter {
    started = new Map<string, string[]>()

    startAdapters = jest.fn(async (adapters: Array<{ udid: string, capabilities: string[] }>) => {
        await wait(1000)
        adapters.forEach(ai => {
            this.started.set(ai.udid, [...ai.capabilities])
            this.emit('pair-success', ai.udid)
        })
        return true
    })
    stop = jest.fn(async () => { this.started.clear(); return true })
    stopDevices = jest.fn(async (udids: string[]) => { udids.forEach(udid => this.started.delete(udid)) })
    getStartedCapabilities = jest.fn((udid: string) => this.started.get(udid))
    cancelStart = jest.fn().mockResolvedValue(true)
    dropPendingStart = jest.fn()
    lazyInit = jest.fn().mockResolvedValue(true)
    waitForPreviousStartToFinish = jest.fn().mockResolvedValue(true)
    onData = jest.fn()
}

class FakeAccess extends EventEmitter {
    scan = jest.fn(async () => { await wait(60000); return [] })
    stopScan = jest.fn().mockResolvedValue(true)
    enrichWithAccessState = jest.fn((ifs: any[]) => (ifs ?? []).map(i => ({ ...i, state: 'connected', isScanning: false })))
    enableInterface = jest.fn().mockResolvedValue(true)
    disableInterface = jest.fn().mockResolvedValue(true)
}

describe('DevicePairingService - switching a capability while the mobile page is done pairing', () => {

    let configuration: DeviceConfigurationService
    let pairing: DevicePairingService
    let sm: PairingPageStateMachine
    let ride: FakeRide

    const states = () => ((pairing as any).state.capabilities as any[])
        .filter(c => c.selected && !c.disabled)
        .map(c => `${c.capability}:${c.connectState}`)

    const expectConnected = (capabilities: IncyclistCapability[]) => {
        expect(states().sort()).toEqual(capabilities.map(c => `${c}:connected`).sort())
        expect(sm.state).toBe('Done')
        expect((pairing as any).state.canStartRide).toBe(true)
    }

    const { Control, Power, Speed, Cadence } = IncyclistCapability

    beforeEach(async () => {
        jest.useFakeTimers()
        SerialPortProvider.getInstance().getBinding = jest.fn().mockReturnValue({})

        configuration = new DeviceConfigurationService()
        configuration.settings = {
            devices: [],
            capabilities: CAPABILITIES.map(capability => ({ capability, devices: [], selected: undefined, disabled: false })),
            interfaces: [{ name: 'ble', enabled: true }],
        }
        configuration.adapters = {}
        configuration.inject('UserSettings', { set: jest.fn(), get: jest.fn(), save: jest.fn() } as any)
        const trainer = configuration.add({ interface: 'ble', name: 'trainer-1', address: '1', protocol: 'fm' } as any)

        ride = new FakeRide()
        const adapter = configuration.adapters[trainer] as any
        jest.spyOn(adapter, 'isStarted').mockImplementation(() => ride.started.has(trainer))
        jest.spyOn(adapter, 'isStopped').mockImplementation(() => !ride.started.has(trainer))
        jest.spyOn(adapter, 'stop').mockImplementation(async () => { ride.started.delete(trainer); return true })

        pairing = new DevicePairingService({ configuration, access: new FakeAccess(), ride } as any)
        pairing.usage = 'page'
        Inject('DevicePairing', pairing)
        Inject('DeviceConfiguration', configuration)

        sm = new PairingPageStateMachine()
        sm.start(jest.fn())
        await pairing.start(jest.fn())
        await jest.advanceTimersByTimeAsync(10000)
        expectConnected([Control, Power, Speed, Cadence])
    })

    afterEach(async () => {
        sm.stop()
        await pairing.stop([], true)
        pairing.removeAllListeners()
        pairing.reset()
        configuration.removeAllListeners()
        configuration.reset()
        Inject('DevicePairing', null)
        Inject('DeviceConfiguration', null)
        jest.clearAllTimers()
        jest.useRealTimers()
        AdapterFactory.reset()
        jest.clearAllMocks()
    })

    afterAll(() => {
        (SerialPortProvider as any)._instance = undefined
    })

    test('switching cadence off keeps the trainer connected for the others', async () => {
        await pairing.unselectDevices(Cadence)
        await jest.advanceTimersByTimeAsync(10000)

        expectConnected([Control, Power, Speed])
    })

    test('switching cadence back on connects it again', async () => {
        await pairing.unselectDevices(Cadence)
        await jest.advanceTimersByTimeAsync(10000)
        pairing.useCapability(Cadence)
        await jest.advanceTimersByTimeAsync(10000)

        expectConnected([Control, Power, Speed, Cadence])
    })

    test('switching off and on again in quick succession', async () => {
        await pairing.unselectDevices(Cadence)
        await jest.advanceTimersByTimeAsync(300)
        pairing.useCapability(Cadence)
        await jest.advanceTimersByTimeAsync(300)
        await pairing.unselectDevices(Cadence)
        await jest.advanceTimersByTimeAsync(300)
        pairing.useCapability(Cadence)
        await jest.advanceTimersByTimeAsync(10000)

        expectConnected([Control, Power, Speed, Cadence])
    })

    test('switching the interface off releases the trainer, switching it on connects it again', async () => {
        await pairing.changeInterfaceSettings('ble', { name: 'ble', enabled: false })
        await jest.advanceTimersByTimeAsync(10000)

        expect(states()).toEqual([])
        expect(ride.started.size).toBe(0)
        expect((pairing as any).state.canStartRide).toBe(false)

        await pairing.changeInterfaceSettings('ble', { name: 'ble', enabled: true })
        await jest.advanceTimersByTimeAsync(90000)

        expectConnected([Control, Power, Speed, Cadence])
    })

    test('a page that was left right after the switch starts nothing', async () => {
        const attempts = ride.startAdapters.mock.calls.length
        pairing.useCapability(Cadence)
        sm.stop()
        await jest.advanceTimersByTimeAsync(10000)

        expect(ride.startAdapters).toHaveBeenCalledTimes(attempts)
        expect(sm.state).toBe('Closed')
    })
})
