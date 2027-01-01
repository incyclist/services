import { AntCadAdapter, AntDeviceSettings, AntFEAdapter, AntPwrAdapter, DeviceData, DeviceSettings, IncyclistCapability } from 'incyclist-devices'
import {DeviceRideService} from './service'
import { AdapterRideInfo, RideServiceDeviceProperties } from './types'
import { DeviceConfigurationService } from '../configuration'
import { Inject } from '../../base/decorators'
import { createFromJson } from '../../routes'
import sydney from '../../../__tests__/data/routes/sydney.json'
import tryvann from '../../../__tests__/data/rlv/Tryvann.json'
import { RouteApiDetail } from '../../routes/base/api/types'
import { getRouteList } from '../../routes'
import { useUserSettings } from '../../settings'
import { useGoogleMaps } from '../../apps'
import { useWorkoutList } from '../../workouts'

jest.mock('../../routes', () => ({
    ...jest.requireActual('../../routes'),
    getRouteList: jest.fn(),
}))

jest.mock('../../settings', () => ({
    ...jest.requireActual('../../settings'),
    useUserSettings: jest.fn(() => ({
        isInitialized: true,
        getValue: jest.fn(),
        isNewUser: jest.fn(),
    })),
}))

jest.mock('../../apps', () => ({
    ...jest.requireActual('../../apps'),
    useGoogleMaps: jest.fn(),
}))

jest.mock('../../workouts', () => ({
    ...jest.requireActual('../../workouts'),
    useWorkoutList: jest.fn(),
}))

