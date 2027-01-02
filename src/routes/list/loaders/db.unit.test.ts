
import { getBindings, JsonRepository } from '../../../api';
import type { AppChannel, IAppInfo } from '../../../api/appInfo';
import { Countries } from '../../../i18n/countries';
import { Route } from "../../base/model/route";
import { RoutesDbLoader } from './db';
import { RouteInfo } from '../../base/types';
import { RoutesLegacyDbLoader } from './LegacyDB';
import { JSONObject } from '../../../utils/xml';
import { waitNextTick } from '../../../utils';
import clone from '../../../utils/clone';

import routesData from '../../../../__tests__/data/db/routes.json';
import videosData from '../../../../__tests__/data/db/videos.json';
import sydney from '../../../../__tests__/data/routes/sydney.json'
import holzweiler from '../../../../__tests__/data/rlv/holzweiler.json'
import valdrome from '../../../../__tests__/data/rlv/valdrome.json'
import repoData from '../../../../__tests__/data/db/db.json'

class MockRepository extends JsonRepository {
    static create(repoName:string):JsonRepository {
        return super.create(repoName)
    }
    static reset() {
        JsonRepository._instances = {}
        
    }
}

let videosRepo:MockRepository
let routesRepo:MockRepository

const setSingleRouteMockRepo = (id:string, t:'video'|'gpx' = 'gpx', legacy:boolean=false) => {

    videosRepo = MockRepository.create('videos');
    routesRepo = MockRepository.create('routes');

    const countries = new Countries();
    countries.getIsoFromLatLng = jest.fn().mockResolvedValue('AU');
    const type = t||'gpx'

    videosRepo['id'] = `${type}-${id}`
    routesRepo['id'] = `${type}-${id}`

    routesRepo.write = jest.fn();
    videosRepo.read = jest.fn(async (file) => {
        if (file === 'routes') {
            const route = type==='video' ? videosData.find(r => r.id === id) : undefined;
            return [route] as unknown as JSONObject;
        }
        if (file === id && !legacy)
            return clone(holzweiler) as JSONObject;
        if (file === id && legacy)
            return clone(valdrome) as unknown as JSONObject

        return null as unknown as JSONObject;

    });

    routesRepo.read = jest.fn(async (file) => {
        if (file === 'db') {
            if (legacy) return null as unknown as JSONObject;

            const route = repoData.find(r => r.id === id);
            return [route] as unknown as JSONObject;
        }


        if (file === 'routes') {            
            const route = type==='gpx' ? routesData.find(r => r.id === id) : undefined;
            return [route] as unknown as JSONObject;
        }
        if (file === id)
            return sydney;

        return null as unknown as JSONObject;
    });

}

const setupMockRepo = (data=repoData) => {

    videosRepo = MockRepository.create('videos');
    routesRepo = MockRepository.create('routes');

    const countries = new Countries();
    countries.getIsoFromLatLng = jest.fn().mockResolvedValue('AU');

    videosRepo.read = jest.fn(async (file) => {
        if (file === 'routes') {
            return videosData as unknown as JSONObject;
        }
        return holzweiler as JSONObject;
    });

    routesRepo.read = jest.fn(async (file) => {
        if (file === 'db') {
            return data as unknown as JSONObject;
        }


        if (file === 'routes') {            
            return null as unknown as JSONObject;
        }
        return sydney as unknown as JSONObject;
    });

    routesRepo.write = jest.fn()
    routesRepo.delete = jest.fn()

    videosRepo.write = jest.fn()
    videosRepo.delete = jest.fn()

}

const run = async (loader,routes)=>{
    await new Promise(done => {

        const observer = loader.load()
        
        observer
            .on('route.added', route => { 
                routes.push(route); 
            })
            .on('route.updated', route => {
                const idx = routes.findIndex(r=>r.description.id===route.description.id)
                if (idx==-1)
                    routes.push(route)
                routes[idx] = route
            })
            .on('done', () => {                 
                waitNextTick().then( ()=>{
                    observer.stop()
                    done(routes)
                })
            });           
    });
}




