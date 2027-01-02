import { getBindings, JsonRepository } from "../../../api"
import { Singleton } from "../../../base/types"
import { PromiseObserver } from "../../../base/types/observer"
import { Route } from "../../base/model/route"
import { RouteInfo } from "../../base/types"
import { RoutesLegacyDbLoader } from "./LegacyDB"
import { correctVideoUrl, RouteInfoDBEntry } from "./types"
import { DBLoader } from "./DBLoader"
import { RouteApiDetail } from "../../base/api/types"
import { waitNextTick } from "../../../utils"
import { addDetails, getTotalElevation, validateDistance, validateSlopes } from "../../base/utils/route"
import { JSONObject } from "../../../utils/xml"
import clone from "../../../utils/clone"
import { isMobileApp } from "../../../utils/platform"

@Singleton
export class RoutesDbLoader extends DBLoader<RouteInfoDBEntry>{
   
    protected saveObserver: PromiseObserver<void>
    protected routeHashes: Record<string,string>
    protected tsLastWrite:number
    protected isDirty:boolean
    protected routesSaveObserver:{ [index:string]:PromiseObserver<void>} = {}
    protected listVerified = false
    

    constructor () {
        super()
        this.routeDescriptions = []   
        this.routeHashes = {}
        this.isDirty = true;
    }

    async save(route:Route, enforcedWriteDetails:boolean = false):Promise<void> {
        const stringify = (json) => { try {return JSON.stringify(json)} catch (err) {/* */ console.log('# error',err)} }

        const updatedDescr = this.buildRouteDBInfo(route.description)
        const idx = this.routeDescriptions.findIndex( d=> d.id===route.description.id)

        let changed: boolean
        if (idx===-1) {
            this.routeDescriptions.push( clone(updatedDescr) )
            this.routeHashes[route.description.id] = stringify(updatedDescr)
            changed = true;
        }
        else { 
            const prev = this.routeHashes[route.description.id]??''
            const updated = stringify(updatedDescr)
            changed = (prev!==updated)
            if (changed) {
                this.routeDescriptions[idx] = clone(updatedDescr)
                this.routeHashes[route.description.id] = updated
            }
            
        }
    
        if (changed) {
            this.isDirty = true;
            this.write()
            this.writeDetails(route).catch( err=>{ this.logger.logEvent({message:'error',fn:'writeDetails', error:err.message,stack:err.stack}) })
        }
        else {
            const details = await this.loadDetailRecord(route,false)

            if (!details || enforcedWriteDetails)
                this.writeDetails(route).catch( err=>{ this.logger.logEvent({message:'error',fn:'writeDetails', error:err.message,stack:err.stack}) })
        }

    }

    /**
     * Was the stored list of routes read, or is there none yet? If it could not be read, the list in memory is incomplete:
     * writing it would remove all other routes of the user.
     */
    isListVerified():boolean {
        return this.listVerified
    }

    /**
     * Writes the list of routes and the details of the given route, and waits until both are stored. Other than
     * {@link save}, which returns earlier and only logs errors, it tells whether the route will still be there after a restart.
     *
     * @returns true if both were written
     */
    async saveConfirmed(route:Route):Promise<boolean> {
        try {
            if (!this.listVerified)
                return false
            await this.save(route)
            const listWritten = await this.writeRepo()
            const detailsWritten = await this.writeDetails(route)
            return listWritten && detailsWritten
        }
        catch(err:any) {
            this.logger.logEvent({message:'error',fn:'saveConfirmed', error:err.message,stack:err.stack})
            return false
        }
    }

    /**
     * Persists the `linkSources` marker of the given routes into their stored description, and nothing else: the details
     * of the routes are neither loaded nor written. Routes that are not in the repo yet are skipped
     * (their description is written when they are saved). All changes lead to one write of the repo.
     *
     * @returns the number of descriptions that were updated
     */
    saveDescriptions(routes:Array<Route>):number {
        let updated = 0
        try {
            const index = new Map((this.routeDescriptions??[]).map( (d,i)=>[d.id,i] as const))
            for (const route of routes) {
                const id = route?.description?.id
                const idx = index.get(id) ?? -1
                if (idx===-1)
                    continue
                // patch the stored entry only: other fields that changed in memory are persisted by their own
                // save(), which must still see its change (the hash is the one of the patched stored entry)
                const stored = this.routeDescriptions[idx]
                const linkSources = route.description.linkSources
                if (linkSources?.length>0)
                    stored.linkSources = [...linkSources]
                else
                    delete stored.linkSources
                this.routeHashes[id] = JSON.stringify(stored)
                updated++
            }
            if (updated>0) {
                this.isDirty = true
                this.write()
            }
        }
        catch(err:any) {
            this.logger.logEvent({message:'error',fn:'saveDescriptions', error:err.message,stack:err.stack})
        }
        return updated
    }

