import { Inject } from '../../../base/decorators'
import {KomootSyncProvider} from './provider'
import tours from '../../../../__tests__/data/apps/komoot/tour_planned.json'
import coordinates from '../../../../__tests__/data/apps/komoot/coordinates.json'
import { RouteInfo } from '../../base/types'
import { UserSettingsService } from '../../../settings'
import { Route } from '../../base/model/route'
import { KomootApi } from '../../../apps/base/api'



describe( 'Komoot Route Sync Provider ',()=>{ 

    let syncProvider: KomootSyncProvider
    let userSettingsSet = jest.fn()
    const getIsoFromLatLng = jest.fn().mockResolvedValue('DE')

    const UserSettingsMock = (initialized:boolean, data):Partial<UserSettingsService>=>({
        isInitialized: initialized,
        get: jest.fn( (key,defValue) => data?.[key]??defValue),
        set: userSettingsSet
    })

    const setupMocks = (sp, mocks:Record<string,any>, props:{userSettings?,enabled?,routes?}={}) => {
       
        Object.keys(mocks).forEach( key => {
            if (key!=='api')
                sp[key] = mocks[key]
        })    

        Inject('Countries', {getIsoFromLatLng})
        Inject('UserSettings', UserSettingsMock(props.userSettings!==undefined, props.userSettings))
        Inject('AppsService',{
            isEnabled: jest.fn().mockReturnValue( props.enabled??true)
        })
        Inject('RouteListService',{
            getAllAppRoutes: jest.fn().mockReturnValue( props?.routes??[])
        })

        if (mocks.api) {
            sp.getApi = jest.fn().mockReturnValue(mocks.api)
        }
        if (mocks.connection) {
            sp.getConnection = jest.fn().mockReturnValue(mocks.connection)
        }
    }

    const cleanupMocks = ()=>{
        Inject('Countries', null)
        Inject('UserSettings', null)
        Inject('AppsService',null)    
        Inject('RouteListService',null)  
    
        jest.clearAllMocks()  
    }

    describe('sync',()=>{

        beforeEach( ()=> {
            syncProvider = new KomootSyncProvider()
        })

        afterEach( ()=>{
            cleanupMocks()
        })


        test('successfull intiial load',async ()=>{
            
            setupMocks(syncProvider, {
                    api: {
                        getTourPage: jest.fn()
                            .mockResolvedValueOnce({tours, received:tours.length})
                            .mockResolvedValueOnce({tours:[], received:0}),
                        getTourCoordinates: jest.fn().mockResolvedValue(coordinates),
                        isAuthenticated: jest.fn().mockReturnValue(true)
                    },
                    connection: {
                        isConnected:jest.fn().mockReturnValue(true),
                        getAppKey:jest.fn().mockReturnValue('komoot')
                    }                
                }
            )

            const res = await new Promise(done=> {
                let routes:Array<RouteInfo> = []
                const observer = syncProvider.sync()
                observer.on('added', (route=>routes.push(...route)))
                observer.on('done',()=>done(routes))
            }) 

            expect(res).toHaveLength(41)            
            expect(userSettingsSet).toHaveBeenCalledWith('apps.komoot.lastSync',expect.any(Number))
        })


        test('continues after a page without any matching tour',async ()=>{
            const created = new Date(Date.now()-60000).toISOString()
            const tour = (id:number,sport:string) => ({id, sport, name:`Tour ${id}`, date:created, changed_at:created})
            const page = (items:Array<unknown>) => ({status:200, data:{_embedded:{tours:items}}})

            const api = new KomootApi()
            api.setAuth({username:'user',password:'password',userid:'1'})
            const get = jest.fn()
                .mockResolvedValueOnce(page([tour(1,'mtb')]))
                .mockResolvedValueOnce(page([tour(2,'racebike')]))
                .mockResolvedValueOnce(page([]))
            api['get'] = get

            setupMocks(syncProvider, {
                    api,
                    connection: {
                        isConnected:jest.fn().mockReturnValue(true),
                        getAppKey:jest.fn().mockReturnValue('komoot')
                    }
                }
            )

            const res = await new Promise(done=> {
                const routes:Array<RouteInfo> = []
                const observer = syncProvider.sync()
                observer.on('added', (route=>routes.push(...route)))
                observer.on('done',()=>done(routes))
            })

            expect(res).toEqual([expect.objectContaining({id:'komoot:2'})])
            expect(get).toHaveBeenCalledTimes(3)
        })


        test('disabled',async ()=>{
            
            setupMocks(syncProvider, {
                    api: {
                        getTourPage: jest.fn()
                            .mockResolvedValueOnce({tours, received:tours.length})
                            .mockResolvedValueOnce({tours:[], received:0}),
                        getTourCoordinates: jest.fn().mockResolvedValue(coordinates),
                        isAuthenticated: jest.fn().mockReturnValue(true)
                    },
                    connection: {
                        isConnected:jest.fn().mockReturnValue(true),
                        getAppKey:jest.fn().mockReturnValue('komoot')
                    }                
                }, {enabled:false}
            )

            const res = await new Promise(done=> {
                let routes:Array<RouteInfo> = []
                const observer = syncProvider.sync()
                observer.on('added', (route=>routes.push(...route)))
                observer.on('done',()=>done(routes))
            }) 

            expect(res).toHaveLength(0)            
            expect(userSettingsSet).not.toHaveBeenCalledWith('apps.komoot.lastSync',expect.any(Number))
        })


    })

    describe('loadDetails',()=>{

        beforeEach( ()=> {
            syncProvider = new KomootSyncProvider()
        })

        test('successfull intiial load',async ()=>{
            setupMocks(syncProvider, {
                    api: {
                        getTourPage: jest.fn()
                            .mockResolvedValueOnce({tours, received:tours.length})
                            .mockResolvedValueOnce({tours:[], received:0}),
                        getTourCoordinates: jest.fn().mockResolvedValue(coordinates),
                        isAuthenticated: jest.fn().mockReturnValue(true)
                    },
                    connection: {
                        isConnected:jest.fn().mockReturnValue(true),
                        getAppKey:jest.fn().mockReturnValue('komoot')
                    }                

                } 
                
            )
      

            const route = new Route( { id: 'komoot:1868570044', title:'test',hasGpx:true} )

            const res = await syncProvider.loadDetails(route)
            
            const details = {...res.details}
            delete details.points

            const description = {...res.description}
            delete description.points


            expect(details).toMatchSnapshot()
            expect(description).toMatchSnapshot()
            expect(res.details.points).toMatchSnapshot()
            expect(getIsoFromLatLng).toHaveBeenCalledTimes(1)
            


        })


    })

})