describe('RoutesDbLoader',()=>{
    describe('load',()=>{

  
        let loader:RoutesDbLoader;
        let loaderObj 
        let legacy;
        beforeEach( ()=>{
            loader = loaderObj = new RoutesDbLoader()                    
            legacy = new RoutesLegacyDbLoader()
            
        })

        afterEach( ()=>{
            // cleanup Singletons
            loaderObj.reset()            
            legacy.reset()
            MockRepository.reset()
        })

        test('GPX File from Legacy',async ()=>{
            
            
            const routes:Array<Route> = []
            await setSingleRouteMockRepo('5c7a6ae31b1bef04c5854cb3','gpx',true);            
            await run(loader,routes)

            expect(routes.length).toBe(1)
            
            const descr = routes[0].description
            expect(descr.country).toBe('AU')
            expect(descr.isLoop).toBe(true)
            expect(descr.isLocal).toBe(false)
            
            
        })



        test('GPX File from DB',async ()=>{
            const routes:Array<Route> = []

            await setSingleRouteMockRepo('5c7a6ae31b1bef04c5854cb3');            
            await run(loader,routes)
            expect(routes.length).toBe(1)
            
            const descr = routes[0].description
            expect(descr.country).toBe('AU')
            expect(descr.isLoop).toBe(true)
            expect(descr.isLocal).toBe(false)

            expect(routes[0].description.tsImported).toBeDefined()
            delete routes[0].description.tsImported
            expect(routes[0].details).not.toBeDefined()
            expect(routes[0]).toMatchSnapshot()

            loaderObj = {...loader}
            expect(loaderObj['loadObserver'] ).toBeUndefined()

        })

        test('Local GPX File from DB',async ()=>{
            const routes:Array<Route> = []

            await setSingleRouteMockRepo('9b779bbc-7a20-44f9-b490-76eecac34ee9');            
            await run(loader,routes)
            expect(routes.length).toBe(1)
            
            const descr = routes[0].description
            expect(descr.country).toBe('ES')
            
            expect(descr.isLocal).toBe(true)
            //expect(routes[0]).toMatchSnapshot()            
        })

        test('Local Video File from DB',async ()=>{
            const routes:Array<Route> = []

            const id = '021dd6dd-c08b-431f-a888-2cd3183b1911'
            const before = {...repoData.find( d=>d.id===id)} as RouteInfo

            await setSingleRouteMockRepo(id,'video');            
            await run(loader,routes)

            expect(routes.length).toBe(1)
            
            const descr = routes[0].description
            expect(descr.points).not.toBeDefined()

            if (!before.points)
                delete descr.points
            
            expect(routes[0].description).toMatchObject(before)            
        })

        test('Video File from Legacy',async ()=>{
            const routes:Array<Route> = []

            
            const id = 'a07c62c0-61a0-4f81-b55f-e743b9245006'
            const before = {...repoData.find( d=>d.id===id)} as RouteInfo
            delete before.previewUrl

            await setSingleRouteMockRepo(id,'video',true);            
            await run(loader,routes)

            expect(routes.length).toBe(1)
            
            const descr = routes[0].description
            expect(descr.points).toBeDefined()
            expect(descr.legacyId).toBeDefined()



            if (!before.points)
                delete descr.points
            descr['routeId'] = descr.id
            descr.id = descr.legacyId
            delete descr.legacyId
            
            expect(routes[0].description).toMatchObject({...before,isLoop:true,next:'3aefb91a-be3e-42c1-b7cb-47bc80bebce5'})            
        })


        test('Downloadable Video File from DB',async ()=>{
            const routes:Array<Route> = []

            const id = '8ec98050-9bee-4e76-9a9f-e0c2ab1756f3'

            await setSingleRouteMockRepo(id,'video');            
            await run(loader,routes)

            expect(routes.length).toBe(1)
            
            const descr = routes[0].description
            expect(descr.points).not.toBeDefined()

          
        })

        test('repo with gpx and videos',async ()=>{
            // disable verification of descr vs. details - as MockData does not fit to descriptions in this test data se
            // verification would lead to additional saves
            loaderObj.verifyVideoUrl = jest.fn().mockReturnValue(false)
            loaderObj.verifyRouteHash = jest.fn().mockReturnValue(false)

            const routes:Array<Route> = []

            const write = loaderObj.write = jest.fn( ()=>{ 
                // do nothing
            })
            loaderObj.writeDetails = jest.fn()

            const save = jest.spyOn(loader,'save')
            setupMockRepo()
            await run(loader,routes)
            expect(routes.length).toBe(34)
            expect(write).toHaveBeenCalledTimes(1)
            expect(save).toHaveBeenCalledTimes(0)
        })



    })

    describe('verifyVideoUrl',()=>{

        let loader:RoutesDbLoader;
        let loaderObj

        beforeEach( ()=>{
            loader = loaderObj = new RoutesDbLoader()
        })

        afterEach( ()=>{
            loaderObj.reset()
        })

        const buildVideoRoute = (videoUrl:string, descrOverrides:Partial<RouteInfo> = {}):Route => {
            const description = {
                id:'test-route',
                title:'Test Route',
                hasVideo:true,
                videoUrl,
                isDownloaded:true,
                isLocal:false,
                ...descrOverrides
            } as unknown as RouteInfo

            const details = { video: { url: videoUrl } } as unknown as Route['details']

            return new Route(description, details)
        }

        test('normalizes an already-persisted malformed (4-slash) video URL and reports updated',()=>{
            const malformed = 'video:////storage/emulated/0/Android/data/com.incyclist.app/files/videos/FR_Galibier_Demo.mp4'
            const route = buildVideoRoute(malformed)

            const updated = loaderObj['verifyVideoUrl'](route)

            expect(updated).toBe(true)
            expect(route.details.video.url).toBe('video:///storage/emulated/0/Android/data/com.incyclist.app/files/videos/FR_Galibier_Demo.mp4')
            expect(route.description.videoUrl).toBe(route.details.video.url)
        })

        test('is a no-op for an already well-formed (3-slash) video URL',()=>{
            const wellFormed = 'video:///storage/emulated/0/Android/data/com.incyclist.app/files/videos/FR_Galibier_Demo.mp4'
            const route = buildVideoRoute(wellFormed)

            const updated = loaderObj['verifyVideoUrl'](route)

            expect(updated).toBeFalsy()
            expect(route.details.video.url).toBe(wellFormed)
            expect(route.description.videoUrl).toBe(wellFormed)
        })

    })

    describe( 'save',()=>{

        let loader:RoutesDbLoader;
        let loaderObj 
        let routes:Array<Route> 
        beforeEach( async ()=>{
            loader = loaderObj = new RoutesDbLoader()                    
            routes= []

            const data = clone(repoData)
            setupMockRepo(data)

            await run(loader,routes)

            jest.clearAllMocks()
            
        })

        afterEach( ()=>{
            // cleanup Singletons
            loaderObj.reset()            
            MockRepository.reset()
        })

        test('modifying content will update the repo',async ()=>{
            // modify route
            const dlRoute:Route = routes.find( r=>r.description.requiresDownload) as Route

            dlRoute.description.isDownloaded = true
            const write = loaderObj.write= jest.fn()

            await loader.save( dlRoute, false)
            expect(write).toHaveBeenCalledTimes(1)

            // no change: subsequent save() will not update repo
            await loader.save( dlRoute, false)
            expect(write).toHaveBeenCalledTimes(1)

            // next change: subsequent save() does update repo again
            dlRoute.description.isDownloaded = false
            await loader.save( dlRoute, false)
            expect(write).toHaveBeenCalledTimes(2)

        })

        // A download completion saves the route twice in the same tick (original video URL first,
        // then the downloaded state). The second change arrives while the first repo write is in
        // flight and must still make it to disk, otherwise the download is forgotten on restart.
        test('a change made while a repo write is in flight is persisted',async ()=>{
            const dlRoute:Route = routes.find( r=>r.description.requiresDownload) as Route

            loaderObj.tsLastWrite = undefined
            loaderObj.isDirty = false
            routesRepo.write = jest.fn( async ()=> { await new Promise( done=>setTimeout(done,20)); return true })

            dlRoute.description.originalVideoUrl = dlRoute.description.videoUrl
            const first = loader.save( dlRoute, false)

            dlRoute.description.isDownloaded = true
            dlRoute.description.videoUrl = 'file:///videos/downloaded.mp4'
            const second = loader.save( dlRoute, false)

            await Promise.all([first,second])
            await new Promise( done=>setTimeout(done,1300))

            const writes = (routesRepo.write as jest.Mock).mock.calls.filter( c=>c[0]==='db')
            const last = writes[writes.length-1][1] as unknown as Array<RouteInfo>
            const persisted = last.find( d=>d.id===dlRoute.description.id)

            expect(persisted?.isDownloaded).toBe(true)
            expect(persisted?.videoUrl).toBe('file:///videos/downloaded.mp4')
        })

    })

    describe( 'delete',()=>{

        let loader:RoutesDbLoader;
        let loaderObj 
        let routes:Array<Route> 
        beforeEach( async ()=>{
            loader = loaderObj = new RoutesDbLoader()                    
            routes= []

            const data = clone(repoData)
            setupMockRepo(data)

            await run(loader,routes)

            jest.clearAllMocks()
            if (loaderObj.saveObserver)
                    loaderObj.saveObserver.stop()
            delete loaderObj.saveObserver
            
        })

        afterEach( ()=>{
            // cleanup Singletons
            loaderObj.reset()            
            MockRepository.reset()
        })

        test('delete video',async ()=>{
            // modify route
            const route = routes.find( r=>r.description.hasVideo) as Route

            await loader.delete( route)
            
            expect(routesRepo.write).toHaveBeenCalledTimes(1)   // update routes DB

            expect(videosRepo.write).toHaveBeenCalledTimes(0)   // nothing to save
            expect(videosRepo.delete).toHaveBeenCalledTimes(1)  // route has been deleted in details DB
            expect(routesRepo.delete).toHaveBeenCalledTimes(0)  // nothing to do here

        })

        test('delete GPX',async ()=>{
            // modify route
            const route = routes.find( r=>!r.description.hasVideo) as Route

            await loader.delete( route)
            
            expect(routesRepo.write).toHaveBeenCalledTimes(1)   // update routes DB

            expect(routesRepo.delete).toHaveBeenCalledTimes(1)  // route has been deleted in details DB
            expect(videosRepo.delete).toHaveBeenCalledTimes(0)  // nothing to do here

        })

    })

    describe('getDetails',()=>{

        let loader:RoutesDbLoader;
        let loaderObj 
        let legacy;
        let route
        let log

        const expectLog  = (message,reason,additional={}) => {
            expect(log).toHaveBeenCalledWith(expect.objectContaining({message, reason, ...additional}))
        }

        beforeEach( ()=>{            
            loader = loaderObj = new RoutesDbLoader()                    
            legacy = new RoutesLegacyDbLoader()

            const data = clone(repoData)            
            setupMockRepo(data)

            const routeInfo = data[19]
            route = new Route(routeInfo) // Holzweiler
            loader.getDescription = jest.fn().mockReturnValue(route)

            loaderObj.logger.logEvent = log = jest.fn()

            
        })

        afterEach( ()=>{
            // cleanup Singletons
            loaderObj.reset()            
            legacy.reset()
            MockRepository.reset()
        })

        test('no legacy: data available',async ()=>{
            videosRepo.read = jest.fn().mockResolvedValue(holzweiler)
            const details = await loader.getDetails(route.description.id)
            expect(details).toBeDefined()
            expect(route.description.originalName).toBe('DE_Holzweiler-Keyenberg')
            expect(route.details).not.toBeDefined()

        })
        test('no legacy: no data available',async ()=>{
            videosRepo.read = jest.fn().mockResolvedValue(null)
            const details = await loader.getDetails(route.description.id)
            expect(details).toBeUndefined()
            expectLog('could not load route details','no data received')
        })
        test('no legacy: error when trying to load from repo',async ()=>{
            videosRepo.read = jest.fn().mockRejectedValue(new Error('some error'))
            const details = await loader.getDetails(route.description.id)
            expect(details).toBeUndefined()
            expectLog('could not load route details','some error')
        })

        test('legacy: data available',async ()=>{
            videosRepo.read = jest.fn().mockResolvedValue(holzweiler)
            route.description.legacyId = 'legacy-123'

            const details = await loader.getDetails(route.description.id)
            expect(videosRepo.read).toHaveBeenCalledWith('legacy-123')
            expect(videosRepo.read).not.toHaveBeenCalledWith(route.description.id)

            expect(details).toBeDefined()
            expect(route.description.originalName).toBe('DE_Holzweiler-Keyenberg')
            expect(route.details).not.toBeDefined()
        })

        test('legacy: no legacy data available, but real details available',async ()=>{
            videosRepo.read = jest.fn(  async (id:string) => {
                if (id==='legacy-123') return null as unknown as JSONObject
                return holzweiler as JSONObject
            })
            route.description.legacyId = 'legacy-123'
            const details = await loader.getDetails(route.description.id)
            expect(videosRepo.read).toHaveBeenCalledWith('legacy-123')
            expect(videosRepo.read).toHaveBeenCalledWith(route.description.id)

            expect(details).toBeDefined()
            expect(route.description.originalName).toBe('DE_Holzweiler-Keyenberg')
            expect(route.details).not.toBeDefined()
        })

        test('legacy: no legacy data available, and no real details available',async ()=>{
            videosRepo.read = jest.fn().mockRejectedValue( new Error('some error'))
            route.description.legacyId = 'legacy-123'
            const details = await loader.getDetails(route.description.id)
            expect(videosRepo.read).toHaveBeenCalledWith('legacy-123')
            expect(videosRepo.read).toHaveBeenCalledWith(route.description.id)

            expect(details).toBeUndefined()
            expectLog('could not load route details','some error')
        })

    })

    describe('getDetails - malformed video URL self-heal',()=>{
        // Unlike `verifyVideoUrl()` (only exercised on first-ever legacy
        // migration), `getDetails()` is the hot path RouteListService.preloadDetails()
        // actually calls on every app start for already-downloaded routes -
        // this is where the persisted-URL correction needs to actually run.

        let loader:RoutesDbLoader
        let loaderObj
        let descr:RouteInfo
        let repoWrite:jest.Mock

        beforeEach( ()=>{
            loader = loaderObj = new RoutesDbLoader()

            descr = {
                id:'video-route-1',
                title:'Test Video Route',
                hasVideo:true,
            } as RouteInfo

            loaderObj.getDescription = jest.fn().mockReturnValue(descr)

            repoWrite = jest.fn().mockResolvedValue(undefined)
            loaderObj.getDetailsRepo = jest.fn().mockReturnValue({ write:repoWrite })
        })

        afterEach( ()=>{
            loaderObj.reset()
        })

        test('normalizes a malformed (4-slash) persisted video URL, syncs descr.videoUrl and persists the correction',async ()=>{
            const malformed = 'video:////storage/emulated/0/Android/data/com.incyclist.app/files/videos/FR_Galibier_Demo.mp4'
            const corrected = 'video:///storage/emulated/0/Android/data/com.incyclist.app/files/videos/FR_Galibier_Demo.mp4'

            descr.videoUrl = malformed
            const detailsRecord = { id:descr.id, video:{ url:malformed } }
            loaderObj.loadDetailRecord = jest.fn().mockResolvedValue(detailsRecord)

            const details = await loader.getDetails(descr.id)

            expect(details.video.url).toBe(corrected)
            expect(descr.videoUrl).toBe(corrected)
            expect(repoWrite).toHaveBeenCalledTimes(1)
            expect(repoWrite).toHaveBeenCalledWith(descr.id, detailsRecord)
        })

        test('is a no-op for an already well-formed (3-slash) video URL - no repo write',async ()=>{
            const wellFormed = 'video:///storage/emulated/0/Android/data/com.incyclist.app/files/videos/FR_Galibier_Demo.mp4'

            descr.videoUrl = wellFormed
            const detailsRecord = { id:descr.id, video:{ url:wellFormed } }
            loaderObj.loadDetailRecord = jest.fn().mockResolvedValue(detailsRecord)

            const details = await loader.getDetails(descr.id)

            expect(details.video.url).toBe(wellFormed)
            expect(descr.videoUrl).toBe(wellFormed)
            expect(repoWrite).not.toHaveBeenCalled()
        })

        test('uses legacyId (not id) as the repo key when correcting a legacy route',async ()=>{
            const malformed = 'video:////storage/emulated/0/Android/data/com.incyclist.app/files/videos/FR_Galibier_Demo.mp4'

            descr.legacyId = 'legacy-123'
            descr.videoUrl = malformed
            const detailsRecord = { id:descr.id, video:{ url:malformed } }
            loaderObj.loadDetailRecord = jest.fn().mockResolvedValue(detailsRecord)

            await loader.getDetails(descr.id)

            expect(repoWrite).toHaveBeenCalledWith('legacy-123', detailsRecord)
        })

        describe('platform-aware scheme correction',()=>{
            // video: is a desktop-only convention (Electron registers a real
            // custom protocol handler for it). Mobile has no such handler, so
            // on mobile the persisted URL should be corrected all the way to
            // file:, in the same pass as any slash-count fix - not left as a
            // (possibly well-formed) video: URL for a subsequent load to catch.

            const { appInfo } = getBindings()

            const setChannel = (channel:AppChannel) => {
                getBindings().appInfo = { getChannel: () => channel } as IAppInfo
            }

            afterEach( ()=>{
                getBindings().appInfo = appInfo
            })

            test('mobile: an already well-formed (3-slash) video:// URL is corrected to file://, persisted',async ()=>{
                setChannel('mobile')

                const wellFormedVideo = 'video:///storage/emulated/0/Android/data/com.incyclist.app/files/videos/FR_Galibier_Demo.mp4'
                const expectedFile = 'file:///storage/emulated/0/Android/data/com.incyclist.app/files/videos/FR_Galibier_Demo.mp4'

                descr.videoUrl = wellFormedVideo
                const detailsRecord = { id:descr.id, video:{ url:wellFormedVideo } }
                loaderObj.loadDetailRecord = jest.fn().mockResolvedValue(detailsRecord)

                const details = await loader.getDetails(descr.id)

                expect(details.video.url).toBe(expectedFile)
                expect(descr.videoUrl).toBe(expectedFile)
                expect(repoWrite).toHaveBeenCalledTimes(1)
                expect(repoWrite).toHaveBeenCalledWith(descr.id, detailsRecord)
            })

            test('mobile: a malformed (4-slash) video: URL is corrected straight to a well-formed file:// URL (no video:// intermediate), persisted',async ()=>{
                setChannel('mobile')

                const malformed = 'video:////storage/emulated/0/Android/data/com.incyclist.app/files/videos/FR_Galibier_Demo.mp4'
                const expectedFile = 'file:///storage/emulated/0/Android/data/com.incyclist.app/files/videos/FR_Galibier_Demo.mp4'

                descr.videoUrl = malformed
                const detailsRecord = { id:descr.id, video:{ url:malformed } }
                loaderObj.loadDetailRecord = jest.fn().mockResolvedValue(detailsRecord)

                const details = await loader.getDetails(descr.id)

                expect(details.video.url).toBe(expectedFile)
                expect(descr.videoUrl).toBe(expectedFile)
                expect(repoWrite).toHaveBeenCalledTimes(1)
                expect(repoWrite).toHaveBeenCalledWith(descr.id, detailsRecord)
            })

            test('non-mobile: a malformed (4-slash) video: URL is only corrected to well-formed video:// (3-slash) - scheme unchanged, persisted',async ()=>{
                setChannel('desktop')

                const malformed = 'video:////storage/emulated/0/Android/data/com.incyclist.app/files/videos/FR_Galibier_Demo.mp4'
                const expectedVideo = 'video:///storage/emulated/0/Android/data/com.incyclist.app/files/videos/FR_Galibier_Demo.mp4'

                descr.videoUrl = malformed
                const detailsRecord = { id:descr.id, video:{ url:malformed } }
                loaderObj.loadDetailRecord = jest.fn().mockResolvedValue(detailsRecord)

                const details = await loader.getDetails(descr.id)

                expect(details.video.url).toBe(expectedVideo)
                expect(descr.videoUrl).toBe(expectedVideo)
                expect(repoWrite).toHaveBeenCalledTimes(1)
                expect(repoWrite).toHaveBeenCalledWith(descr.id, detailsRecord)
            })

            test('non-mobile: an already well-formed (3-slash) video:// URL is a no-op - no repo write',async ()=>{
                setChannel('desktop')

                const wellFormedVideo = 'video:///storage/emulated/0/Android/data/com.incyclist.app/files/videos/FR_Galibier_Demo.mp4'

                descr.videoUrl = wellFormedVideo
                const detailsRecord = { id:descr.id, video:{ url:wellFormedVideo } }
                loaderObj.loadDetailRecord = jest.fn().mockResolvedValue(detailsRecord)

                const details = await loader.getDetails(descr.id)

                expect(details.video.url).toBe(wellFormedVideo)
                expect(descr.videoUrl).toBe(wellFormedVideo)
                expect(repoWrite).not.toHaveBeenCalled()
            })
        })

    })

})