    async delete(route:Route):Promise<void> {
        const id = route.description.id
        const idx = this.routeDescriptions.findIndex( d=> d.id===id)
        if (idx==-1)
            throw new Error('route not found')

        this.routeDescriptions.splice(idx,1)

        this.isDirty = true;
        await this.writeRepo()

        await this.deleteRouteDetails(route)

    }

    getDescription (id:string): RouteInfo { 
        const descr = this.routeDescriptions.find( d=>d.id===id)
        return descr
    }



    async getDetails (id:string): Promise<RouteApiDetail> {
        const descr = this.getDescription(id)
        if (!descr)
            return;

        const details = await this.loadDetailRecord(descr)
        if (!details)
            return details

        await this.correctPersistedVideoUrl(descr, details)

        return details
    }

    /**
     * Self-heals a `details.video.url` on the normal hot load path - this is
     * the one actually exercised on every app start for already-downloaded
     * routes (`RouteListService.preloadDetails()` -> `getDetails()`), unlike
     * `Loader.verifyVideoUrl()` which only runs during a first-ever legacy
     * migration.
     *
     * Two things get corrected (see `correctVideoUrl()` for the full
     * platform-aware logic): a malformed slash count (4+ slashes, from the
     * historic download-completion bug) on every platform, and - on mobile
     * only, in the same pass - the scheme itself, from `video:` to `file:`
     * (mobile has no `video:` protocol handler; that's desktop-only).
     *
     * Corrects `details.video.url` (and `descr.videoUrl`, if it independently
     * drifted) on the in-memory objects so the caller gets the fix this same
     * session, and persists the corrected details record back to the repo so
     * subsequent loads read the already-correct value.
     */
    protected async correctPersistedVideoUrl(descr:RouteInfo, details:RouteApiDetail):Promise<boolean> {
        const corrected = correctVideoUrl(details.video?.url, isMobileApp(getBindings()?.appInfo))
        if (!corrected)
            return false;

        details.video.url = corrected
        if (descr.videoUrl !== corrected) {
            descr.videoUrl = corrected
        }

        await this.writeDetailsRecord(descr, details)
        return true;
    }

    /**
     * Writes a details record back to the repo for the given description,
     * using the same repo-selection (`getDetailsRepo`) and id (`legacyId` if
     * present, else `id`) as `writeDetails()` - but narrowly scoped to just
     * this write, without the description-hash bookkeeping / `write()` side
     * effects that the broader `save()` flow performs.
     */
    protected async writeDetailsRecord(descr:RouteInfo, details:RouteApiDetail):Promise<void> {
        const repo = this.getDetailsRepo(new Route(descr))
        if (!repo)
            return;

        const id = descr.legacyId || descr.id

        try {
            await repo.write(id, details as undefined as JSONObject)
        }
        catch(err) {
            this.logger.logEvent({message:'could not persist corrected video URL', id, error:err.message})
        }
    }


    /**
     * Rewrites the stored paths of all routes (descriptions and details records)
     *
     * Only records with at least one changed value are written.
     *
     * @param rebase applies the rebase to every string of a record (in place), returns the number of changed strings
     * @returns the number of changed descriptions and details records
     */
    async rebaseStoredPaths(rebase:(record:unknown)=>number):Promise<{routes:number, details:number}> {
        const stringify = (json) => { try {return JSON.stringify(json)} catch {/* */} }

        let routes = 0
        for (const descr of this.routeDescriptions) {
            if (rebase(descr)>0) {
                this.routeHashes[descr.id] = stringify(descr)
                routes++
            }
        }
        if (routes>0) {
            this.isDirty = true
            await this.writeRepo()
        }

        let details = 0
        for (const descr of this.routeDescriptions) {
            const record = await this.loadDetailRecord(descr,false) // NOSONAR - sequential on purpose: one record at a time, not all details records in memory at once
            if (record && rebase(record)>0) {
                await this.writeDetailsRecord(descr,record) // NOSONAR - sequential on purpose: one record at a time, not all details records in memory at once
                details++
            }
        }

        return {routes,details}
    }