describe('DeviceRideService',()=>{
    describe('onData',()=>{
        let service:DeviceRideService, s
        const data: Array<DeviceData> = []
        const setupMocks  = (s,adapters)=>{
            s.getRideAdapters = jest.fn().mockReturnValue( adapters)

            const configurationService= { 
                getSelectedDevices: jest.fn(()=>
                    [{capability:IncyclistCapability.Cadence,selected:'2'},
                    {capability:IncyclistCapability.Power,selected:'1'}]),
                getAdapters:jest.fn().mockReturnValue(adapters)
            }
            s.emit = jest.fn( (e,d)=>{ data.push(d)} )
            s.inject('DeviceConfiguration', configurationService)

        }
        beforeEach( ()=>{
            service = new DeviceRideService()            
        })

        afterEach( ()=>{
            service.reset()
        })

        test('bug: no progress at  ride with ANT+PWR+ anf ANT+CAD',()=>{
            const d1 = {deviceID:'1',interface:'ant', profile:'PWR'} as DeviceSettings
            const d2 = {deviceID:'2',interface:'ant', profile:'CAD'} as DeviceSettings

            const pwr = new AntPwrAdapter(d1 as AntDeviceSettings)
            const cad = new AntCadAdapter(d2 as AntDeviceSettings)
            const adapters:AdapterRideInfo[] = []
            adapters.push( { adapter:pwr,udid:'1', capabilities:[IncyclistCapability.Power, IncyclistCapability.Cadence, IncyclistCapability.Speed], isStarted:true })
            adapters.push( { adapter:cad,udid:'2', capabilities:[IncyclistCapability.Cadence], isStarted:true })

            setupMocks(service,adapters)            


            service.onData(d1,{power:0, speed:0, cadence:0})
            service.onData(d2,{})           
            service.onData(d1,{power:42,cadence:0,speed:4.103888543378169,timestamp:1709311695883,deviceTime:1.315})
            service.onData(d1,{power:99,cadence:0,speed:7.164162906660091,timestamp:1709311697070,deviceTime:1.187})           
            service.onData(d2,{cadence:45.043988269794724,timestamp:1709311697289})
            service.onData(d1,{power:138,cadence:0,speed:10.182426208863417,timestamp:1709311698387,deviceTime:1.317})
            
            // check last emitted data
            const currentData = data[data.length-1]
            expect(currentData.speed??0).not.toBe(0)
            expect(currentData.cadence??0).not.toBe(0)
            expect(currentData.power??0).not.toBe(0)


        })

        test('power and cadence are cleared once no device is selected for them any more',()=>{
            const d1 = {deviceID:'1',interface:'ant', profile:'PWR'} as DeviceSettings
            const pwr = new AntPwrAdapter(d1 as AntDeviceSettings)
            const all = [IncyclistCapability.Power, IncyclistCapability.Cadence, IncyclistCapability.Speed]
            setupMocks(service,[{ adapter:pwr,udid:'1', capabilities:all, isStarted:true }])

            const select = (capabilities:IncyclistCapability[]) => service.inject('DeviceConfiguration', {
                getSelectedDevices: jest.fn(()=>capabilities.map( capability=>({capability,selected:'1'}))),
                getAdapters: jest.fn().mockReturnValue([])
            })

            select(all)
            service.onData(d1,{power:122,cadence:70,speed:9})
            expect(service.getData()).toMatchObject({power:122,cadence:70,speed:9})

            select([IncyclistCapability.Speed])
            service.onData(d1,{power:0,cadence:0,speed:0})
            expect(service.getData().power).toBeUndefined()
            expect(service.getData().cadence).toBeUndefined()
            expect(service.getData().speed).toBe(0)
        })

        test('speed only mode: calculated power is kept when another device sends data',()=>{
            const adapter = (settings:DeviceSettings) => ({
                isEqual: (s:DeviceSettings)=> s===settings,
                getName: ()=>'test',
                getCapabilities: ()=>[],
                getID: ()=>settings.name,
                getInterface: ()=>settings.interface
            }) as unknown as AdapterRideInfo['adapter']
            const spd = {interface:'ble',name:'SPD'} as unknown as DeviceSettings
            const hr = {interface:'ble',name:'HR'} as unknown as DeviceSettings

            setupMocks(service,[
                {adapter:adapter(spd), udid:'spd', capabilities:[], isStarted:true},
                {adapter:adapter(hr), udid:'hr', capabilities:[], isStarted:true}
            ])
            service.inject('DeviceConfiguration', {
                getSelectedDevices: jest.fn(()=>[
                    {capability:IncyclistCapability.Speed,selected:'spd'},
                    {capability:IncyclistCapability.HeartRate,selected:'hr'}
                ]),
                getAdapters: jest.fn().mockReturnValue([])
            })
            jest.spyOn(service,'getCyclingMode').mockReturnValue({getName:()=>'SpeedSensor'} as unknown as ReturnType<DeviceRideService['getCyclingMode']>)

            service.onData(spd,{speed:20,power:110})
            service.onData(hr,{heartrate:90})
            expect(service.getData()).toMatchObject({speed:20,power:110,heartrate:90})
        })

        describe('simulator enforced',()=>{
            const simSettings = {interface:'simulator',name:'Simulator'} as unknown as DeviceSettings
            const cscSettings = {interface:'ble',name:'CAD70'} as unknown as DeviceSettings
            const hrSettings = {interface:'ble',name:'HR50'} as unknown as DeviceSettings

            const fakeAdapter = (settings:DeviceSettings, name:string, capabilities:IncyclistCapability[]) => ({
                isEqual: (s:DeviceSettings)=> s===settings,
                getName: ()=>name,
                getCapabilities: ()=>capabilities,
                getID: ()=>name,
                getInterface: ()=>settings.interface
            }) as unknown as AdapterRideInfo['adapter']

            let emitted: Array<DeviceData>

            beforeEach( ()=>{
                emitted = []
                const adapters:AdapterRideInfo[] = [
                    {adapter:fakeAdapter(simSettings,'Simulator',[IncyclistCapability.Control,IncyclistCapability.Power,IncyclistCapability.Speed,IncyclistCapability.Cadence,IncyclistCapability.HeartRate]), udid:'Simulator:1', capabilities:[], isStarted:true},
                    {adapter:fakeAdapter(cscSettings,'CAD70',[IncyclistCapability.Speed,IncyclistCapability.Cadence]), udid:'csc', capabilities:[], isStarted:true},
                    {adapter:fakeAdapter(hrSettings,'HR50',[IncyclistCapability.HeartRate]), udid:'hr', capabilities:[], isStarted:true}
                ]
                const s = service as unknown as Record<string,unknown>
                s.getRideAdapters = jest.fn().mockReturnValue(adapters)
                s.emit = jest.fn( (_e:string,d:DeviceData)=>{ emitted.push({...d})})
                service.inject('DeviceConfiguration', {
                    getSelectedDevices: jest.fn(()=>[
                        {capability:IncyclistCapability.Cadence,selected:'csc'},
                        {capability:IncyclistCapability.HeartRate,selected:'hr'}
                    ]),
                    getAdapters: jest.fn().mockReturnValue(adapters)
                })
                service.enforceSimulator(true)
                s.getRideAdapters = jest.fn().mockReturnValue(adapters)
            })

            test('a cadence sensor does not overwrite speed and power of the simulator',()=>{
                service.onData(simSettings,{speed:20,power:150,cadence:90,timestamp:1})
                service.onData(cscSettings,{speed:0,power:0,cadence:60,timestamp:2})

                const last = emitted[emitted.length-1]
                expect(last.speed).toBe(20)
                expect(last.power).toBe(150)
            })

            test('a cadence sensor still provides the cadence',()=>{
                service.onData(simSettings,{speed:20,power:150,cadence:90,timestamp:1})
                service.onData(cscSettings,{speed:0,power:0,cadence:60,timestamp:2})

                expect(emitted[emitted.length-1].cadence).toBe(60)
            })

            test('a heart rate sensor still provides the heart rate',()=>{
                service.onData(simSettings,{speed:20,power:150,cadence:90,heartrate:140,timestamp:1})
                service.onData(hrSettings,{heartrate:78,timestamp:2})

                expect(emitted[emitted.length-1].heartrate).toBe(78)
            })
        })

    })

    describe('start',()=>{

        let service: DeviceRideService
        let adapter
        let mockConfig: Partial<DeviceConfigurationService> = {
            isInitialized: jest.fn().mockReturnValue(true),
            once:jest.fn(),
            on:jest.fn(),
            off:jest.fn(),
            removeAllListeners:jest.fn(),
            
            getModeSettings:jest.fn().mockReturnValue({}),
            getSelectedDevices: jest.fn(()=>
                    [{capability:IncyclistCapability.Cadence,selected:'2'},
                    {capability:IncyclistCapability.Power,selected:'1'}])

            
        }

        const setupMocks = (s,a,props?)=> {

            let _mode = undefined
            const {disableControl} = props ?? {}

            if (disableControl) {
                s.getRideAdapters = jest.fn().mockReturnValue( [{udid:'1', adapter:a, capabilities:a.getCapabilities().filter( c => c !== IncyclistCapability.Control)}])
                s.getConfiguredAdapters= jest.fn().mockReturnValue( [{udid:'1', adapter:a, capabilities:a.getCapabilities().filter( c => c !== IncyclistCapability.Control)}])
                
            }
            else  {
                s.getRideAdapters = jest.fn().mockReturnValue( [{udid:'1', adapter:a, capabilities:a.getCapabilities()}])
                s.getConfiguredAdapters= jest.fn().mockReturnValue( [{udid:'1', adapter:a, capabilities:a.getCapabilities()}])

            }
            // disable health checks - we don't need them for this test
            s.startHealthCheck = jest.fn()
            s.stopHealthCheck = jest.fn()

            a.isStarted = jest.fn().mockReturnValue(true)
            a.start = jest.fn().mockResolvedValue(true)

            a.getCyclingMode = jest.fn( ()=> { return _mode ?? a.getDefaultCyclingMode()})
            a.setCyclingMode = jest.fn( (mode, settings) => { _mode = mode })
        }
        beforeEach( ()=>{
            service = new DeviceRideService()
            service.inject('DeviceConfiguration', mockConfig)
            service.resumeLogging = jest.fn()
        })

        afterEach( ()=>{                
            service.stop()
            service.reset()        
        })

        test('only powermeter',async ()=>{
            adapter = new AntPwrAdapter({deviceID: '2606',profile: 'PWR',interface: 'ant'})
            setupMocks(service,adapter)

            const props:Partial<RideServiceDeviceProperties> = {forceErgMode:false, user:{weight:70}}
            const started = await service.start(props)
            expect(started).toBe(true)
        })

        test('only smarttrainer',async ()=>{
            adapter = new AntFEAdapter({deviceID: '2606',profile: 'FE',interface: 'ant'})
            setupMocks(service,adapter)

            const props:Partial<RideServiceDeviceProperties> = {forceErgMode:false, user:{weight:70}}
            const started = await service.start(props)
            expect(started).toBe(true)
            expect(adapter.setCyclingMode).toHaveBeenCalled()
            expect(adapter.getCyclingMode().getName()).toBe('Smart Trainer')
        })

        test('workout with enforced erg mode',async ()=>{
            adapter = new AntFEAdapter({deviceID: '2606',profile: 'FE',interface: 'ant'})
            setupMocks(service,adapter)

            const props:Partial<RideServiceDeviceProperties> = {forceErgMode:true, user:{weight:70}}
            const started = await service.start(props)
            expect(started).toBe(true)
            expect(adapter.setCyclingMode).toHaveBeenCalled()
            expect(adapter.getCyclingMode().getName()).toBe('ERG')

        })

        test('adapter is disabled for control capability',async ()=>{
            adapter = new AntFEAdapter({deviceID: '2606',profile: 'FE',interface: 'ant' },{capabilities:[IncyclistCapability.Power]})
            setupMocks(service,adapter,{disableControl:true})

            

            const props:Partial<RideServiceDeviceProperties> = {forceErgMode:true, user:{weight:70}}
            const started = await service.start(props)
            expect(started).toBe(true)
            //expect(adapter.setCyclingMode).not.toHaveBeenCalled()
            expect(adapter.getCyclingMode().getName()).toBe('PowerMeter')

        })

    })

    describe('resetCyclingMode',()=>{
        let service: DeviceRideService
        let adapter
        let mockConfig: Partial<DeviceConfigurationService> = {
            isInitialized: jest.fn().mockReturnValue(true),
            once:jest.fn(),
            on:jest.fn(),
            off:jest.fn(),
            removeAllListeners:jest.fn(),
            getModeSettings:jest.fn().mockReturnValue({}),
        }

        const setupMocks = (s,a, props:{mode?:string}={})=> {
            s.getRideAdapters = jest.fn().mockReturnValue( [{udid:'1', adapter:a, capabilities:a.getCapabilities()}])
            s.getConfiguredAdapters= jest.fn().mockReturnValue( [{udid:'1', adapter:a, capabilities:a.getCapabilities()}])
            a.isStarted = jest.fn().mockReturnValue(true)
            a.start = jest.fn().mockResolvedValue(true)
            s.getConfiguredModeInfo = jest.fn().mockReturnValue({ mode: props?.mode??a.getDefaultCyclingMode().getName(), settings: {} });
            s.isToggleEnabled = jest.fn().mockReturnValue(true)
        }
        beforeEach( ()=>{
            service = new DeviceRideService()
            service.inject('DeviceConfiguration', mockConfig)
        })

        afterEach( ()=>{                
            service.stop()
            service.reset()            
        })

        test('still in same mode as start',async ()=>{
            adapter = new AntFEAdapter({deviceID: '2606',profile: 'FE',interface: 'ant'})
            setupMocks(service,adapter)

            const originalMode = service.getCyclingMode()
            const res = await service.resetCyclingMode()

            expect(res.changed).toBe(false)
            expect (res.mode?.getName()).toEqual(originalMode.getName())
        })

        test('after toggling cycling mode once',async ()=>{
            adapter = new AntFEAdapter({deviceID: '2606',profile: 'FE',interface: 'ant'})
            setupMocks(service,adapter)

            const originalMode = service.getCyclingMode()

            service.toggleCyclingMode()
            const res = await service.resetCyclingMode()

            expect(res.changed).toBe(true)
            expect (res.mode?.getName()).toEqual(originalMode.getName())
        })



    })


    describe('prepareEppRoute',()=>{

        let service:DeviceRideService
        let settings

        const setupMocks = ( s, props?:{programId?:number, routeInfo?} )=> {
            const {programId,routeInfo} = props??{}
            settings = {
                get: jest.fn( (key,def)=> key === 'eppPreferences' ? {programId} : def ),
                update: jest.fn().mockResolvedValue(true)
            }
    
            Inject('UserSettings',settings)
            if (routeInfo) {
                s.getRouteInfo = jest.fn().mockReturnValue(routeInfo)
            }
        }

        beforeEach( ()=> {
            service = new DeviceRideService()            

        })

        afterEach( ()=> {
            service.reset()
            Inject('UserSettings',null)
            jest.resetAllMocks()

        })


        describe('with EPP',()=>{
            const route = createFromJson(tryvann as unknown as RouteApiDetail)
            

            test('no startPos',()=>{
                setupMocks(service)
                const res = service.prepareEppRoute({route, rideMode:'video'})
                expect(res).toMatchSnapshot()
            })
            test('with startPos',()=>{
                setupMocks(service)
                const res = service.prepareEppRoute({route, startPos:5611, rideMode:'video'})                
                expect(res).toMatchSnapshot()
            })
            test('with RealityFactor',()=>{
                setupMocks(service)
                const res = service.prepareEppRoute({route, startPos:5611, realityFactor:10})         
                expect(res).toMatchSnapshot()
            })

        })

        describe('no EPP',()=>{
            const route = createFromJson(sydney as unknown as RouteApiDetail)

            test('no startPos',()=>{
                setupMocks(service,{programId:10})
                route.description.isLoop = true
                const res = service.prepareEppRoute({route})                
                expect(res).toMatchSnapshot()
                expect(settings.update).toHaveBeenCalledWith({"eppPreferences": {"programId": 11}})

            })

            test('with startPos',()=>{
                setupMocks(service,{programId:10})
                route.description.isLoop = false
                const res = service.prepareEppRoute({route, startPos:3750})
                expect(res).toMatchSnapshot()
            })
            test('with realityFactor',()=>{
                setupMocks(service,{programId:10})
                route.description.isLoop = false
                const res = service.prepareEppRoute({route, startPos:3750, realityFactor:10})
                expect(res).toMatchSnapshot()
            })


            test('loop with startPos',()=>{
                setupMocks(service,{programId:32767})
                route.description.isLoop = true
                const res = service.prepareEppRoute({route, startPos:3750})
                expect(res).toMatchSnapshot()
                expect(settings.update).toHaveBeenCalledWith({"eppPreferences": {"programId": 1}})

            })

        })

    })

    describe('health check',()=>{
        type ServiceInternals = { rideAdapters?: AdapterRideInfo[] }

        const setLastData = (s:DeviceRideService, ai:AdapterRideInfo) => {
            (s as unknown as { setLastDataTS: (ai:AdapterRideInfo, ts:number)=>void }).setLastDataTS(ai, Date.now())
        }

        let service: DeviceRideService

        const createInfo = (udid:string):AdapterRideInfo => {
            const adapter = {
                getName: jest.fn().mockReturnValue('mock'),
                getUniqueName: jest.fn().mockReturnValue(`mock-${udid}`),
                getInterface: jest.fn().mockReturnValue('serial'),
                isPaused: jest.fn().mockReturnValue(false),
                on: jest.fn(),
                off: jest.fn(),
                stop: jest.fn().mockResolvedValue(true),
                restart: jest.fn().mockResolvedValue(true),
            }
            return { udid, adapter, capabilities: [] } as unknown as AdapterRideInfo
        }

        beforeEach( ()=>{
            jest.useFakeTimers()
            service = new DeviceRideService()
            service.resumeLogging = jest.fn()
        })

        afterEach( ()=>{
            service.reset()
            jest.clearAllTimers()
            jest.useRealTimers()
            jest.clearAllMocks()
        })

        describe('prepareReconnect',()=>{
            test('rideAdapters not set: does not throw and resets isRestarting',async ()=>{
                const ai = createInfo('1')
                service.startHealthCheck = jest.fn()
                service.stopHealthCheck = jest.fn()
                setLastData(service, ai)
                expect((service as unknown as ServiceInternals).rideAdapters).toBeUndefined()

                await expect(service.prepareReconnect(ai)).resolves.toBeUndefined()

                expect(ai.isRestarting).toBe(false)
            })

            test('rideAdapters not set: reconnects the unhealthy adapter',async ()=>{
                const ai = createInfo('1')
                service.startHealthCheck = jest.fn()
                service.stopHealthCheck = jest.fn()
                setLastData(service, ai)

                await service.prepareReconnect(ai)

                expect(ai.adapter.restart).toHaveBeenCalledTimes(1)
                expect(service.startHealthCheck).toHaveBeenCalledWith(ai)
            })

            test('a restart that never settles is abandoned after a timeout and retried',async ()=>{
                const ai = createInfo('1')
                service.startHealthCheck = jest.fn()
                setLastData(service, ai)
                // first restart hangs (stalled BLE stack), the second one succeeds
                ;(ai.adapter.restart as jest.Mock)
                    .mockImplementationOnce( ()=> new Promise<boolean>( ()=>{} ))
                    .mockResolvedValue(true)

                const promise = service.prepareReconnect(ai)
                await jest.advanceTimersByTimeAsync(45000)    // restart timeout
                await jest.advanceTimersByTimeAsync(60000)    // wait before the retry
                await promise

                expect(ai.adapter.restart).toHaveBeenCalledTimes(2)
                expect(service.startHealthCheck).toHaveBeenCalledWith(ai)
                expect(ai.isRestarting).toBe(false)
            })

            test('a restart that times out reports the device as red, so the user is told that data is lost',async ()=>{
                const ai = createInfo('1')
                ai.dataStatus = 'amber'
                service.startHealthCheck = jest.fn()
                ;(service as unknown as { getEnabledCapabilities: unknown }).getEnabledCapabilities = jest.fn().mockReturnValue({enabledCapabilities:[]})
                setLastData(service, ai)
                ;(ai.adapter.restart as jest.Mock)
                    .mockImplementationOnce( ()=> new Promise<boolean>( ()=>{} ))
                    .mockResolvedValue(true)
                const onHealth = jest.fn()
                service.on('health', onHealth)

                const promise = service.prepareReconnect(ai)
                await jest.advanceTimersByTimeAsync(45000)
                expect(onHealth).toHaveBeenCalledWith('1','red',[])
                await jest.advanceTimersByTimeAsync(60000)
                await promise
            })

            test('isRestarting is reset when the reconnect logic throws',async ()=>{
                const ai = createInfo('1')
                setLastData(service, ai)
                ;(ai.adapter.getInterface as jest.Mock).mockImplementationOnce(()=>{ throw new Error('boom') })

                await service.prepareReconnect(ai).catch(()=>{})

                expect(ai.isRestarting).toBe(false)
            })

            describe('several adapters on the same interface',()=>{
                type Reconnect = { reconnectInterface: (ifName:string, adapters:AdapterRideInfo[])=>Promise<void> }

                const createAntInfo = (udid:string):AdapterRideInfo => {
                    const ai = createInfo(udid)
                    ;(ai.adapter.getInterface as jest.Mock).mockReturnValue('ant')
                    return ai
                }

                // a device that failed earlier: its health check is stopped (isHealthy is deleted) and the restart loop is running
                const inRestartLoop = (ai:AdapterRideInfo) => {
                    ai.isRestarting = true
                    delete ai.isHealthy
                }

                let reconnectInterface: jest.Mock

                beforeEach( ()=>{
                    reconnectInterface = jest.fn().mockResolvedValue(undefined)
                    ;(service as unknown as Reconnect).reconnectInterface = reconnectInterface
                    service.startHealthCheck = jest.fn()
                })

                test('last adapter fails while the others are still in their restart loop: restarts the interface',async ()=>{
                    const [ai1,ai2,ai3] = [createAntInfo('1'),createAntInfo('2'),createAntInfo('3')]
                    inRestartLoop(ai1)
                    inRestartLoop(ai2)
                    ;(service as unknown as ServiceInternals).rideAdapters = [ai1,ai2,ai3]
                    setLastData(service, ai3)

                    await service.prepareReconnect(ai3)

                    expect(reconnectInterface).toHaveBeenCalledWith('ant',[ai1,ai2,ai3])
                    expect(ai3.adapter.restart).not.toHaveBeenCalled()
                })

                test('another adapter is still delivering data: restarts only the failed adapter',async ()=>{
                    const [ai1,ai2,ai3] = [createAntInfo('1'),createAntInfo('2'),createAntInfo('3')]
                    ai1.isHealthy = true
                    inRestartLoop(ai2)
                    ;(service as unknown as ServiceInternals).rideAdapters = [ai1,ai2,ai3]
                    setLastData(service, ai3)

                    await service.prepareReconnect(ai3)

                    expect(reconnectInterface).not.toHaveBeenCalled()
                    expect(ai3.adapter.restart).toHaveBeenCalledTimes(1)
                })

                test('only one adapter on the interface: restarts only that adapter',async ()=>{
                    const ai = createAntInfo('1')
                    ;(service as unknown as ServiceInternals).rideAdapters = [ai]
                    setLastData(service, ai)

                    await service.prepareReconnect(ai)

                    expect(reconnectInterface).not.toHaveBeenCalled()
                    expect(ai.adapter.restart).toHaveBeenCalledTimes(1)
                })
            })
        })

        describe('reconnectInterface',()=>{
            type Internals = {
                reconnectInterface: (ifName:string, adapters:AdapterRideInfo[])=>Promise<void>
                stopAllAdaptersOnInterface: unknown
                performInterfaceReconnect: unknown
                reconnectAdapters: unknown
            }

            let internals: Internals
            let stopAll: jest.Mock

            beforeEach( ()=>{
                internals = service as unknown as Internals
                stopAll = jest.fn().mockResolvedValue(undefined)
                internals.stopAllAdaptersOnInterface = stopAll
                internals.performInterfaceReconnect = jest.fn().mockResolvedValue(undefined)
                internals.reconnectAdapters = jest.fn().mockResolvedValue(undefined)
            })

            test('restarts the interface and its adapters',async ()=>{
                const ai = createInfo('1')

                await internals.reconnectInterface('ant',[ai])

                expect(stopAll).toHaveBeenCalledWith('ant')
                expect(internals.performInterfaceReconnect).toHaveBeenCalledWith('ant')
                expect(internals.reconnectAdapters).toHaveBeenCalledWith([ai],'ant')
            })

            test('a stop request during the restart still allows a later interface restart',async ()=>{
                const ai = createInfo('1')
                stopAll.mockImplementationOnce( async ()=>{ service.emit('stop-ride') })

                await internals.reconnectInterface('ant',[ai])
                expect(internals.performInterfaceReconnect).not.toHaveBeenCalled()

                await internals.reconnectInterface('ant',[ai])

                expect(internals.performInterfaceReconnect).toHaveBeenCalledTimes(1)
            })

            test('simulator: does nothing and does not block a later restart',async ()=>{
                const ai = createInfo('1')

                await internals.reconnectInterface('simulator',[ai])
                expect(stopAll).not.toHaveBeenCalled()

                await internals.reconnectInterface('ant',[ai])

                expect(stopAll).toHaveBeenCalledTimes(1)
            })
        })

        describe('no-data watchdog',()=>{
            const setReconnecting = (ai:AdapterRideInfo, reconnecting:boolean) => {
                ai.adapter.isReconnecting = jest.fn().mockImplementation(()=>reconnecting)
            }

            beforeEach( ()=>{
                (service as unknown as { getEnabledCapabilities: unknown }).getEnabledCapabilities = jest.fn().mockReturnValue({enabledCapabilities:[]})
            })

            test('does not call prepareReconnect while the adapter is reconnecting',()=>{
                const ai = createInfo('1')
                setReconnecting(ai, true)
                service.prepareReconnect = jest.fn().mockResolvedValue(undefined)
                service.startHealthCheck(ai)

                jest.advanceTimersByTime(60000)

                expect(service.prepareReconnect).not.toHaveBeenCalled()
                expect(ai.isHealthy).toBe(true)
            })

            test('calls prepareReconnect once the reconnect has ended and there is still no data',()=>{
                const ai = createInfo('1')
                let reconnecting = true
                ai.adapter.isReconnecting = jest.fn().mockImplementation(()=>reconnecting)
                service.prepareReconnect = jest.fn().mockResolvedValue(undefined)
                service.startHealthCheck(ai)

                jest.advanceTimersByTime(60000)
                reconnecting = false
                jest.advanceTimersByTime(2000)

                expect(service.prepareReconnect).toHaveBeenCalledTimes(1)
            })

            test('calls prepareReconnect when the adapter does not report a reconnect',()=>{
                const ai = createInfo('1')
                service.prepareReconnect = jest.fn().mockResolvedValue(undefined)
                service.startHealthCheck(ai)

                jest.advanceTimersByTime(60000)

                expect(service.prepareReconnect).toHaveBeenCalledTimes(1)
            })

            test('prepareReconnect does not restart an adapter that is reconnecting',async ()=>{
                const ai = createInfo('1')
                setReconnecting(ai, true)
                service.startHealthCheck = jest.fn()
                setLastData(service, ai)

                await service.prepareReconnect(ai)

                expect(ai.adapter.restart).not.toHaveBeenCalled()
                expect(ai.isRestarting).toBeFalsy()
            })
        })

        describe('stopHealthCheck',()=>{
            test('only clears the last-data timestamp of the stopped adapter',()=>{
                type Internals = { getLastDataTS: (ai:AdapterRideInfo)=>number|undefined }
                const ai1 = createInfo('1')
                const ai2 = createInfo('2')
                service.startHealthCheck(ai1)
                service.startHealthCheck(ai2)
                const internals = service as unknown as Internals
                expect(internals.getLastDataTS(ai2)).toBeDefined()

                service.stopHealthCheck(ai1)

                expect(internals.getLastDataTS(ai1)).toBeUndefined()
                expect(internals.getLastDataTS(ai2)).toBeDefined()
            })
        })

        describe('stop',()=>{
            test('stops the health check when rideAdapters was deleted before stop()',async ()=>{
                const ai = createInfo('1')
                service.startHealthCheck(ai)
                expect(jest.getTimerCount()).toBe(1)

                delete (service as unknown as ServiceInternals).rideAdapters
                await service.stop()

                expect(jest.getTimerCount()).toBe(0)
                expect(ai.ivToCheck).toBeUndefined()
            })

            test('stops the health check when rideAdapters was rebuilt with new objects',async ()=>{
                const ai = createInfo('1')
                service.startHealthCheck(ai)
                ;(service as unknown as ServiceInternals).rideAdapters = [createInfo('1')]

                await service.stop()

                expect(jest.getTimerCount()).toBe(0)
            })

            test('stop(udid) only stops the health check of that device',async ()=>{
                const ai1 = createInfo('1')
                const ai2 = createInfo('2')
                service.startHealthCheck(ai1)
                service.startHealthCheck(ai2)

                await service.stop('1')

                expect(ai1.ivToCheck).toBeUndefined()
                expect(ai2.ivToCheck).toBeDefined()
                expect(jest.getTimerCount()).toBe(1)
            })

            test('no unhealthy event is raised after stop()',async ()=>{
                const ai = createInfo('1')
                service.prepareReconnect = jest.fn().mockResolvedValue(undefined)
                service.startHealthCheck(ai)

                await service.stop()
                jest.advanceTimersByTime(120000)

                expect(service.prepareReconnect).not.toHaveBeenCalled()
            })
        })
    })

    // A paused or stopped adapter drops every further update, so the trainer has to be set back to a
    // flat road before: otherwise a trainer with a motor (e.g. Tacx Neo) keeps driving the flywheel
    // after a ride that ended on a descent.
    describe('trainer reset at the end of a ride',()=>{
        type ServiceInternals = { rideAdapters?: AdapterRideInfo[] }

        let service: DeviceRideService
        let trainer: Record<string, jest.Mock>

        const createTrainer = () => ({
            getName: jest.fn().mockReturnValue('Tacx Neo 2T'),
            getUniqueName: jest.fn().mockReturnValue('Tacx Neo 2T'),
            getInterface: jest.fn().mockReturnValue('ble'),
            isControllable: jest.fn().mockReturnValue(true),
            isStarted: jest.fn().mockReturnValue(true),
            isStopped: jest.fn().mockReturnValue(false),
            isPaused: jest.fn().mockReturnValue(false),
            sendUpdate: jest.fn().mockResolvedValue(undefined),
            pause: jest.fn(),
            stop: jest.fn().mockResolvedValue(true),
            on: jest.fn(),
            off: jest.fn(),
        })

        const sentSlopes = () => trainer.sendUpdate.mock.calls.map( c => c[0]?.slope )

        beforeEach( ()=>{
            service = new DeviceRideService()
            service.resumeLogging = jest.fn()
            service.getCyclingMode = jest.fn().mockReturnValue({ getBikeInitRequest: () => ({}) })
            trainer = createTrainer()
            ;(service as unknown as ServiceInternals).rideAdapters = [
                { udid: '1', adapter: trainer, capabilities: [IncyclistCapability.Control] } as unknown as AdapterRideInfo
            ]
        })

        afterEach( ()=>{
            service.reset()
            jest.useRealTimers()
            jest.clearAllMocks()
        })

        describe('stop',()=>{
            test('sets the trainer to a flat road before stopping it',async ()=>{
                await service.stop()

                expect(sentSlopes()).toEqual([0])
                expect(trainer.sendUpdate.mock.invocationCallOrder[0]).toBeLessThan(trainer.stop.mock.invocationCallOrder[0])
            })

            test('stopping a single device leaves the trainer as it is',async ()=>{
                await service.stop('1')

                expect(trainer.sendUpdate).not.toHaveBeenCalled()
                expect(trainer.stop).toHaveBeenCalled()
            })
        })

        describe('pause',()=>{
            test('sets the trainer to a flat road before pausing it',async ()=>{
                jest.useFakeTimers()

                service.pause()
                await jest.advanceTimersByTimeAsync(0)

                expect(sentSlopes()).toEqual([0])
                expect(trainer.pause).toHaveBeenCalledTimes(1)
                expect(trainer.sendUpdate.mock.invocationCallOrder[0]).toBeLessThan(trainer.pause.mock.invocationCallOrder[0])
            })

            test('still pauses the trainer if it does not confirm the reset',async ()=>{
                jest.useFakeTimers()
                trainer.sendUpdate.mockReturnValue(new Promise(() => { /* never confirmed */ }))

                service.pause()
                await jest.advanceTimersByTimeAsync(1999)
                expect(trainer.pause).not.toHaveBeenCalled()

                await jest.advanceTimersByTimeAsync(1)
                expect(trainer.pause).toHaveBeenCalledTimes(1)
            })

            test('a second pause while the first one waits for the trainer sends no second reset',async ()=>{
                jest.useFakeTimers()

                service.pause()
                service.pause()
                await jest.advanceTimersByTimeAsync(0)

                expect(sentSlopes()).toEqual([0])
                expect(trainer.pause).toHaveBeenCalledTimes(1)
            })
        })

        // pause() waits for the trainer, so anything that follows it within TRAINER_RESET_TIMEOUT_MS
        // must not be overtaken by the late pause of the devices
        describe('pause followed by',()=>{
            let confirmReset: () => void

            beforeEach( ()=>{
                jest.useFakeTimers()
                trainer.sendUpdate.mockReturnValue(new Promise<void>( resolve => { confirmReset = resolve }))
            })

            test('stop: one reset, and the trainer is paused before it is stopped',async ()=>{
                service.pause()
                const stopped = service.stop()
                await jest.advanceTimersByTimeAsync(100)
                expect(trainer.stop).not.toHaveBeenCalled()

                confirmReset()
                await stopped

                expect(sentSlopes()).toEqual([0])
                expect(trainer.pause).toHaveBeenCalledTimes(1)
                expect(trainer.pause.mock.invocationCallOrder[0]).toBeLessThan(trainer.stop.mock.invocationCallOrder[0])
            })

            test('stop, with a trainer that never confirms: stopped after the timeout, the ride\'s devices are not rebuilt',async ()=>{
                const getConfiguredAdapters = jest.fn().mockReturnValue([])
                ;(service as unknown as { getConfiguredAdapters: jest.Mock }).getConfiguredAdapters = getConfiguredAdapters

                service.pause()
                const stopped = service.stop()
                await jest.advanceTimersByTimeAsync(2000)
                await stopped

                expect(sentSlopes()).toEqual([0])
                expect(trainer.pause.mock.invocationCallOrder[0]).toBeLessThan(trainer.stop.mock.invocationCallOrder[0])
                expect(getConfiguredAdapters).not.toHaveBeenCalled()
                expect((service as unknown as ServiceInternals).rideAdapters).toBeUndefined()
            })

            test('resume: the devices are not paused afterwards',async ()=>{
                trainer.resume = jest.fn()
                ;(service as unknown as { startHealthCheck: jest.Mock }).startHealthCheck = jest.fn()

                service.pause()
                await jest.advanceTimersByTimeAsync(100)
                service.resume()
                confirmReset()
                await jest.advanceTimersByTimeAsync(2000)

                expect(trainer.resume).toHaveBeenCalled()
                expect(trainer.pause).not.toHaveBeenCalled()
            })

            test('the start of a new ride: its devices are not paused',async ()=>{
                const s = service as unknown as Record<string, jest.Mock>
                s.lazyInit = jest.fn().mockResolvedValue(undefined)
                s.waitForPreviousStartToFinish = jest.fn().mockResolvedValue(true)
                s.storeOriginalCyclingMode = jest.fn()
                s.startAdapters = jest.fn().mockResolvedValue(true)
                s.getConfiguredAdapters = jest.fn().mockReturnValue([
                    { udid: '1', adapter: trainer, capabilities: [IncyclistCapability.Control] }
                ])

                service.pause()
                await jest.advanceTimersByTimeAsync(100)
                await service.start({} as RideServiceDeviceProperties)
                confirmReset()
                await jest.advanceTimersByTimeAsync(2000)

                expect(s.startAdapters).toHaveBeenCalled()
                expect(trainer.pause).not.toHaveBeenCalled()
            })
        })
    })

})