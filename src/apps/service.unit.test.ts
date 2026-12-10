import { EventEmitter } from 'node:events'
import { IActivityUpload } from "../activities/upload"
import { AppsService, useAppsService } from "./service"

const OC = (x) => expect.objectContaining(x)

describe ('AppService',()=>{


    const mock = (connected:boolean):Partial<IActivityUpload>  =>  ({
        isConnected: jest.fn().mockReturnValue(connected),
    })

    const connectedApp = mock(true)
    const notConnectedApp = mock(false)

    describe('getApps',()=>{
        test('lists key and display name of every app',()=>{
            const service = useAppsService()
            service.inject('UserSettings', { isInitialized: false, getValue: jest.fn() })
            try {
                const apps = service.getApps()
                expect(apps).toEqual(expect.arrayContaining([{key:'strava',name:'Strava'},{key:'intervals',name:'Intervals.icu'}]))
                expect(Object.keys(apps[0]).sort()).toEqual(['key','name'])
            }
            finally {
                service.inject('UserSettings',null)
            }
        })
    })

    describe('getConnectedServices',()=>{

        let service:AppsService

        describe('ActivityUpload',()=>{
            service = useAppsService()

            const setupMocks = ( mockDef:Record<string, Partial<IActivityUpload>>)=>{

                service.inject('ActivityUploadFactory', {
                    get:jest.fn( (service:string) => mockDef[service]),
                    isUploadEnabled:jest.fn( (service:string) => mockDef[service]?.isConnected())
                })
    
            }
    
            const cleanupMocks  = ()=>{
                service.inject('ActivityUploadFactory',null)
            }
    
            afterEach(()=>{
                cleanupMocks()  
            })
    
            
            test('all connected',()=>{
                setupMocks( {strava:connectedApp, intervals:connectedApp,trainingpeaks:connectedApp})
    
                const res = service.getConnectedServices('ActivityUpload')
                expect(res).toEqual([
                    OC({name:'Intervals.icu', key:'intervals'}),
                    OC({name:'Strava', key:'strava'}),
                    OC({name:'TrainingPeaks', key:'trainingpeaks'})
                ])
            })
    
    
            test('partially connected', () =>{
    
                setupMocks( {strava:notConnectedApp, intervals:connectedApp})
    
                const res = service.getConnectedServices('ActivityUpload')
                expect(res).toEqual([OC({name:'Intervals.icu', key:'intervals'})])
    
    
            })
            test('none connected',()=>{
                setupMocks( {strava:notConnectedApp, velohero:notConnectedApp})
    
                const res = service.getConnectedServices('ActivityUpload')
                expect(res).toEqual([])
    
            })

        })

        test('other operations',()=>{
            service = useAppsService()
            
            const res = service.getConnectedServices('WorkoutUpload')
            expect(res).toEqual([])
            
        })


    })

    describe('TrainerDay (always registered)',()=>{
        let service:AppsService

        beforeEach(()=>{
            service = new AppsService()
        })

        afterEach(()=>{
            service.inject('UserSettings',null)
            service.reset()
        })

        test('the app is known without opening the settings and without any user setting',()=>{
            service.inject('UserSettings', { isInitialized: false, getValue: jest.fn() })

            expect(service.getName('trainerday')).toBe('TrainerDay')
            expect(service.getKey('TrainerDay')).toBe('trainerday')
            expect(service.isConnected('trainerday')).toBe(false)
        })

        test('the app is part of the apps settings',()=>{
            service.inject('UserSettings', { isInitialized: true, getValue: jest.fn( (_key:string, defValue:unknown) => defValue) })

            expect(service.openSettings()).toContainEqual({name:'TrainerDay', key:'trainerday', isConnected:false})
        })
    })

    describe('RideWithGPS (always registered)',()=>{
        let service:AppsService

        beforeEach(()=>{
            service = new AppsService()
            service.inject('UserSettings', { isInitialized: false, getValue: jest.fn() })
        })

        afterEach(()=>{
            service.inject('UserSettings',null)
            service.reset()
        })

        // regression: a connection that was removed because its token was rejected was not reported to the UI
        test('an authentication failure of the connection is reported as disconnected',()=>{
            const onDisconnected = jest.fn()
            service.on('disconnected', onDisconnected)

            const connection = service['getAppConnection']('ridewithgps') as unknown as EventEmitter
            connection.emit('auth.failed')

            expect(onDisconnected).toHaveBeenCalledWith('ridewithgps')
            expect(onDisconnected).toHaveBeenCalledTimes(1)
        })

        test('the app is known and supports upload and route download',()=>{
            expect(service.getName('ridewithgps')).toBe('RideWithGPS')
            expect(service.getKey('RideWithGPS')).toBe('ridewithgps')
            expect(service.getAvailableServices('ActivityUpload')).toContain('ridewithgps')
            expect(service.getAvailableServices('RouteDownload')).toContain('ridewithgps')
            expect(service.getAvailableServices('WorkoutDownload')).not.toContain('ridewithgps')
        })
    })

    describe('TrainingPeaks (always registered)',()=>{
        let service:AppsService

        beforeEach(()=>{
            service = new AppsService()
            service.inject('UserSettings', { isInitialized: false, getValue: jest.fn() })
        })

        afterEach(()=>{
            service.inject('UserSettings',null)
            service.reset()
        })

        // regression: a connection that was removed because its token was rejected was not reported to the UI
        test('an authentication failure of the connection is reported as disconnected',()=>{
            const onDisconnected = jest.fn()
            service.on('disconnected', onDisconnected)

            const connection = service['getAppConnection']('trainingpeaks') as unknown as EventEmitter
            connection.emit('auth.failed')

            expect(onDisconnected).toHaveBeenCalledWith('trainingpeaks')
            expect(onDisconnected).toHaveBeenCalledTimes(1)
        })

        test('the app is known and supports upload and route download',()=>{
            expect(service.getName('trainingpeaks')).toBe('TrainingPeaks')
            expect(service.getKey('TrainingPeaks')).toBe('trainingpeaks')
            expect(service.getAvailableServices('ActivityUpload')).toContain('trainingpeaks')
            expect(service.getAvailableServices('RouteDownload')).not.toContain('trainingpeaks')
            expect(service.getAvailableServices('WorkoutDownload')).toContain('trainingpeaks')
        })

    })

})
