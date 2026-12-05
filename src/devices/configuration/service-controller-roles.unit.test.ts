/* eslint-disable @typescript-eslint/no-explicit-any */
import { AdapterFactory, IncyclistCapability, SerialPortProvider } from 'incyclist-devices'
import { Inject } from '../../base/decorators'
import { ExtendedIncyclistCapability } from './model'
import { DeviceConfigurationService } from './service'

const NAME = 'BikeControl'
const ADDRESS = '192.168.2.10'
const asTrainer = { interface: 'wifi', name: NAME, address: ADDRESS, protocol: 'fm' }
const asController = { interface: 'wifi', name: NAME, address: ADDRESS, protocol: 'openbikecontrol' }
const speedSensor = { interface: 'ble', name: 'speed', address: 'speed-1', protocol: 'csc' }
const hrm = { interface: 'ble', name: 'hrm', address: 'hrm-1', protocol: 'hr' }

const SENSOR_ROLES = [IncyclistCapability.Control, IncyclistCapability.Power, IncyclistCapability.Speed, IncyclistCapability.Cadence]

describe('DeviceConfigurationService - controller-only devices', () => {

    let service: DeviceConfigurationService
    let stored: Record<string, any>

    const record = (capability: ExtendedIncyclistCapability) =>
        service.settings.capabilities.find(c => c.capability === capability)

    const emptyRecords = () => [...SENSOR_ROLES, IncyclistCapability.HeartRate, IncyclistCapability.AppControl]
        .map(capability => ({ capability, devices: [] as string[], selected: undefined as string | undefined, disabled: false }))

    // a configuration in which a controller is still listed and selected for the roles of a trainer
    const staleConfiguration = (others: { udid: string, settings: any }[] = []) => {
        const capabilities = emptyRecords()
        capabilities.forEach(c => {
            if (c.capability === IncyclistCapability.HeartRate)
                return
            c.devices = ['obc']
            c.selected = 'obc'
        })
        return { devices: [{ udid: 'obc', settings: asController }, ...others], capabilities }
    }

    beforeEach(() => {
        service = new DeviceConfigurationService()
        service.settings = { devices: [], capabilities: emptyRecords() }
        service.adapters = {}
        ;(service as any).updateUserSettings = jest.fn()
        ;(service as any).emitCapabiltyChanged = jest.fn()
        SerialPortProvider.getInstance().getBinding = jest.fn().mockReturnValue({})
    })

    afterEach(() => {
        AdapterFactory.reset()
        service.reset()
        Inject('UserSettings', null)
        Inject('DirectConnectInterface', null)
        Inject('AppState', null)
        Inject('DeviceAccess', null)
        jest.clearAllMocks()
    })

    afterAll(() => {
        (SerialPortProvider as any)._instance = undefined
    })

    describe('init', () => {

        const load = async (config: any) => {
            stored = { ...config, interfaces: [{ name: 'wifi', enabled: true }] }
            Inject('UserSettings', {
                init: jest.fn(),
                get: jest.fn((key: string, def: any) => stored[key] ?? (key === 'gearSelection' || key === 'connections' || key === 'preferences.gear' ? 'removed' : def)),
                getValue: jest.fn((_key: string, def: any) => def),
                set: jest.fn((key: string, value: any) => { stored[key] = value }),
                save: jest.fn()
            })
            Inject('DirectConnectInterface', { addKnownDevice: jest.fn(), hasNameCollision: jest.fn().mockReturnValue(false) })
            Inject('AppState', { getAppFeatures: jest.fn().mockReturnValue({ interfaces: '*' }) })
            Inject('DeviceAccess', { on: jest.fn(), off: jest.fn(), getAnnouncedDevices: jest.fn().mockReturnValue([]) })
            ;(service as any).updateUserSettings = DeviceConfigurationService.prototype['updateUserSettings']
            service.settings = undefined as any
            await service.init()
        }

        test('removes a controller-only device from control, power, speed and cadence', async () => {
            await load(staleConfiguration())

            SENSOR_ROLES.forEach(capability => {
                expect(record(capability)?.devices).toEqual([])
                expect(record(capability)?.selected).toBeUndefined()
            })
            expect(record(IncyclistCapability.AppControl)?.selected).toBe('obc')
            expect(stored.devices.map((d: any) => d.udid)).toEqual(['obc'])
        })

        test('hands a slot over to a device which can provide the capability', async () => {
            const config = staleConfiguration([{ udid: 'spd', settings: speedSensor }])
            config.capabilities.find(c => c.capability === IncyclistCapability.Speed)!.devices.push('spd')

            await load(config)

            expect(record(IncyclistCapability.Speed)?.selected).toBe('spd')
            expect(record(IncyclistCapability.Speed)?.devices).toEqual(['spd'])
        })
    })

    describe('add', () => {

        test('a device which turns into a controller gets a new adapter and loses its old roles', () => {
            const udid = service.add(asTrainer)
            const trainer = service.getAdapter(udid)

            const result = service.add(asController)

            expect(result).toBe(udid)
            expect(service.getAdapter(udid)).not.toBe(trainer)
            expect(service.getAdapter(udid).getCapabilities()).toEqual([IncyclistCapability.AppControl])
            SENSOR_ROLES.forEach(capability => {
                expect(record(capability)?.devices).toEqual([])
                expect(record(capability)?.selected).toBeUndefined()
            })
            expect(record(IncyclistCapability.AppControl)?.selected).toBe(udid)
        })

        test('a trainer announced with another trainer protocol keeps its adapter and roles', () => {
            const udid = service.add(asTrainer)
            const trainer = service.getAdapter(udid)

            service.add({ ...asTrainer, protocol: 'wahoo' })

            expect(service.getAdapter(udid)).toBe(trainer)
            expect(record(IncyclistCapability.Power)?.selected).toBe(udid)
        })
    })

    describe('delete', () => {

        const listedForSpeed = (neighbour: { udid: string, settings: any }) => {
            service.settings.devices = [{ udid: 'spd', settings: speedSensor as any }, neighbour]
            const speed = record(IncyclistCapability.Speed)!
            speed.devices = ['spd', neighbour.udid]
            speed.selected = 'spd'
        }

        test.each([
            ['a controller', asController],
            ['a heartrate monitor', hrm],
            ['a device no adapter can be created for', { interface: 'ble', name: 'unknown', protocol: 'nope' }]
        ])('leaves the slot empty if the neighbour is %s', (_name, settings) => {
            listedForSpeed({ udid: 'other', settings })

            service.delete('spd', IncyclistCapability.Speed)

            expect(record(IncyclistCapability.Speed)?.selected).toBeUndefined()
        })

        test('selects a neighbour which can provide the capability', () => {
            listedForSpeed({ udid: 'other', settings: { ...speedSensor, address: 'speed-2' } })

            service.delete('spd', IncyclistCapability.Speed)

            expect(record(IncyclistCapability.Speed)?.selected).toBe('other')
        })
    })
})
