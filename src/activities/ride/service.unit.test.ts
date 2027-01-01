import { ActivityRideService } from "./service"
import sydney from '../../../__tests__/data/routes/sydney.json'
import video from '../../../__tests__/data/routes/demo.json'
import sydney1 from '../../../__tests__/data/routes/sydney1.json'
import { createFromJson} from "../../routes/base/utils/route"
import * as routeUtils from "../../routes/base/utils/route"
import { RouteApiDetail } from "../../routes/base/api/types"
import { EventEmitter } from "stream"
import { waitNextTick } from "../../utils"


import troll from '../../../__tests__/data/activities/troll-90.json'
import prev2 from '../../../__tests__/data/activities/prevRide1.json'
import { ActivityDetails, ActivityInfo, buildSummary, DB_VERSION } from '../base'
import { PastActivityLogEntry } from "../list"
import { Observer } from "../../base/types/observer"
import { DeviceRideService } from "../../devices"
import { Inject } from "../../base/decorators"
import { Workout } from "../../workouts"
import * as api from "../../api"


describe('ActivityRideService',()=>{

    const mockUserSettingsGet = (key:string,defValue:any) => {
        const json:any = {
            uuid: 'test',
            user: {
                weight: 75,
                ftp:200
            }
        }
        return json[key]??defValue
    }

    const protectedMember = (service:any,member:any) => service[member]

    const resetSingleton = (service:any) =>{
        service.reset()
    }

    const mockServices = (svc:any,props?:any) => {
        svc.getUserSettings = jest.fn( ()=> ({
            get:jest.fn( mockUserSettingsGet)
        }))
        svc.getRouteList = jest.fn( ()=> ({
            getSelected: jest.fn().mockReturnValue(props?.route),
            // `route:null` models the route list after unselect() - which is what a workout-only
            // ride leaves behind. getRideRoute() then really does hand out null, not undefined,
            // because buildRideRoute() passes a falsy route straight back through.
            getRideRoute: jest.fn().mockImplementation( ()=> props?.route===null ? null : props?.route?.clone()),
            getStartSettings: jest.fn().mockReturnValue(props?.startSettings),
            getAppliedSmoothingLevel: jest.fn().mockReturnValue(props?.appliedSmoothingLevel ?? 0)
        }))
        // by default the clock follows the (faked) system time, tests of clock changes provide their own
        svc.getClock = jest.fn( ()=> props?.clock ?? ({ getElapsedMs: ()=>Date.now() }))
        svc.getRepo = jest.fn( ()=> ({
            getFilename: jest.fn(name=> props?.filename??`/tmp/${name}.json`),
            save: jest.fn( async () => {return})
        }))
        svc.getDeviceRide = jest.fn( ()=>{
            const emitter = props?.ride??new EventEmitter()

            return {
                on: jest.fn(emitter.on.bind(emitter)),
                off: jest.fn(emitter.off.bind(emitter)),
                getSport: jest.fn()
            }
        })

        if (props.observer) {
            svc.createObserver = jest.fn().mockReturnValue(props.observer)
        }
        if (props.init) {
            const keys = Object.keys(props.init)
            keys.forEach( key => svc[key]=props.init[key])
        }

    
    }
    describe ('init',()=>{
        let service:ActivityRideService
        beforeEach( ()=>{
            service = new ActivityRideService()
            jest .useFakeTimers().setSystemTime(new Date('2020-01-01'));
        })

        afterEach( ()=>{
            service.stop()
            resetSingleton(service)
            jest.resetAllMocks();
            jest.useRealTimers()
        })


        test('XML from start of route',()=>{
            const route  = createFromJson(sydney as unknown as RouteApiDetail)
            mockServices(service,{route,startSettings:{startPos:0,realityFactor:100,type:'Route'}})
            const observer = service.init()
            expect(observer).toBeDefined()
            expect(service.getActivity()).toMatchObject({
                type:'IncyclistActivity',
                version: DB_VERSION,
                id: expect.anything(),
                distance:0,time:0, totalElevation:0,
                startPos: 0,
                realityFactor:100,
                name: 'Incyclist Ride-20200101000000',
                routeType: 'GPX',
                route: expect.objectContaining({
                    name:'Sydney Opera House and Botanic Garden'
                }),
                logs:[]
            })
            

        })
        test('XML from different start position/realityFactor',()=>{
            const route  = createFromJson(sydney as unknown as RouteApiDetail)
            
            mockServices(service,{route,startSettings:{startPos:1000,realityFactor:50,type:'Route'}})
            const observer = service.init()
            expect(observer).toBeDefined()
            expect(service.getActivity()).toMatchObject({
                distance:0,time:0, totalElevation:0,
                startPos: 1000,
                realityFactor:50,
                logs:[]
            })

        })

        test('Free Ride',()=>{
            const path =[
                    {lat: 40.28908245275464, lng: 23.389428365252346,elevation: 0.1061634434781438,routeDistance:0},
                    {lat: 40.289108886192935, lng: 23.389433183088087,elevation: 0.18467297903991475,routeDistance:3 }
                    ]               

            mockServices(service,{startSettings:{startPos:0,realityFactor:100,type:'Free-Ride',option:{path}}})
            const observer = service.init()
            expect(observer).toBeDefined()
            expect(service.getActivity()).toMatchObject({
                type:'IncyclistActivity',
                version: DB_VERSION,
                id: expect.anything(),
                distance:0,time:0, totalElevation:0,
                startPos: 0,
                realityFactor:0,
                name: 'Incyclist Ride-20200101000000',
                routeType: 'Free-Ride',
                route: expect.objectContaining({
                    name:'Free Ride'
                }),
                logs:[]
            })
            
        })
        test('Video from start of route',()=>{
            const route  = createFromJson(video as unknown as RouteApiDetail)
            route.description.originalName = 'XX_DEMO'
            route.description.routeHash = '123'
            route.description.id = '4711'

            mockServices(service,{route,startSettings:{startPos:0,realityFactor:100,type:'Route'}})
            const observer = service.init()
            expect(observer).toBeDefined()
            expect(service.getActivity()).toMatchObject({
                distance:0,time:0, totalElevation:0,
                startPos: 0,
                realityFactor:100,
                logs:[],
                version:DB_VERSION,
                startTime:'2020-01-01T00:00:00.000Z',
                route:{name:'XX_DEMO',id:'4711',hash:'123'}
            })

        })
        test('Video from different start position',()=>{
            // TODO
        })

        test('calling init while activity is ongoing',async ()=>{
            const route  = createFromJson(sydney as unknown as RouteApiDetail)
            let completed1 = false
            let completed2 = false
            jest.useRealTimers()
            
            mockServices(service,{route,startSettings:{startPos:1000,realityFactor:50,type:'Route'}})

            const observer1 = service.init()          
            observer1.on('completed',()=>{completed1=true})
            await waitNextTick()

            const observer2 = service.init()          
            observer2.on('completed',()=>{completed2=true})
            await waitNextTick()

            expect(observer1).not.toBe(observer2)
            expect(completed1).toBe(true)
            expect(completed2).toBe(false)


        })
    })

    describe ('start',()=>{
        let service:ActivityRideService
        let settings
        let observer:Observer
        const ride   = new EventEmitter()

        beforeEach( ()=>{
            observer = new Observer()
            service = new ActivityRideService()
            jest .useFakeTimers().setSystemTime(new Date('2020-01-01'));
            const route  = createFromJson(sydney as unknown as RouteApiDetail)
            mockServices(service,{route,startSettings:{startPos:0,realityFactor:100,type:'Route'},ride,observer})
        })

        afterEach( ()=>{
            service.stop()
            resetSingleton(service)
            jest.resetAllMocks();
            jest.useRealTimers()

        })

        test('normal start after init',()=>{
            const obs = service.init('123')
            let isStarted = false;            
            obs.on('started',()=>{isStarted=true})
            service.start()

            const activity = protectedMember(service,'activity')
            expect(activity?.id).toBe('123')    
            expect(activity.startTime).toBe('2020-01-01T00:00:00.000Z')

        })

        test('start called before init',async ()=>{         
            
            const initFn = jest.spyOn(service,'init')

            let isStarted = false;            
            observer.on('started',()=>{isStarted=true})

            service.start()
            expect(initFn).toHaveBeenCalled()
            const activity = protectedMember(service,'activity')
            expect(activity?.id).toBeDefined()    
            expect(isStarted).toBeTruthy()


        })

        test('trying to start while an acitivity is active',()=>{

            let startCount = 0;

            const obs = service.init('124')
            obs.on('started',()=>{startCount++})

            // first start
            service.start()
            const state = protectedMember(service,'state')
            expect(state).toBe('active')

            jest.advanceTimersByTime(1000*60*60)

            // 2nd start
            service.start()
            expect(startCount).toBe(1)
            const activity = protectedMember(service,'activity')
            expect(activity.startTime).toBe('2020-01-01T00:00:00.000Z')

        })


    
    })

    describe ('pause/resume',()=>{
        let service:ActivityRideService
        let settings
        let observer:Observer
        const route  = createFromJson(sydney as unknown as RouteApiDetail)

        beforeEach( ()=>{
            observer = new Observer()
            service = new ActivityRideService()
            jest .useFakeTimers().setSystemTime(new Date('2020-01-01'));
        })

        afterEach( ()=>{
            service.stop()
            resetSingleton(service)
            jest.resetAllMocks();
            jest.useRealTimers()

        })

        test('pausing active acitvity',()=>{
            const activity:Partial<ActivityDetails> = {id:'123',startTime:'2020-01-01T00:00:00.000Z'} 
            mockServices(service,{route,startSettings:{startPos:0,realityFactor:100,type:'Route'}, 
                init:{
                    state:'active',tsStart:Date.now(),
                    activity,observer
                }
            })
            let isPaused = false
            jest.advanceTimersByTime(1000)
            observer.on('paused',()=>{isPaused=true})
            service.pause()

            expect(activity.startTime).toBe('2020-01-01T00:00:00.000Z')
            expect(activity.timeTotal).toBe(1)
            expect(activity.time).toBe(1)
            expect(activity.timePause).toBeUndefined()

            jest.advanceTimersByTime(1000)
            service.stop()
            expect(activity.timeTotal).toBe(2)
            expect(activity.time).toBe(1)
            expect(activity.timePause).toBe(1)

        })

        test('automatic pause if no power and cadence',()=>{
            const activity:Partial<ActivityDetails> = {id:'123',startTime:'2020-01-01T00:00:00.000Z',logs:[]} 
            mockServices(service,
                {route,startSettings:{startPos:0,realityFactor:100,type:'Route' }, 
                init:{
                    state:'active',tsStart:Date.now(),
                    observer, activity
                }
            })

            let isPaused = false
            let isResumed = false
            const emittedData: Array<any> = [] 

            service.init()
            observer.on('paused',()=>{isPaused=true; isResumed=false})
            observer.on('resumed',()=>{isResumed=true; isPaused=false})

            // add or update data
            observer.on('data',()=>{
                const data = service.getCurrentValues();
                const idx = emittedData.findIndex(d => d.time===data.time )
                if (idx===-1) {
                    emittedData[idx] = data
                }
                emittedData.push(data )
            })
            

            const s  =service as any
            s.state = 'ininitalized'
            s._save = jest.fn().mockResolvedValue(undefined)
            s.enableDeviceHealthCheck = jest.fn()
            const pauseSpy = jest.spyOn( s, 'pause')

            jest.advanceTimersByTime(1000)
            s.onDeviceData({power:100, speed:10, heartrate:10, cadence:10})
            expect(s.state).toBe('active')

            // send some data for 2s
            jest.advanceTimersByTime(1000)
            s.onDeviceData({power:100, speed:10, heartrate:10, cadence:10})
            jest.advanceTimersByTime(1000)
            s.onDeviceData({power:100, speed:10, heartrate:10, cadence:10})


            // send 0 power, 0 speed 
            // should trigger auto-pause
            jest.advanceTimersByTime(1000)
            s.onDeviceData({power:0, speed:0, heartrate:0, cadence:0})
            expect(isPaused).toBeTruthy()
            expect(emittedData.length).toBe(4)  
            expect(s.state).toBe('paused')

            
            // send power>0, speed>0
            // should trigger auto-resume
            jest.advanceTimersByTime(1000)
            s.onDeviceData({power:100, speed:10, heartrate:0, cadence:0})
            jest.advanceTimersByTime(1000)
            expect(isPaused).toBeFalsy()
            expect(isResumed).toBeTruthy()
            expect(emittedData.length).toBe(5)  
            expect(s.state).toBe('active')


            // send 0 power, 0 speed 
            // should trigger auto-pause
            jest.advanceTimersByTime(1000)
            s.onDeviceData({power:0, speed:0, heartrate:0, cadence:0})
            expect(isPaused).toBeTruthy()
            expect(isResumed).toBeFalsy()
            expect(s.state).toBe('paused')
            expect(emittedData.length).toBe(6)  

            isPaused = false
            isResumed = false
            // user requests resume
            s.resume('user')
            expect(isPaused).toBeFalsy()
            expect(isResumed).toBeFalsy()
            expect(s.state).toBe('paused')

        })


        test('pausing paused acitvity',()=>{
            const activity:Partial<ActivityDetails> = {id:'123',startTime:'2020-01-01T00:00:00.000Z'} 
            mockServices(service,{route,startSettings:{startPos:0,realityFactor:100,type:'Route'}, 
                init:{
                    state:'paused',tsStart:Date.now(),
                    activity,observer
                }
            })
            let isPausedEmitted = false
            jest.advanceTimersByTime(1000)
            observer.on('paused',()=>{isPausedEmitted=true})
            service.pause()

            expect(isPausedEmitted).toBeFalsy()
        })


        test('user resuming paused acitvity',()=>{
            const activity:Partial<ActivityDetails> = {id:'123',startTime:'2020-01-01T00:00:00.000Z'} 
            mockServices(service,{route,startSettings:{startPos:0,realityFactor:100,type:'Route'}, 
                init:{
                    state:'active',tsStart:Date.now(),
                    activity,observer
                }
            })
            let isPaused = false
            jest.advanceTimersByTime(1000)
            observer.on('paused',()=>{isPaused=true})
            service.pause()

            jest.advanceTimersByTime(1000)
            service.resume('user') // 

            jest.advanceTimersByTime(1000)
            service.stop()
            expect(activity.timeTotal).toBe(3)
            expect(activity.time).toBe(1)
            expect(activity.timePause).toBe(2)

        })

        test('system resuming paused acitvity',()=>{
            const activity:Partial<ActivityDetails> = {id:'123',startTime:'2020-01-01T00:00:00.000Z'} 
            mockServices(service,{route,startSettings:{startPos:0,realityFactor:100,type:'Route'}, 
                init:{
                    state:'active',tsStart:Date.now(),
                    activity,observer
                }
            })
            let isPaused = false
            jest.advanceTimersByTime(1000)
            observer.on('paused',()=>{isPaused=true})
            service.pause()

            jest.advanceTimersByTime(1000)
            service.resume('system') // 

            jest.advanceTimersByTime(1000)
            service.stop()
            expect(activity.timeTotal).toBe(3)
            expect(activity.time).toBe(2)
            expect(activity.timePause).toBe(1)

        })

    })

    // Regression: delete() used to call this.stop() without awaiting it. stop()'s body runs
    // synchronously up to (and including) its own `emit('completed')`, so that event had already
    // fired before delete()'s next line could attach a 'completed' listener - the listener missed
    // it and the returned promise hung forever on a ride that wasn't already 'completed' (e.g.
    // right after "End Ride", which only pauses, never stops/completes the ride).
    describe('delete',()=>{
        let service:ActivityRideService
        let observer:Observer
        let repoDelete:jest.Mock
        const route  = createFromJson(sydney as unknown as RouteApiDetail)

        beforeEach( ()=>{
            observer = new Observer()
            service = new ActivityRideService()
            repoDelete = jest.fn()
        })

        afterEach( ()=>{
            resetSingleton(service)
            jest.resetAllMocks();
        })

        const setup = (state:'active'|'paused'|'completed') => {
            const activity:Partial<ActivityDetails> = {id:'activity-1',startTime:'2020-01-01T00:00:00.000Z'}
            mockServices(service,{route,startSettings:{startPos:0,realityFactor:100,type:'Route'},
                init:{ state,tsStart:Date.now(), activity,observer }
            })
            ;(service as any).getRepo = jest.fn(()=>({
                getFilename: jest.fn(name=> `/tmp/${name}.json`),
                save: jest.fn( async () => {return}),
                delete: repoDelete
            }))
            return activity
        }

        test('ride only paused (the timing "End Ride" actually hits) -> stop() is awaited, repo delete happens, does not hang',async ()=>{
            const activity = setup('paused')

            await service.delete()

            expect(repoDelete).toHaveBeenCalledWith(activity.id)
            expect(protectedMember(service,'state')).toBe('idle')
        })

        test('ride already completed -> stop() is not called again, repo delete still happens',async ()=>{
            const activity = setup('completed')

            await service.delete()

            expect(repoDelete).toHaveBeenCalledWith(activity.id)
            expect(protectedMember(service,'state')).toBe('idle')
        })

        test('no observer (already torn down) -> resolves without touching the repo',async ()=>{
            setup('paused')
            delete (service as any).observer

            await service.delete()

            expect(repoDelete).not.toHaveBeenCalled()
        })

        test('idle -> resolves without touching the repo',async ()=>{
            setup('paused')
            ;(service as any).state = 'idle'

            await service.delete()

            expect(repoDelete).not.toHaveBeenCalled()
        })

        // Regression: stop() fired its autosave (repo.save()) without awaiting it, so a fast
        // "End Ride" -> "Delete" (e.g. a very short ride) could reach repo.delete() while that
        // save was still writing the activity's JSON file to disk - the file then either didn't
        // exist yet or was recreated after the delete, surfacing as an ENOENT during the save.
        test('the autosave triggered by stop() fully completes before the file is deleted',async ()=>{
            const activity = setup('paused')

            const order:Array<string> = []
            // a real macrotask delay - not just an unresolved promise - so a fire-and-forget
            // save() in stop() would have every opportunity to lose the race and let delete()
            // run first, the way it did against real (slow) disk I/O in production
            const save = jest.fn( () => new Promise<void>(resolve => {
                order.push('save-start')
                setTimeout( ()=> { order.push('save-done'); resolve() }, 20)
            }))

            ;(service as any).getRepo = jest.fn(()=>({
                getFilename: jest.fn(name=> `/tmp/${name}.json`),
                save,
                delete: jest.fn( async (id) => { order.push('delete'); return repoDelete(id) })
            }))

            await service.delete()

            expect(order).toEqual(['save-start','save-done','delete'])
            expect(repoDelete).toHaveBeenCalledWith(activity.id)
        })
    })

    describe('typical ride',()=>{
        let service:ActivityRideService
        const ride   = new EventEmitter()

        const run = (duration:any, values:any) => {
            ride.emit('data',values)
            for (let i=0;i<100;i++) {
                jest.advanceTimersByTime(1000); 
                ride.emit('data',values)
            }
        }

        beforeEach( ()=>{
            service = new ActivityRideService()
            jest .useFakeTimers().setSystemTime(new Date('2020-01-01'));
            
        })

        afterEach( ()=>{
            service.stop()
            resetSingleton(service)
            jest.useRealTimers()
        })


        test('GPX from start of route',()=>{
            const route  = createFromJson(sydney as unknown as RouteApiDetail)

            mockServices(service,{route,startSettings:{startPos:0,realityFactor:100,type:'Route'},ride})
            const onData = jest.fn()
             
            const observer = service.init()
            observer.on('data',onData)

            service.start()
            const activity = service.getActivity()

            // processing starts when speed>0, 
            run(100,{power:150,speed:36.00,cadence:90,heartrate:149})
            
            expect(activity.time).toBe(100)
            expect(activity.distance).toBe(1000)
            expect(activity.totalElevation).toBeCloseTo(5.9,1)
            expect(activity.stats?.power.avg).toBe(150)
            const lastLog = activity.logs[activity.logs.length-1]

            expect(lastLog).toMatchObject({
                time:100, distance:1000, 
                power:150, cadence:90, speed:36, heartrate:149, 
                elevation:expect.closeTo(3,0),  slope:expect.closeTo(1.5,1),
                lat:expect.anything(), lng:expect.anything()
            })
            expect(onData).toHaveBeenCalledTimes(100)
        })


        test('GPX from start close to end of route',()=>{
            const route  = createFromJson(sydney1 as unknown as RouteApiDetail)

            mockServices(service,{route,startSettings:{startPos:3700,realityFactor:100,type:'Route'},ride})
            const onData = jest.fn()
             
            const observer = service.init()
            observer.on('data',onData)
            
            service.start()
            const activity = service.getActivity()

            // run for 100s with 10m/s
            run(100,{power:150,speed:36.00,cadence:90,heartrate:149})
           
            expect(activity.time).toBe(100)
            expect(activity.distance).toBe(1000)
            expect(activity.startPos).toBe(3700)

            expect(activity.totalElevation).toBeCloseTo(6,0)       // total elevation (29) - elevation gain at 3700m (29) + elevation gain at ~900m (6)
            expect(activity.logs[activity.logs.length-1]).toMatchObject({time:100, distance:1000,lat:expect.anything(),lng:expect.anything()})
        })


        
    })

    describe('getDashboardDisplayProperties',()=>{
        let service:ActivityRideService
        const ride   = new EventEmitter()


        beforeEach( ()=>{
            service = new ActivityRideService()
            jest .useFakeTimers().setSystemTime(new Date('2020-01-01'));
            
        })

        afterEach( ()=>{
            service.stop()
            resetSingleton(service)
            jest.useRealTimers()
        })

        test('directly after init, before activity is started',()=>{
            const route  = createFromJson(sydney as unknown as RouteApiDetail)

            mockServices(service,{route,startSettings:{startPos:0,realityFactor:100,type:'Route'},ride})
            service.init()

            const props = service.getDashboardDisplayProperties()
            
            expect(props).toMatchSnapshot()
        })

    })

    describe('ActiveRideService', () => {
        let service: ActivityRideService;
        let s
        beforeEach(() => {
          s = service = new ActivityRideService();
        });
      
        test('Free ride', () => {


            const path =[
                {lat: 40.28908245275464, lng: 23.389428365252346,elevation: 0.1061634434781438,routeDistance:0},
                {lat: 40.289108886192935, lng: 23.389433183088087,elevation: 0.18467297903991475,routeDistance:3 }
                ]               

            mockServices(service,{startSettings:{startPos:0,realityFactor:100,type:'Free-Ride',option:{path}}})
          
      
          // Act
          const props = service.getActivitySummaryDisplayProperties();
      
          // Assert
          expect(props.showMap).toBeTruthy()
        });

        test('Workout (no route, no GPS logs) - shows the workout summary, not a map', () => {

            mockServices(service,{startSettings:{startPos:0,realityFactor:100,type:'Route'}, init:{activity:{routeType:'None',logs:[]} as unknown as ActivityDetails}})

            // Act
            const props = service.getActivitySummaryDisplayProperties();

            // Assert
            expect(props.showMap).toBeFalsy()
            expect(props.showWorkoutSummary).toBeTruthy()
        });

        test('Workout ridden against a route - still shows a map, not the workout summary', () => {

            const route  = createFromJson(sydney as unknown as RouteApiDetail)
            mockServices(service,{route,startSettings:{startPos:0,realityFactor:100,type:'Route'}, init:{activity:{routeType:'GPX',logs:[{lat:1,lng:1}]} as unknown as ActivityDetails}})

            // Act
            const props = service.getActivitySummaryDisplayProperties();

            // Assert
            expect(props.showMap).toBeTruthy()
            expect(props.showWorkoutSummary).toBeFalsy()
        });

        test('Workout (no route) with a plan and recorded logs - builds plan/actuals for the summary graph', () => {

            const workout = new Workout({
                type: 'workout', name: 'T',
                steps: [{ type: 'step', duration: 60, steady: true, power: { type: 'watt', min: 200, max: 200 } }]
            })
            const logs = [
                { time: 0, power: 100, heartrate: 120 },
                { time: 30, power: 200, heartrate: 140 },
                { time: 60, power: 190, heartrate: 145 },
            ]

            mockServices(service,{startSettings:{startPos:0,realityFactor:100,type:'Route'}, init:{activity:{
                routeType:'None', logs, workout, user:{weight:75,ftp:250}
            } as unknown as ActivityDetails}})

            // Act
            const props = service.getActivitySummaryDisplayProperties();

            // Assert
            expect(props.showMap).toBeFalsy()
            expect(props.showWorkoutSummary).toBeTruthy()
            expect(props.workoutGraph?.plan.ftp).toBe(250)
            expect(props.workoutGraph?.plan.bars.length).toBeGreaterThan(0)
            expect(props.workoutGraph?.actuals.power).toEqual([
                { x: 0, y: 100 }, { x: 30, y: 200 }, { x: 60, y: 190 }
            ])
            expect(props.workoutGraph?.actuals.heartrate).toEqual([
                { x: 0, y: 120 }, { x: 30, y: 140 }, { x: 60, y: 145 }
            ])
            // no live "current position" marker makes sense once the ride is finished
            expect(props.workoutGraph?.actuals.position).toBe(-1)
        });

        test('Workout (no route) with no plan attached - workoutGraph is omitted, not a crash', () => {

            mockServices(service,{startSettings:{startPos:0,realityFactor:100,type:'Route'}, init:{activity:{routeType:'None',logs:[]} as unknown as ActivityDetails}})

            // Act
            const props = service.getActivitySummaryDisplayProperties();

            // Assert
            expect(props.workoutGraph).toBeUndefined()
        });
    })

    describe('getPrevRideStats',()=>{
        let service:ActivityRideService
        let svc:any

        const template = {
            time: 48.001,
            distance: 13,
            routeDistance: 13,
            timeDelta: 1,
            speed:0,
            power:0,

        }
        const current = (time:any,distance:any) => {
            return {...template, time,distance,routeDistance:distance}
        }

        beforeAll( ()=>{
            const origDate = Date.prototype.toLocaleDateString;

            jest.spyOn(global.Date.prototype, 'toLocaleDateString').mockImplementation(function (this: Date) { 
                // TypeScript now knows 'this' is a Date instance
                return origDate.call(this, 'en-US');
            });        
        })

        beforeEach( ()=>{
            svc = service = new ActivityRideService()
            
        })

        afterEach( ()=>{
            service.stop()
            resetSingleton(service)
        })

        afterAll(()=>{
            jest.restoreAllMocks()
        })

        test('current ride is slower - time and distance in middle of prev ride',()=>{
            const details = troll as ActivityDetails
            const summary = buildSummary(details,'Test')
            const activity = {summary,details}
            
            svc.current.prevRides = [activity]
            const data = service.getPrevRideStats(current(12.011,30.900156300358663))

            expect (data.length).toBe(2)
            expect(data[1]?.title).toBe('current')
            expect(data[0]?.distanceGap).toEqual({"unit": "m", "value": -16})
            expect(data[0]?.timeGap).toBe('-3.7s')
        })

        test('bug: time and distance contradict',()=>{
            
            const activities: Array<ActivityInfo> = []
            
            activities.push( {summary: buildSummary(prev2 as ActivityDetails,'2'), details:prev2 as ActivityDetails})
            
            let data

            svc.current.prevRides = activities
            data = service.getPrevRideStats(current(16.001,74.99548756151944))
            data = service.getPrevRideStats(current(17.001,80.91931132633276))

            const res = data.find(a=>a?.title==='6/19/2024' )
            
            expect(res?.distanceGap).toEqual({"unit": "m", "value": -1})
            expect(res?.timeGap).toBe('-0.2s')
        })

        test('current ride is slower - time beyond end of prev ride',()=>{
            const details = troll as ActivityDetails
            const summary = buildSummary(details,'Test')
            const activity = {summary,details}

            svc.current.prevRides = [activity]
            const data = service.getPrevRideStats(current(48.001,13))

            expect (data.length).toBe(2)
            expect(data[1]?.title).toBe('current')
            expect(data[0]?.distanceGap).toEqual({"unit": "m", "value": -110})
            expect(data[0]?.timeGap).toBe('-44.1s')
        })

        test('current ride is slower - distance beyond end of prev ride',()=>{
            const details = troll as ActivityDetails
            const summary = buildSummary(details,'Test')
            const activity = {summary,details}

            svc.current.prevRides = [activity]
            const data = service.getPrevRideStats(current(90.001, 130))


            expect (data.length).toBe(0)
            
        })

        test('current ride is faster - time and distance in middle of ride',()=>{
            const details = troll as ActivityDetails
            const summary = buildSummary(details,'Test')
            const activity = {summary,details}

            svc.current.prevRides = [activity]
            const data = service.getPrevRideStats(current(12.001, 56.9))

            expect (data.length).toBe(2)
            expect(data[0]?.title).toBe('current')
            expect(data[1]?.distanceGap).toEqual({"unit": "m", "value": 10})
            expect(data[1]?.timeGap).toBe('+2.5s')
        })

        test('current ride is faster - time and distance beyond duration of prev ride',()=>{
            const details = troll as ActivityDetails
            const summary = buildSummary(details,'Test')
            const activity = {summary,details}

            svc.current.prevRides = [activity]
            const data = service.getPrevRideStats(current(28.001, 156.9))

            expect (data.length).toBe(0)
        })

    })

    describe('getPrevRidesListDisplay',()=>{
        let service:ActivityRideService
        let svc:any

        const template:PastActivityLogEntry = {tsStart:1, title:'', routeDistance:1, timeGap:'', distanceGap:''} 

        const prepareList = (cnt:number,posCurrent:number)  =>{
            const prevRidesLogs:Array<PastActivityLogEntry> =[]
            for(let i=0;i<cnt;i++) {
                prevRidesLogs.push( {...template, routeDistance:1000-i*10, title:`${i+1}`})

            }
            prevRidesLogs[posCurrent-1].title = 'current'
            svc.current = {prevRidesLogs}

        }

        const getList = (l:any) => l.map((e:any)=>e.title).join(',')

        beforeEach( ()=>{
            svc = service = new ActivityRideService()
        })

        afterEach( ()=>{
            service.stop()
            resetSingleton(service)            
        })

        test('field smaller than maxEntries - no trimming',()=>{
            prepareList(5,3)

            const res = service.getPrevRidesListDisplay(5)
            expect(res.length).toBe(5)
            expect(getList(res)).toBe('1,2,current,4,5')
        })
        test('field equal to maxEntries - no trimming',()=>{
            prepareList(5,5)

            const res = service.getPrevRidesListDisplay(5)
            expect(res.length).toBe(5)
            expect(getList(res)).toBe('1,2,3,4,current')
        })

        test('field larger than maxEntries - leader, last place, current and neighbors are kept',()=>{
            prepareList(15,8)

            const res = service.getPrevRidesListDisplay(5)
            expect(res.length).toBe(5)
            expect(getList(res)).toBe('1,7,current,9,15')
        })
        test('current is the leader - no duplicate row',()=>{
            prepareList(15,1)

            const res = service.getPrevRidesListDisplay(5)
            expect(res.length).toBe(5)
            expect(getList(res)).toBe('current,2,3,4,15')
        })
        test('current is last place - no duplicate row',()=>{
            prepareList(15,15)

            const res = service.getPrevRidesListDisplay(5)
            expect(res.length).toBe(5)
            expect(getList(res)).toBe('1,12,13,14,current')
        })
        test('current is one neighbor away from the leader',()=>{
            prepareList(15,2)

            const res = service.getPrevRidesListDisplay(5)
            expect(res.length).toBe(5)
            expect(getList(res)).toBe('1,current,3,4,15')
        })
        test('current is one neighbor away from last place',()=>{
            prepareList(15,14)

            const res = service.getPrevRidesListDisplay(5)
            expect(res.length).toBe(5)
            expect(getList(res)).toBe('1,12,13,current,15')
        })
        test('result is re-sorted by position',()=>{
            prepareList(15,8)

            const res = service.getPrevRidesListDisplay(5)
            const positions = res.map((e:any)=>e.position)
            expect(positions).toEqual([...positions].sort((a,b)=>a-b))
        })
        test('degenerate case maxEntries=1 with a small field - current only',()=>{
            prepareList(2,1)

            const res = service.getPrevRidesListDisplay(1)
            expect(res.length).toBe(1)
            expect(getList(res)).toBe('current')
        })
        test('degenerate case maxEntries=1 with current in the middle - current only, leader/last place dropped',()=>{
            prepareList(15,8)

            const res = service.getPrevRidesListDisplay(1)
            expect(res.length).toBe(1)
            expect(getList(res)).toBe('current')
        })
        test('degenerate case maxEntries=2 - current + nearest neighbor, leader/last place still dropped',()=>{
            prepareList(15,8)

            const res = service.getPrevRidesListDisplay(2)
            expect(res.length).toBe(2)
            expect(getList(res)).toBe('7,current')
        })
        test('boundary maxEntries=3 - leader/last place guarantee kicks back in exactly here',()=>{
            prepareList(15,8)

            const res = service.getPrevRidesListDisplay(3)
            expect(res.length).toBe(3)
            expect(getList(res)).toBe('1,current,15')
        })

    })

    describe('calculateTimeGap',()=>{
        // FIXES_BACKLOG #64 (typescript:S1244): a near-zero-but-nonzero speed must still be
        // treated as "no movement" (Infinity time gap), not divided through to a huge-but-finite value.

        let service:ActivityRideService

        beforeEach( ()=>{
            service = new ActivityRideService()
        })

        afterEach( ()=>{
            resetSingleton(service)
            jest.resetAllMocks();
        })

        test('near-zero-but-nonzero speed falls back to Infinity (not a huge finite time)',()=>{
            const sameDistance = {distance:100, speed:0.0000001, time:500}
            const current = {distance:50, time:400}

            const gap = protectedMember(service,'calculateTimeGap')(sameDistance,current)

            // with the old exact-zero guard (v===0), this tiny-but-nonzero speed would have
            // divided through to a huge finite time (s/v), formatting as a large-but-sane
            // "-HH:MM:SS". With the epsilon guard it correctly falls back to Infinity.
            expect(gap.startsWith('-Infinity')).toBe(true)
        })

        test('speed clearly above the epsilon still computes a normal finite gap',()=>{
            const sameDistance = {distance:100, speed:36, time:500} // 10 m/s
            const current = {distance:50, time:400}

            const gap = protectedMember(service,'calculateTimeGap')(sameDistance,current)

            expect(gap.includes('Infinity')).toBe(false)
        })
    })

    describe('updateActivityState',()=>{
        // FIXES_BACKLOG #64 (typescript:S1244): a near-zero-but-nonzero distance must not
        // trigger a real position/elevation update for what is actually a stationary rider.

        let service:ActivityRideService
        const route  = createFromJson(sydney as unknown as RouteApiDetail)

        let getNextPositionSpy:jest.SpyInstance
        let getElevationGainAtSpy:jest.SpyInstance

        beforeEach( ()=>{
            service = new ActivityRideService()
            jest.useFakeTimers().setSystemTime(new Date('2020-01-01'));
            mockServices(service,{route,startSettings:{startPos:0,realityFactor:100,type:'Route'}})
            service.init()
            service.start()

            getNextPositionSpy = jest.spyOn(routeUtils,'getNextPosition')
            getElevationGainAtSpy = jest.spyOn(routeUtils,'getElevationGainAt')
        })

        afterEach( ()=>{
            service.stop()
            resetSingleton(service)
            jest.resetAllMocks();
            jest.useRealTimers()
        })

        test('near-zero-but-nonzero distance does not trigger a position/elevation update',()=>{
            const current = protectedMember(service,'current')
            current.deviceData = {speed:0.0000001} // v ~ 2.8e-8 m/s
            current.tsUpdate = Date.now()-1000       // 1s elapsed -> distance ~2.8e-8, below the 1e-6 epsilon

            ;(service as any).updateActivityState()

            expect(getNextPositionSpy).not.toHaveBeenCalled()
            expect(getElevationGainAtSpy).not.toHaveBeenCalled()
        })

        test('distance clearly above the epsilon still triggers a position/elevation update',()=>{
            const current = protectedMember(service,'current')
            current.deviceData = {speed:36} // 10 m/s
            current.tsUpdate = Date.now()-1000 // 1s elapsed -> distance = 10m, well above the epsilon

            ;(service as any).updateActivityState()

            expect(getNextPositionSpy).toHaveBeenCalled()
            expect(getElevationGainAtSpy).toHaveBeenCalled()
        })
    })

    describe('system clock changes during a ride',()=>{
        let service:ActivityRideService
        let elapsed:number
        const route  = createFromJson(sydney as unknown as RouteApiDetail)

        beforeEach( ()=>{
            elapsed = 0
            service = new ActivityRideService()
            jest.useFakeTimers().setSystemTime(new Date('2020-01-01'));
            mockServices(service,{route,startSettings:{startPos:0,realityFactor:100,type:'Route'}, clock:{getElapsedMs:()=>elapsed}})
            service.init()
            service.start()
            protectedMember(service,'current').deviceData = {speed:36} // 10 m/s
        })

        afterEach( ()=>{
            service.stop()
            resetSingleton(service)
            jest.resetAllMocks();
            jest.useRealTimers()
        })

        const tick = (ms:number, systemClockJumpMs:number=0) => {
            elapsed += ms
            jest.setSystemTime(Date.now()+ms+systemClockJumpMs)
            ;(service as any).updateActivityState()
        }

        test('system clock jumping forward does not add distance or time',()=>{
            const activity = protectedMember(service,'activity')

            tick(1000)
            tick(1000, 2*24*60*60*1000)  // laptop syncs its clock and jumps 2 days ahead
            tick(1000)

            expect(activity.distance).toBeCloseTo(30,3)
            expect(activity.timeTotal).toBeCloseTo(3,3)
            expect(activity.time).toBeCloseTo(3,3)
        })

        test('system clock jumping backwards does not remove distance or time',()=>{
            const activity = protectedMember(service,'activity')

            tick(1000)
            tick(1000, -2*24*60*60*1000)
            tick(1000)

            expect(activity.distance).toBeCloseTo(30,3)
            expect(activity.timeTotal).toBeCloseTo(3,3)
        })

        test('system clock jumping while paused does not change the pause duration',()=>{
            const activity = protectedMember(service,'activity')

            tick(1000)
            service.pause()
            elapsed += 5000
            jest.setSystemTime(Date.now()+5000+2*24*60*60*1000)
            service.resume('system')
            tick(1000)

            expect(activity.timePause).toBeCloseTo(5,3)
            expect(activity.time).toBeCloseTo(2,3)
            expect(activity.distance).toBeCloseTo(20,3)
        })

        test('startTime is the wall clock time of the start', ()=>{
            expect(protectedMember(service,'activity').startTime).toBe('2020-01-01T00:00:00.000Z')
        })
    })

    describe('updateActivityState - workout-only ride (no route)',()=>{
        // Regression: production logged thousands of
        // `fn:updateActivityState,error:Cannot read properties of null (reading 'points')`.
        //
        // Root cause (two bugs, both fixed): a workout started without a route
        // (WorkoutCard.select() with settings.noRoute=true) calls RouteListService.unselect(),
        // which sets selectedRoute = null - not undefined. getRideRoute() (via
        // buildRideRoute()) hands that `null` straight back out, and createActivity()'s
        // `selectedRoute===undefined` check did not catch it (null !== undefined), so
        // `this.activity.routeType` was left unset instead of becoming 'None' and
        // `this.current.route` stayed `null` for the whole ride (fixed: that check is now
        // `!selectedRoute`). With routeType never 'None', updateActivityState() kept entering
        // its route-update block on every device-data tick and calling
        // getNextPosition(null, ...), which dereferenced `route.points` on that null route and
        // threw (fixed defensively too: getNextPosition() now guards with `route?.points`).
        //
        // This exercises the real message flow (init -> start -> device 'data' events), the
        // same path production hits, rather than calling getNextPosition() directly - a fix
        // confined to getNextPosition() alone (see route.unit.test.ts) would not prove that
        // this class correctly skips the route-update block for a route-less workout.

        let service:ActivityRideService
        const ride = new EventEmitter()

        let getNextPositionSpy:jest.SpyInstance

        beforeEach( ()=>{
            service = new ActivityRideService()
            jest.useFakeTimers().setSystemTime(new Date('2020-01-01'));
            // route:null (not undefined) reproduces exactly what getRideRoute() returns once
            // unselect() has run - see mockServices() above.
            mockServices(service,{route:null, startSettings:undefined, ride})

            // restore first: an earlier describe block spies on the same module-level export
            // and tears down with resetAllMocks() (not restoreAllMocks()), which leaves the
            // real getNextPosition permanently replaced by an empty mock - so without this,
            // the spy below would silently stop calling through to the real implementation
            // and this test would pass for the wrong reason regardless of run order.
            jest.restoreAllMocks()
            getNextPositionSpy = jest.spyOn(routeUtils,'getNextPosition')
        })

        afterEach( ()=>{
            service.stop()
            resetSingleton(service)
            jest.resetAllMocks();
            jest.useRealTimers()
        })

        test('device data arriving on a route-less workout does not crash, skips route/position updates, and still progresses the ride',()=>{
            const logErrorSpy = jest.spyOn(service as any,'logError')

            const observer = service.init()
            const onData = jest.fn()
            observer.on('data',onData)

            // routeType correctly resolved to 'None' - the route-update block below must never
            // be entered for this ride
            expect(service.getActivity().routeType).toBe('None')

            service.start()

            // simulate the device sending regular data updates, same as a real ride
            const values = {power:150,speed:36,cadence:90,heartrate:149}
            ride.emit('data',values)
            for (let i=0;i<10;i++) {
                jest.advanceTimersByTime(1000)
                ride.emit('data',values)
            }

            // the route-update block is skipped entirely for a workout-only ride
            expect(getNextPositionSpy).not.toHaveBeenCalled()

            // and nothing blew up updateActivityState() along the way
            expect(logErrorSpy).not.toHaveBeenCalled()

            const activity = service.getActivity()
            expect(activity.time).toBeGreaterThan(0)
            expect(activity.distance).toBeGreaterThan(0)
        })

        // Defense in depth: even if the routeType/skip guard above ever regresses again (as it
        // did in production), a null route reaching updateActivityState()'s route-update block
        // must not crash it - this pins down the getNextPosition() null-safety fix at the class
        // boundary, not just in route.unit.test.ts.
        test('a null route that still reaches the route-update block does not crash updateActivityState()',()=>{
            const logErrorSpy = jest.spyOn(service as any,'logError')

            service.init()
            service.start()

            const activity:any = service.getActivity()
            activity.routeType = 'GPX' // force entry into the route-update block despite no route
            const current = protectedMember(service,'current')
            current.route = null
            current.deviceData = {speed:36} // 10 m/s
            current.tsUpdate = Date.now()-1000

            ;(service as any).updateActivityState()

            expect(getNextPositionSpy).toHaveBeenCalled()
            expect(logErrorSpy).not.toHaveBeenCalled()
        })
    })

    // RideDisplayService.stop() calls getActivityRide().stop() without awaiting it, then
    // immediately calls cleanup() - which itself re-invoked stop()'s whole body again while the
    // first call was still mid-flight, so `delete this.activity` could run out from under a
    // concurrent read of this.activity.startPos (getTotalDistance/getTotalElevation).
    describe('stop / cleanup re-entrancy',()=>{
        let service:ActivityRideService
        const route  = createFromJson(sydney as unknown as RouteApiDetail)

        beforeEach( ()=>{
            service = new ActivityRideService()
        })

        afterEach( ()=>{
            resetSingleton(service)
            jest.resetAllMocks();
        })

        const setup = () => {
            const activity:Partial<ActivityDetails> = {id:'activity-1',startTime:'2020-01-01T00:00:00.000Z',startPos:0}
            mockServices(service,{route,startSettings:{startPos:0,realityFactor:100,type:'Route'},
                init:{ state:'active',tsStart:Date.now(), activity, observer: new Observer() }
            })
            ;(service as any).getRepo = jest.fn(()=>({
                getFilename: jest.fn(name=> `/tmp/${name}.json`),
                save: jest.fn( async () => {return})
            }))
            return activity
        }

        test('an unawaited stop() immediately followed by cleanup() does not crash and settles on a single consistent state',async ()=>{
            setup()
            const logError = jest.fn()
            ;(service as any).logError = logError

            // mirrors RideDisplayService.stop(): `this.getActivityRide().stop()` (unawaited) followed
            // synchronously by `this.getActivityRide().cleanup()`
            const stopPromise = service.stop()
            await service.cleanup()
            await stopPromise

            expect(logError).not.toHaveBeenCalled()
            expect(protectedMember(service,'activity')).toBeUndefined()
            expect(protectedMember(service,'observer')).toBeUndefined()
        })

        test('concurrent stop() calls share the same in-flight promise instead of re-running the teardown',async ()=>{
            setup()
            const saveOrder:Array<string> = []
            ;(service as any).getRepo = jest.fn(()=>({
                getFilename: jest.fn(name=> `/tmp/${name}.json`),
                save: jest.fn( () => new Promise<void>(resolve => {
                    saveOrder.push('save-start')
                    setTimeout( ()=> { saveOrder.push('save-done'); resolve() }, 10)
                }))
            }))

            await Promise.all([ service.stop(), service.stop() ])

            // a re-entrant stop() would have triggered _save() (and thus this sequence) twice
            expect(saveOrder).toEqual(['save-start','save-done'])
            expect(protectedMember(service,'state')).toBe('completed')
            expect(protectedMember(service,'observer')).toBeUndefined()
        })

        test('getTotalDistance()/getTotalElevation() tolerate a torn-down activity instead of throwing',()=>{
            setup()
            // a route must be present so the calls get past the `!route` guard and actually
            // exercise the `!this.activity` guard added for this fix
            ;(service as any).current.route = route
            delete (service as any).activity
            const logError = jest.fn()
            ;(service as any).logError = logError

            expect((service as any).getTotalDistance()).toBe(0)
            expect((service as any).getTotalElevation()).toBe(0)
            expect(logError).not.toHaveBeenCalled()
        })
    })

    describe('donation line',()=>{
        const DAY = 24*60*60*1000
        let service:ActivityRideService
        let settings: Record<string,number>
        let set: jest.Mock
        let logEvent: jest.Mock
        let repoActivities: Array<unknown>
        let platform: string|undefined

        const recent = (n:number) => Array.from({length:n},()=>({summary:{startTime:Date.now()-DAY, distance:5000}}))

        const checkLogs = () => logEvent.mock.calls.map(c=>c[0]).filter(e=>e.message==='donate check')

        beforeEach( ()=>{
            service = new ActivityRideService()
            settings = {}
            set = jest.fn((key:string,value:number)=>{ settings[key]=value })
            logEvent = jest.fn()
            repoActivities = recent(12)
            platform = 'linux'
            const s = service as any
            s.getUserSettings = jest.fn(()=>({
                getValue: jest.fn((key:string,def:unknown)=> settings[key]??def),
                get: jest.fn((_key:string,def:unknown)=>def),
                set
            }))
            s.getRepo = jest.fn(()=>({ getAll: jest.fn(()=>repoActivities) }))
            s.getRouteList = jest.fn(()=>({ getSelected: jest.fn(), getStartSettings: jest.fn() }))
            s.getUnitConverter = jest.fn(()=>({ getDefaultUnits: jest.fn().mockReturnValue({}) }))
            s.logEvent = logEvent
            s.activity = { time: 900, distance: 5000, logs:[] }
            s.isSaveDone = true
            ;(api.getBindings() as any).appInfo = { getOS: ()=>({platform}) }
        })

        afterEach( ()=>{
            resetSingleton(service)
            ;(api.getBindings() as any).reset?.()
            jest.restoreAllMocks()
        })

        const props = () => service.getActivitySummaryDisplayProperties()

        test('shown when all conditions are met',()=>{
            const p = props()
            expect(p.donation).toBeDefined()
            expect(p.donation.links.map(l=>l.id)).toEqual(['paypal','github-sponsors'])
            expect(p.donation.hideLabel).toBe('Hide')
            expect(p.showDonate).toBe(true)
            expect(settings['state.donateShown']).toBeDefined()
            expect(checkLogs()).toEqual([{message:'donate check', showDonate:true, mode:'direct', activities:12}])
            expect(logEvent).toHaveBeenCalledWith({message:'donate shown', mode:'direct', activities:12})
        })

        test('website mode (ios): never',()=>{
            platform = 'ios'
            const p = props()
            expect(p.donation).toBeUndefined()
            expect(p.showDonate).toBe(false)
            expect(checkLogs()).toEqual([{message:'donate check', showDonate:false, mode:'website', reason:'website-mode'}])
        })

        test('saving in progress: no donation, not decided, not logged',()=>{
            (service as any).isSaveDone = false
            expect(props().donation).toBeUndefined()
            expect(checkLogs()).toHaveLength(0)
            expect(set).not.toHaveBeenCalled()

            ;(service as any).isSaveDone = true
            expect(props().donation).toBeDefined()
        })

        test('hidden',()=>{
            settings['state.donateHidden'] = Date.now()-400*DAY
            expect(props().donation).toBeUndefined()
            expect(checkLogs()[0].reason).toBe('hidden')
        })

        test('clicked less than a year ago',()=>{
            settings['state.donateClicked'] = Date.now()-364*DAY
            expect(props().donation).toBeUndefined()
            expect(checkLogs()[0].reason).toBe('clicked')
        })

        test('clicked more than a year ago',()=>{
            settings['state.donateClicked'] = Date.now()-366*DAY
            expect(props().donation).toBeDefined()
        })

        test('shown 29 days ago: blocked',()=>{
            settings['state.donateShown'] = Date.now()-29*DAY
            expect(props().donation).toBeUndefined()
            expect(checkLogs()[0].reason).toBe('recently-shown')
        })

        test('shown 31 days ago: allowed',()=>{
            settings['state.donateShown'] = Date.now()-31*DAY
            expect(props().donation).toBeDefined()
        })

        test.each([
            ['too short in time', {time:599,distance:5000}],
            ['too short in distance', {time:900,distance:1999}],
        ])('short ride: %s',(_name,a)=>{
            (service as any).activity = {...a, logs:[]}
            expect(props().donation).toBeUndefined()
            expect(checkLogs()[0].reason).toBe('short-ride')
        })

        test('not enough rides in the last 12 months',()=>{
            repoActivities = [...recent(9), {summary:{startTime:Date.now()-400*DAY, distance:5000}}, {summary:{startTime:Date.now()-DAY, distance:1000}}]
            expect(props().donation).toBeUndefined()
            expect(checkLogs()[0]).toMatchObject({reason:'usage', activities:9})
        })

        test('is evaluated once per ride',()=>{
            props()
            props()
            props()
            expect(set.mock.calls.filter(c=>c[0]==='state.donateShown')).toHaveLength(1)
            expect(checkLogs()).toHaveLength(1)
        })

        test('hide removes the line and stores the timestamp',()=>{
            expect(props().donation).toBeDefined()
            service.onDonateHidden()
            const p = props()
            expect(p.donation).toBeUndefined()
            expect(p.showDonate).toBe(false)
            expect(typeof settings['state.donateHidden']).toBe('number')
            expect(logEvent).toHaveBeenCalledWith({message:'donate hidden', source:'summary'})
        })

        test('click logs the channel and keeps the line for this summary',()=>{
            props()
            service.onDonateClicked('github-sponsors')
            expect(settings['state.donateClicked']).toBeDefined()
            expect(logEvent).toHaveBeenCalledWith({message:'donate clicked', donationChannel:'github-sponsors', source:'summary'})
            expect(props().donation).toBeDefined()
        })

        test('decision is reset when a new ride starts',()=>{
            expect(props().donation).toBeDefined()
            expect(checkLogs()).toHaveLength(1)

            const s = service as any
            s.observer = {}
            s.state = 'idle'
            s.current = {}
            s._save = jest.fn().mockResolvedValue(undefined)
            s.startWorker = jest.fn()
            s.enableDeviceHealthCheck = jest.fn()
            s.emit = jest.fn()

            service.start()

            // the decision was reset, so it is evaluated again: the line was just shown, so it is now blocked
            expect(s.donateDecision).toBeUndefined()
            s.isSaveDone = true
            expect(props().donation).toBeUndefined()
            expect(checkLogs()).toHaveLength(2)
            expect(checkLogs()[1]).toMatchObject({reason:'recently-shown'})
        })
    })

    describe('storage is full',()=>{
        let service:ActivityRideService
        let save: jest.Mock

        beforeEach( ()=>{
            service = new ActivityRideService()
            save = jest.fn()
            const s = service as any
            s.getRepo = jest.fn(()=>({ save }))
            s.getUserSettings = jest.fn(()=>({ getValue: jest.fn((_k:string,def:unknown)=>def), get: jest.fn((_k:string,def:unknown)=>def), set: jest.fn() }))
            s.getRouteList = jest.fn(()=>({ getSelected: jest.fn(), getStartSettings: jest.fn() }))
            s.getUnitConverter = jest.fn(()=>({ getDefaultUnits: jest.fn().mockReturnValue({}) }))
            s._convertAndUpload = jest.fn().mockResolvedValue(true)
            s.logEvent = jest.fn()
            s.observer = new Observer()
            s.activity = { ...(troll as unknown as ActivityDetails), time: 900, distance: 5000, logs: [] }
            s.isSaveDone = false
        })

        afterEach( ()=>{
            resetSingleton(service)
            jest.restoreAllMocks()
        })

        test('autosave: reported once per ride, as information (not as error)',async ()=>{
            save.mockResolvedValue('storage-full')
            const onFull = jest.fn()
            ;(service as any).observer.on('storage-full', onFull)

            await (service as any)._save()
            await (service as any)._save()

            expect(onFull).toHaveBeenCalledTimes(1)
            const logged = ((service as any).logEvent as jest.Mock).mock.calls.map(c=>c[0])
            expect(logged).toContainEqual(expect.objectContaining({message:'save failed', reason:'storage full'}))
            expect(logged).not.toContainEqual(expect.objectContaining({message:'error'}))
        })

        test('autosave: other results are not reported',async ()=>{
            save.mockResolvedValue('failed')
            const onFull = jest.fn()
            ;(service as any).observer.on('storage-full', onFull)

            await (service as any)._save()

            expect(onFull).not.toHaveBeenCalled()
        })

        test('user save: stays unsaved, tells why and can be repeated once the cause is fixed',async ()=>{
            save.mockResolvedValue('storage-full')
            const onError = jest.fn()

            expect(service.getActivitySummaryDisplayProperties()).toMatchObject({showSave:true, isSaving:false, isSaved:false, canContinue:true})
            const observer = service.save()
            observer.on('save.error', onError)
            expect(service.getActivitySummaryDisplayProperties()).toMatchObject({showSave:true, isSaving:true, isSaved:false, canContinue:false})
            expect(await observer.wait()).toBe(false)

            expect(onError).toHaveBeenCalledWith('storage-full')
            const failed = service.getActivitySummaryDisplayProperties()
            expect(failed.saveError).toBe('storage-full')
            expect(failed).toMatchObject({showSave:true, isSaving:false, isSaved:false})

            await new Promise(resolve => setTimeout(resolve, 20))
            save.mockResolvedValue('saved')
            expect(await service.save().wait()).toBe(true)

            const saved = service.getActivitySummaryDisplayProperties()
            expect(saved.saveError).toBeUndefined()
            expect(saved).toMatchObject({showSave:false, isSaving:false, isSaved:true})
        })
    })

    describe('a saved ride ends',()=>{
        let service:ActivityRideService
        let save: jest.Mock
        let onSaved: jest.Mock
        let onResumed: jest.Mock

        const pedal = ()=> (service as any).onDeviceData({power:150, speed:30, cadence:90})

        beforeEach( ()=>{
            service = new ActivityRideService()
            save = jest.fn().mockResolvedValue('saved')
            onSaved = jest.fn()
            onResumed = jest.fn()
            const s = service as any
            s.getRepo = jest.fn(()=>({ save }))
            s._convertAndUpload = jest.fn().mockResolvedValue(true)
            s.updateActivityTime = jest.fn()
            s.logEvent = jest.fn()
            s.observer = new Observer()
            s.observer.on('saved', onSaved)
            s.observer.on('resumed', onResumed)
            s.activity = { ...(troll as unknown as ActivityDetails), logs: [] }
            s.current = { isAutoResume: true, deviceData: {} }
            s.state = 'paused'
            s.isSaveDone = false
            s.isSaving = false
        })

        afterEach( ()=>{
            (service as any).state = 'idle'
            resetSingleton(service)
            jest.restoreAllMocks()
        })

        test('pedalling resumes a ride that was not saved',()=>{
            pedal()
            expect(onResumed).toHaveBeenCalledTimes(1)
        })

        test.each([
            ['speed only, moving', {speed:8.8, heartrate:73}, true],
            ['speed only, not moving', {speed:0, heartrate:73}, false],
            ['speed and cadence, pedalling', {speed:8.8, cadence:47}, true],
            ['speed and cadence, rolling out', {speed:8.8, cadence:0}, false],
            ['speed and power, rolling out', {speed:8.8, power:0}, false],
            ['stale cadence, not moving', {speed:0, power:0, cadence:47}, false],
        ])('paused ride, device provides %s',(_title, data, resumed)=>{
            (service as any).onDeviceData(data)
            expect(onResumed).toHaveBeenCalledTimes(resumed ? 1 : 0)
        })

        test('after saving: reported as saved, neither pedalling nor the user can resume it',async ()=>{
            await service.save().wait()

            expect(onSaved).toHaveBeenCalledTimes(1)
            expect(service.canContinue()).toBe(false)

            pedal()
            service.resume('user')
            service.resume('system')
            expect(onResumed).not.toHaveBeenCalled()
            expect((service as any).state).toBe('paused')
        })

        test('pedalling does not resume the ride while it is being saved',async ()=>{
            const observer = service.save()
            pedal()
            expect(onResumed).not.toHaveBeenCalled()
            await observer.wait()
        })

        test('a failed upload does not matter: the ride is saved',async ()=>{
            (service as any)._convertAndUpload.mockResolvedValue(false)
            await service.save().wait()
            expect(onSaved).toHaveBeenCalledTimes(1)
            expect(service.canContinue()).toBe(false)
        })

        test('a failed save: the ride goes on',async ()=>{
            save.mockResolvedValue('storage-full')
            await service.save().wait()

            expect(onSaved).not.toHaveBeenCalled()
            expect(service.canContinue()).toBe(true)
            pedal()
            expect(onResumed).toHaveBeenCalledTimes(1)
        })

        test('leaves the group ride as soon as the ride is stored, without waiting for the upload',async ()=>{
            let finish: (success:boolean)=>void
            ;(service as any)._convertAndUpload.mockReturnValue(new Promise<boolean>(resolve => {finish = resolve}))

            const observer = service.save()
            await new Promise(resolve => setTimeout(resolve, 20))
            expect(onSaved).toHaveBeenCalledTimes(1)
            expect(service.getSaveState()).toBe('saving')

            finish(true)
            await observer.wait()
            expect(onSaved).toHaveBeenCalledTimes(1)
            expect(service.getSaveState()).toBe('saved')
        })

        test('pedalling does not start a ride that is being saved',async ()=>{
            const s = service as any
            s.state = 'ininitalized'
            s.start = jest.fn()
            const observer = service.save()
            pedal()
            expect(s.start).not.toHaveBeenCalled()
            await observer.wait()
        })

        describe('slow upload',()=>{
            let finish: ()=>void
            let get: jest.Mock

            beforeEach( ()=>{
                jest.useFakeTimers()
                get = jest.fn().mockReturnValue({})
                const s = service as any
                s.getRepo = jest.fn(()=>({ save, get }))
                s.getActivityUploadFactory = jest.fn(()=>({ upload: jest.fn((activity:ActivityDetails)=> new Promise<void>( resolve => {
                    finish = ()=>{
                        activity.links = {strava:{activity_id:'1',url:'x'}} as unknown as ActivityDetails['links']
                        resolve()
                    }
                }))}))
            })

            afterEach( ()=>{
                jest.useRealTimers()
            })

            test('a fast upload is waited for and not stored again',async ()=>{
                const result = (service as any).upload('tcx')
                await jest.advanceTimersByTimeAsync(9000)
                finish()
                expect(await result).toBe(true)
                expect(save).not.toHaveBeenCalled()
                expect(jest.getTimerCount()).toBe(0)
            })

            test('after 10s it is not waited for anymore, its links are stored once it has finished',async ()=>{
                const activity = (service as any).activity
                const result = (service as any).upload('tcx')
                await jest.advanceTimersByTimeAsync(10000)
                expect(await result).toBe(false)

                // the rider has started the next ride
                ;(service as any).activity = { id:'next', logs:[] }
                finish()
                await jest.advanceTimersByTimeAsync(0)
                expect(save).toHaveBeenCalledTimes(1)
                expect(save.mock.calls[0][0].details).toBe(activity)
                expect(save.mock.calls[0][0].details.links.strava.activity_id).toBe('1')
            })

            test('a ride that was deleted in the meantime is not stored again',async ()=>{
                const result = (service as any).upload('tcx')
                await jest.advanceTimersByTimeAsync(10000)
                await result
                get.mockReturnValue(undefined)
                finish()
                await jest.advanceTimersByTimeAsync(0)
                expect(save).not.toHaveBeenCalled()
            })
        })

        test('save state: unsaved, saving, saved',async ()=>{
            expect(service.getSaveState()).toBe('unsaved')
            const observer = service.save()
            expect(service.getSaveState()).toBe('saving')
            await observer.wait()
            expect(service.getSaveState()).toBe('saved')
        })

        test('the running save is only available while the activity is being saved',async ()=>{
            expect(service.getSaveObserver()).toBeUndefined()
            const observer = service.save()
            expect(service.getSaveObserver()).toBe(observer)
            await observer.wait()
            expect(service.getSaveObserver()).toBeUndefined()
        })

        test('ride deleted during the conversion: no upload, the next ride can be saved',async ()=>{
            const s = service as any
            const ride = s.activity
            delete s._convertAndUpload     // use the real method
            s.convert = jest.fn(async ()=>{ delete s.activity; return true })
            s.upload = jest.fn().mockResolvedValue(true)
            const first = service.save()
            expect(await first.wait()).toBe(false)
            expect(s.upload).not.toHaveBeenCalled()

            s.activity = ride
            s.convert = jest.fn().mockResolvedValue(true)
            const second = service.save()
            expect(second).not.toBe(first)
            expect(await second.wait()).toBe(true)
            expect(s.upload).toHaveBeenCalledTimes(1)
        })

        test('a save that failed unexpectedly can be repeated',async ()=>{
            const s = service as any
            s._convertAndUpload = jest.fn().mockRejectedValueOnce(new Error('XXX')).mockResolvedValue(true)
            const first = service.save()
            expect(await first.wait()).toBe(false)
            expect(service.save()).not.toBe(first)
        })

        test('the next ride starts unsaved, already before the rider pedals',async ()=>{
            await service.save().wait()
            await service.stop()
            expect(service.canContinue()).toBe(true)

            const s = service as any
            s.createActivity = jest.fn().mockReturnValue({logs:[]})
            s.getDeviceRide = jest.fn().mockReturnValue({on:jest.fn(), off:jest.fn()})
            service.init()

            expect(s.state).toBe('ininitalized')
            expect(service.getSaveState()).toBe('unsaved')
            expect(service.canContinue()).toBe(true)
        })

        test('a save that ends after the next ride was started does not end the next ride',async ()=>{
            const s = service as any
            const onNextSaved = jest.fn()
            const observer = service.save()
            s.activity = { ...(troll as unknown as ActivityDetails), logs: [] }
            s.observer = new Observer()
            s.observer.on('saved', onNextSaved)
            await observer.wait()

            expect(onNextSaved).not.toHaveBeenCalled()
            expect(onSaved).not.toHaveBeenCalled()
            expect(service.canContinue()).toBe(true)
        })
    })

})