describe('RoutesDbLoader.saveDescriptions', () => {
    let db: any

    beforeEach(() => {
        db = new RoutesDbLoader()
        db.routeDescriptions = [
            { id: 'a', title: 'A', hasVideo: true, requiresDownload: true },
            { id: 'b', title: 'B', hasVideo: true },
        ]
        db.routeHashes = {}
        db.write = jest.fn()
        db.writeDetails = jest.fn().mockResolvedValue(undefined)
        db.loadDetailRecord = jest.fn()
    })

    afterEach(() => {
        db.reset?.()
    })

    test('persists the description of the given routes with one write, never their details', () => {
        const a = new Route({ id: 'a', title: 'A', hasVideo: true, requiresDownload: true, linkSources: ['L1'], points: [{ routeDistance: 0 }] } as any)
        const unknown = new Route({ id: 'zz', title: 'not persisted yet' })

        const updated = db.saveDescriptions([a, unknown])

        expect(updated).toBe(1)
        expect(db.routeDescriptions[0]).toEqual({ id: 'a', title: 'A', hasVideo: true, requiresDownload: true, linkSources: ['L1'] })
        expect(db.routeDescriptions[1]).toEqual({ id: 'b', title: 'B', hasVideo: true })
        expect(db.routeDescriptions).toHaveLength(2)
        expect(db.write).toHaveBeenCalledTimes(1)
        expect(db.writeDetails).not.toHaveBeenCalled()
        expect(db.loadDetailRecord).not.toHaveBeenCalled()
    })

    test('only linkSources is patched into the stored entry: other in-memory changes are not persisted by it, and a pending save() still writes the details', async () => {
        db.routeHashes.a = JSON.stringify(db.routeDescriptions[0])
        const a = new Route({ id: 'a', title: 'A changed in memory', hasVideo: true, requiresDownload: true, linkSources: ['L1'] } as any)

        db.saveDescriptions([a])

        expect(db.routeDescriptions[0]).toEqual({ id: 'a', title: 'A', hasVideo: true, requiresDownload: true, linkSources: ['L1'] })
        expect(db.routeHashes.a).toBe(JSON.stringify(db.routeDescriptions[0]))
        expect(a.description.title).toBe('A changed in memory')

        await db.save(a)

        expect(db.routeDescriptions[0].title).toBe('A changed in memory')
        expect(db.writeDetails).toHaveBeenCalledTimes(1)
    })

    test('an empty marker removes linkSources from the stored entry', () => {
        db.routeDescriptions[0].linkSources = ['L1']
        db.saveDescriptions([new Route({ id: 'a', title: 'A', hasVideo: true, requiresDownload: true } as any)])
        expect(db.routeDescriptions[0]).toEqual({ id: 'a', title: 'A', hasVideo: true, requiresDownload: true })
    })

    test('writes nothing if no route is persisted, and never throws', () => {
        expect(db.saveDescriptions([new Route({ id: 'zz', title: 'x' })])).toBe(0)
        expect(db.write).not.toHaveBeenCalled()
        expect(db.saveDescriptions(undefined)).toBe(0)
    })
})