    /** @returns true if the list was written */
    protected async writeRepo():Promise<boolean> {
        let written = false
        // avoid concurrent updates
        if (this.saveObserver)
            await this.saveObserver.wait()

        const save = async ():Promise<void>=> {
            try {
                // The flag has to be cleared together with taking the snapshot: a save() that lands
                // while the write is in flight sets it again and relies on a later write() to pick
                // up its change - clearing it after the write would swallow that change.
                this.isDirty = false
                written = await this.routesRepo.write('db',this.routeDescriptions.map(this.buildRouteDBInfo.bind(this)) as JSONObject)
            }
            catch(err) {
                this.isDirty = true
                this.logger.logEvent({message:'could not safe repo',error:err.message })
            }
        }
       
        this.saveObserver = new PromiseObserver( save())
        await this.saveObserver.start()
        process.nextTick( ()=> {delete this.saveObserver})
        return written

    }


    protected write() {

        if (this.isDirty && (this.tsLastWrite===undefined || Date.now()-this.tsLastWrite>=1000)) {
            this.isDirty = false;
            this.tsLastWrite = Date.now()
            this.writeRepo().catch( err=>{ this.logger.logEvent({message:'could not write repo', error:err.message}) })
        }

        if (this.isDirty && Date.now()-this.tsLastWrite<1000) {
            setTimeout( ()=>{this.write()},  this.tsLastWrite+1000-Date.now())
        }

    }



    protected getLegacyLoader():RoutesLegacyDbLoader {
        return new RoutesLegacyDbLoader()        
    }

    protected buildRouteInfo(descr:RouteInfoDBEntry):RouteInfo {        
        return descr
    }

    protected buildRouteDBInfo(descr:RouteInfo):RouteInfoDBEntry {
        const data = {...descr}
        delete data.points
        return data
    }

    protected async loadFromLegacy():Promise<Array<RouteInfoDBEntry>> {

        return new Promise( done => {
            const observer = this.getLegacyLoader().load();
            const descriptions: Array<RouteInfoDBEntry> = []
            observer.on('route.added',(r)=>{

                this.loadDetails(r,false).then( ()=>descriptions.push(r.description))
                    .catch( err=>{ this.logger.logEvent({message:'could not load route details', id:r?.description?.id, error:err.message}) })
            })
            observer.on('done',()=>done(descriptions))
        })
    }

    protected async loadDescriptions():Promise<Array<RouteInfoDBEntry>> {
        const stringify = (json) => { try {return JSON.stringify(json)} catch (err) {/* */ console.log('# error',err)} }

        const descriptions = await this.getRoutesRepo().read('db') 
        this.listVerified = !!descriptions || await this.isNewRepo()
        if (descriptions) {
        
            const routes = descriptions as unknown as Array<RouteInfoDBEntry>
            const cleaned = this.removeDuplicates(routes)

            cleaned.forEach( r=> {
                this.routeHashes[r.id] = stringify(r)
            })
            return cleaned
        }

        const legacy = await this.loadFromLegacy()
        return legacy
    }

    /** There is no stored list. Not the same as a list that exists, but could not be read. */
    protected async isNewRepo():Promise<boolean> {
        const names = await this.getRoutesRepo().list()
        return Array.isArray(names) && !names.includes('db')
    }

    protected removeDuplicates(routes: Array<RouteInfoDBEntry>) {
        const ids = routes.map( r=> r.legacyId || r.id)
        const uniqueIds = ids.filter( (d,pos)=> ids.indexOf(d)===pos)

        const cleaned=[]
        uniqueIds.forEach( id=> {
            const routeWithLegacy = routes.find( r=> r.legacyId===id)
            
            const route = routeWithLegacy || routes.find( r=> r.id===id)
            if (route)
                cleaned.push(route)
        })
        return cleaned
    }


    protected verifyImportDate(routes:Array<RouteInfoDBEntry>)
    {
        
        let changed =false
        routes.forEach( r=> {
            if (!r.tsImported) {
                r.tsImported = Date.now()
                changed = true
            }
        })

        
        if (changed) {
             this.isDirty = true;
             this.write()
        }
        
    }