describe('RoutesDbLoader - confirmed save', () => {
    let db: any
    let stored: Record<string, any>
    let routesRepo: any
    let videosRepo: any

    const route = () => new Route(
        { id: 'a', title: 'A', hasVideo: true, isLocal: true, videoUrl: 'file:///videos/a_v2.mp4' } as any,
        { id: 'a', title: 'A', points: [], video: { url: 'file:///videos/a_v2.mp4' } } as any
    )

    beforeEach(() => {
        MockRepository.reset()
        ;(RoutesDbLoader as any)._instance = undefined
        stored = { db: [{ id: 'b', title: 'B' }] }
        routesRepo = MockRepository.create('routes')
        videosRepo = MockRepository.create('videos')
        routesRepo.read = jest.fn(async (name: string) => stored[name])
        routesRepo.list = jest.fn(async () => Object.keys(stored))
        routesRepo.write = jest.fn(async (name: string, data: any) => { stored[name] = clone(data); return true })
        videosRepo.read = jest.fn(async () => undefined)
        videosRepo.write = jest.fn(async () => true)

        db = new RoutesDbLoader()
        Object.assign(db, { routesRepo, videosRepo, routeDescriptions: [], routeHashes: {}, listVerified: false, tsLastWrite: undefined, saveObserver: undefined, routesSaveObserver: {} })
    })

    afterEach(() => {
        Object.assign(db, { routesRepo: undefined, videosRepo: undefined, routeDescriptions: [], listVerified: false })
        MockRepository.reset()
    })

    const load = async () => { db.routeDescriptions = await db.loadDescriptions() }

    test('is true after the list and the details were written, all other routes are kept', async () => {
        await load()
        expect(await db.saveConfirmed(route())).toBe(true)
        expect(stored.db.map((r: any) => r.id)).toEqual(['b', 'a'])
        expect(videosRepo.write).toHaveBeenCalledWith('a', expect.objectContaining({ id: 'a' }))
    })

    // other programs (Incyclist Video Studio) read these two fields: they must neither be renamed nor change their meaning
    test('the stored list contains the id and the URL of the video', async () => {
        await load()
        await db.saveConfirmed(route())
        expect(stored.db[1]).toMatchObject({ id: 'a', videoUrl: 'file:///videos/a_v2.mp4' })
    })

    test('nothing is written before the list was loaded', async () => {
        expect(await db.saveConfirmed(route())).toBe(false)
        expect(routesRepo.write).not.toHaveBeenCalled()
    })

    test('a list that exists but cannot be read is not replaced', async () => {
        routesRepo.read.mockResolvedValue(undefined)
        db.loadFromLegacy = jest.fn().mockResolvedValue([])
        await load()
        delete db.loadFromLegacy
        expect(db.isListVerified()).toBe(false)
        expect(await db.saveConfirmed(route())).toBe(false)
        expect(routesRepo.write).not.toHaveBeenCalled()
    })

    test('works for a new user without routes', async () => {
        stored = {}
        db.loadFromLegacy = jest.fn().mockResolvedValue([])
        await load()
        delete db.loadFromLegacy
        expect(await db.saveConfirmed(route())).toBe(true)
        expect(stored.db).toHaveLength(1)
    })

    test.each(['routes', 'videos'])('is false if the %s repository could not be written', async (name) => {
        await load()
        ;(name === 'routes' ? routesRepo : videosRepo).write = jest.fn(async () => false)
        expect(await db.saveConfirmed(route())).toBe(false)
    })
})