    protected async loadDetailRecord(target:Route|RouteInfo, log:boolean=true):Promise<RouteApiDetail> {
        
        const description = ((target as Route).description || target) as RouteInfo
        const repo = description?.hasVideo ? this.getVideosRepo() : this.getRoutesRepo()


        const loadFromRepo = async(id, logErrors=true):Promise<RouteApiDetail> => {
            try {

                const res = await repo.read(id) as undefined as RouteApiDetail                
                if (res) {

                    description.originalName = res.title

                    if (description.hasVideo && !description.segments) {
                        description.segments = res.video?.selectableSegments || res.selectableSegments
                    }
        
                }
                else if (logErrors) 
                    this.logger.logEvent({ message: 'could not load route details', id, title: description?.title, reason: 'no data received' })
                return res
            }
            catch (err) {
                this.logger.logEvent({ message: 'could not load route details', id, title: description?.title, reason: err.message, stack: err.stack })
                return null
            }
        }


        let details
        if (description.legacyId) {
            details = await loadFromRepo(description.legacyId,false) 
        }
        
        details = details ?? await loadFromRepo(description.id,log) 
        if (!details) {
            return;
        }

        this.validateDetails(details)
        this.validateDescription(description, details)


        return details
    }
    
    private validateDetails(details: any) {
        if (!details.points || !Array.isArray(details.points)) {
            // legacy format?
            details.points = details.decoded
            delete details.decoded
        }

        if (details.localizedTitle && typeof (details.localizedTitle) === 'string') {
            details.localizedTitle = { en: details.localizedTitle }
        }

        validateDistance(details.points)
        validateSlopes(details.points)
    }

    private validateDescription(description: RouteInfo, details: any) {
        if (!description.elevation) {
            description.elevation = getTotalElevation(details)
        }
    }

    protected async loadDetails(route:Route, alreadyAdded?:boolean): Promise<void> {
        const details = await this.loadDetailRecord(route)
        let updated = false

        const verifyVideoUrl = (route:Route) => {
            const res =this.verifyVideoUrl(route)
            if (res) {
                this.logger.logEvent({message:'video URL updated', url:route?.details?.video?.url})
            }
            return res
        }


        addDetails(route,details)
        updated ||= this.verifyRouteHash(route)
        updated ||= verifyVideoUrl(route)
        
        if (alreadyAdded)
            this.emitRouteUpdate(route)
        this.emitRouteAdded(route)

        this.verifyCountry(route).catch( err=>{ this.logger.logEvent({message:'error',fn:'loadDetails', error:err.message,stack:err.stack}) })

        if (updated)
            this.save(route).catch( err=>{ this.logger.logEvent({message:'error',fn:'loadDetails', error:err.message,stack:err.stack}) })


    } 

    protected getVideoRepo() {
        if (!this.videosRepo)
            this.videosRepo  =JsonRepository.create('videos')
        return this.videosRepo
    }

    protected getRoutesRepo() {
        if (!this.routesRepo)
            this.routesRepo  =JsonRepository.create('routes')
        return this.routesRepo
    }

    protected getDetailsRepo(route:Route) {
        return route?.description?.hasVideo ? this.getVideoRepo() : this.getRoutesRepo()
    }

    /** @returns true if the details were written */
    protected async writeDetails(route:Route):Promise<boolean> {

        const repo = this.getDetailsRepo(route) 
        if (!repo) {
            return false;
        }

        let written = false

        const id = route.description.legacyId || route.description.id
        // avoid concurrent updates

        if (this.routesSaveObserver[id]) {
            await this.routesSaveObserver[id].wait()
        }

        const save = async ():Promise<void>=> {
            try {
                written = await repo.write(id,route.details as undefined as JSONObject)
            }
            catch {
                //ignore
            }
        }
       
        this.routesSaveObserver[id] = new PromiseObserver( save())
        await this.routesSaveObserver[id].start()
        process.nextTick( ()=> {delete this.routesSaveObserver[id]})
        return written
    }

    protected async deleteRouteDetails(route:Route) {

        const repo = this.getDetailsRepo(route)
        if (!repo)
            return;

        const id = route.description.id
        if (this.routesSaveObserver[id])
            await this.routesSaveObserver[id].wait()

        const  _deleteRoute = async (id):Promise<void> => {
            await waitNextTick()
    
            try {
                await repo.delete(id)
                waitNextTick().then( ()=> {delete this.routesSaveObserver[id]})
                    .catch( err=>{ this.logger.logEvent({message:'error',fn:'deleteRouteDetails', error:err.message,stack:err.stack}) })
            }
            catch(err) {
                waitNextTick().then( ()=> {delete this.routesSaveObserver[id]})
                    .catch( cleanupErr=>{ this.logger.logEvent({message:'error',fn:'deleteRouteDetails', error:cleanupErr.message,stack:cleanupErr.stack}) })
                throw err
            }
        }
    

        this.routesSaveObserver[id] = new PromiseObserver( _deleteRoute(id))
        await this.routesSaveObserver[id].start()
    }

}

export const useRoutesDbLoader = ()=> new RoutesDbLoader()
