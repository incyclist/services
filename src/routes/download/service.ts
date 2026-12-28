import { getBindings } from "../../api";
import { isMobileApp } from "../../api/appInfo";
import { IDownloadSession, PartState } from "../../api/download";
import { useAppState } from "../../appstate";
import { Injectable, Singleton } from "../../base/decorators";
import { IncyclistService } from "../../base/service";
import { useUserSettings } from "../../settings";
import { waitNextTick } from "../../utils";
import { sleep } from "../../utils/sleep";
import { Route } from "../base/model/route";
import { buildVideoUrl } from "../base/parsers/utils";
import { RoutesApiLoader } from "../list/loaders/api";
import { RoutesDbLoader } from "../list/loaders/db";
import { ActiveDownload, DownloadObserver, RecoveryStart } from "./types";

const isRemote = (url?:string):url is string => !!url?.startsWith('http')

const DOWNLOADS_STATE_KEY = 'downloads.active'
const MAX_ACTIVE_DOWNLOADS = 20
const MAX_DOWNLOAD_AGE_MS = 14*24*3600*1000
const INCOMPLETE_FILES_STATE_KEY = 'downloads.incomplete'
const MAX_INCOMPLETE_FILES = 20
const DELETE_RETRY_DELAY_MS = 2000

const isActiveDownload = (record:any):record is ActiveDownload => 
    typeof record?.routeId==='string' && typeof record?.file==='string' && typeof record?.url==='string' && typeof record?.started==='number'

type RecoveryPlan = {file:string, url:string, session?:IDownloadSession, path:'continue'|'finalize'|'restart'}

@Singleton
export class RouteDownloadService extends IncyclistService {

    protected downloads: Array< {route:Route,observer:DownloadObserver }>
    protected progressLogTs: Record<string,number>
    protected pendingRecovery: Record<string,ActiveDownload>
    protected recovered: Set<string>
    protected recovering?: Promise<string[]>

    constructor() {
        super('Routes')
        this.progressLogTs = {}
        this.downloads = []
        this.pendingRecovery = {}
        this.recovered = new Set()
    }

    getRepo() {
        return new RoutesDbLoader()
    }

    getRoutesApi() {
        return new RoutesApiLoader()
    }

    getActiveDownloads(): Array<{route: Route, observer: DownloadObserver}> {
        return this.downloads
    }    

    download( route:Route): DownloadObserver {
        const running = this.getObserver(route)
        if (running) {
            return running
        }

        const observer = new DownloadObserver( this._download(route) )
        this.downloads.push( {route,observer})
        this.emit('download-started', route, observer)

        observer.once('done', ()=>{ this.removeDownload(route) })
        observer.once('error', ()=>{ this.removeDownload(route) })

        return observer
    }

    /**
     * @returns the downloads that have been started and not finished yet (also those of an earlier app run)
     */
    getCurrentDownloads():Array<ActiveDownload> {
        const stored = this.getAppState().getPersistedState(DOWNLOADS_STATE_KEY)
        return Array.isArray(stored) ? stored.filter(isActiveDownload).map( record => ({...record})) : []
    }

    /**
     * Continues, finalizes or restarts the downloads that were interrupted by an app restart.
     *
     * Each download is found by the id of its route, so that this also works if the URL of the video changed in
     * the meantime. The download itself is started by `startDownload`, so that the route shows its progress and
     * is linked to the file when it is done.
     *
     * @param startDownload starts the download of the route with the given id (see RouteCard.download())
     * @returns the ids of the routes whose download was taken up
     */
    recoverDownloads(startDownload:(routeId:string)=>Promise<RecoveryStart>):Promise<string[]> {
        this.recovering ??= this._recoverDownloads(startDownload).finally( ()=>{ this.recovering = undefined })
        return this.recovering
    }

    /**
     * Forgets the download of a route that has been deleted
     */
    forgetDownload( route:Route) {
        const id = route?.description?.id
        if (!id)
            return
        this.stopDownload(route)
        delete this.pendingRecovery[id]
        this.removeRecord(id)
    }

    stopDownload( route:Route) {
        const idx= this.downloads.findIndex( d=> d.route.description.id ===route.description.id)
        if (idx===-1)
            return;

        const info = this.downloads[idx]
        info.observer.stop()
        this.downloads.splice(idx,1)

    }

    protected removeDownload( route:Route) {
        const idx= this.downloads.findIndex( d=> d.route.description.id ===route.description.id)
        if (idx===-1)
            return;

        this.downloads.splice(idx,1)
    }

    protected async deleteIncompleteFile(route:Route, videoDir:string) {
        // the download is written to a temporary file, which the download manager removes itself. The file of the
        // target can only be a video that was downloaded before, and must stay.
        if (this.getBindings()?.downloadManager?.hasPartFile?.())
            return

        const {file} = await this.getDownloadFileName(route,videoDir)
        if (!file)
            return

        if (await this.tryUnlink(file))
            return

        // The file can still be held open by the stream of the failed download (e.g. on a network share), which
        // is released shortly after
        await sleep(DELETE_RETRY_DELAY_MS)
        if (await this.tryUnlink(file))
            return

        // A file that stays behind must not be taken for a finished download
        this.markIncomplete(file)
    }

    /**
     * @returns true if the file is gone afterwards
     */
    protected async tryUnlink(file:string):Promise<boolean> {
        try {
            await getBindings().fs?.unlink(file)
            this.clearIncomplete(file)
            return true
        }
        catch(err:any) {
            if (err?.code==='ENOENT')
                return true
            this.logEvent({message:'could not remove incomplete download', file, error:err?.message})
            return false
        }
    }

    protected getIncompleteFiles():Array<string> {
        const stored = this.getAppState().getPersistedState(INCOMPLETE_FILES_STATE_KEY)
        return Array.isArray(stored) ? stored.filter( f => typeof f==='string') : []
    }

    protected getFileKey(file:string):string {
        const info = getBindings()?.path?.parse(file)
        return info?.base ?? file
    }

    /**
     * Whether the file is the left-over of a download that failed or was stopped and could not be removed.
     * Such a file is not a finished video
     */
    isIncomplete(file:string):boolean {
        try {
            return this.getIncompleteFiles().includes(this.getFileKey(file))
        }
        catch {
            return false
        }
    }

    protected markIncomplete(file:string) {
        try {
            const key = this.getFileKey(file)
            const files = this.getIncompleteFiles().filter( f => f!==key)
            files.push(key)
            this.getAppState().setPersistedState(INCOMPLETE_FILES_STATE_KEY, files.slice(-MAX_INCOMPLETE_FILES))
        }
        catch(err:any) {
            this.logError(err,'markIncomplete')
        }
    }

    protected clearIncomplete(file:string) {
        try {
            const key = this.getFileKey(file)
            const files = this.getIncompleteFiles()
            if (files.includes(key))
                this.getAppState().setPersistedState(INCOMPLETE_FILES_STATE_KEY, files.filter( f => f!==key))
        }
        catch(err:any) {
            this.logError(err,'clearIncomplete')
        }
    }

    protected getObserver(route:Route) {
        const info= this.downloads.find( d=> d.route.description.id ===route.description.id)
        return info?.observer
    }

    protected async _download(route:Route):Promise<void> {
        // Let's make sure that the observer already has been passed
        await waitNextTick()

        const observer = this.getObserver(route)
        if (!observer)
            return;

        
        try {
            const videoDir = await this.waitForVideoDir(observer)
            if (videoDir) {
                observer.once( 'stopped',()=>{

                    this.deleteIncompleteFile(route,videoDir).catch( err=>{ this.logError(err,'_download') })
                })
                this.downloadRoute(route,videoDir,observer).catch( err=>{ this.logError(err,'_download') })
            }
            else {
                this.logEvent( {message:'could not start download', reason:'video dir not specified'})
            }
        }
        catch(err) {
            observer.emit('error',err)
        }
   }

    protected waitForVideoDir(observer:DownloadObserver):Promise<string|undefined> {

        if (this.isMobile()) {
            this.logEvent({message:'setting fixed video dir on mobile'})
            try {
                const videoDir = this.getBindings()?.downloadManager?.getVideoDir?.()
                this.logEvent({message:'video dir set', videoDir})
                return Promise.resolve(videoDir)
            }
            catch { // ignore
            }
        } 

        const settings = useUserSettings()

        const videoDir = settings.get('videos.directory',null)
        if (!videoDir) {
            const reqId = Date.now().toString()
            const settingsObserver = settings.requestNotifyOnChange( reqId,'videos.directory' )
            
            // request user to configure 
            observer?.emit('videoDir.unknown')

            return new Promise( done=> {
                
                settingsObserver.on('changed', (dir:string) => {
                    observer?.emit('videoDir.ok')
                    settings.stopNotifyOnChange(reqId)
                    done(dir)                
                })
    
            })
    
        }

        return videoDir
    }

    protected async getDownloadFileName(route:Route,targetDir:string): Promise<{file?:string, url?:string,error?:string}> {
        let url:string|undefined, file:string, error
        try {
            const {path} = getBindings()
            url = this.getRemoteUrl(route)

            if (!url) {
                url = await this.restoreFromRepo(route)
            }
            if (!url || !path) {
                return {error:'download not supported'};
            }

            const info = path.parse( url)
            if (!info) {
                const logInfo = {...route.description}
                delete logInfo.points
                // the ids of the paired computers do not belong into the (remote) log
                delete logInfo.linkSources
                this.logEvent({message:'no URL specified',logInfo})                
                return {error:'no URL specified'};
            }
            file = path.join( targetDir, info.base)
        }
        catch {
            return {}
        }
        return {file,url}

    }
 
    protected async downloadRoute(route:Route, targetDir:string, observer:DownloadObserver):Promise<void> {

        let urlLog
        try {

            const info = await this.getDownloadFileName(route,targetDir)
            const error = info.error
            let {file,url} = info
            urlLog =url;
            if (!file||error||!url) {
                observer.emit('error', new Error(error??'download not supported'))
                return;
            }
            
            const {id,title} = route.description;

            const {downloadManager} = this.getBindings()

            // a download that has a record was interrupted: a file at its target is not a finished download
            const plan = await this.planRecovery(route, file, url, targetDir)
            file = plan.file
            url = plan.url
            urlLog = url

            if (!this.isIncomplete(file) && await this.fileExists(file)) {
                const localUrl = buildVideoUrl(file)
                this.logEvent({message:'download skipped, file exists',title, id,url,localUrl})
                observer.emit('done', localUrl)
                return;
            }

            if (!downloadManager) {
                observer.emit('error', new Error('download not supported'))
                return;
            }

            const session = plan.session ?? downloadManager.createSession(url,file)
            if (!session) {
                observer.emit('error', new Error(error??'download not supported'))
                return;
            }  

            observer.setSession(session)
            const onError = (err:any) => { 
                this.logEvent({message:'download failed ',title, id,url,reason:err.message })
                this.removeRecord(id)
                observer.emit('error', err)
            }

            const onProgress = (pct:number,speed:number,bytes:number)=> { this.onDownloadProgress(id!,observer,pct,speed,bytes)}

            this.logEvent({message:'start download',title, id,url})
            session.on('started', ()=>{observer.emit('started') })
            session.on('close', ()=> { /*console.log('~~~ CLOSE') */ })
            session.on('progress', onProgress)
            session.on('error', onError)
            this.addRecord(route, targetDir, file, url, session)
            observer.once('stopped', ()=>{ this.removeRecord(id) })
            session.once('done', ()=>{
                this.removeRecord(id)
                this.clearIncomplete(file)
                const localUrl = buildVideoUrl(file) 
                this.logEvent({message:'download finished ',title, id,url,localUrl})
                observer.emit('done', localUrl)
            })    
            session.start()
        }
        catch(err:any) {
            this.logError(err,'downloadRoute',{url:urlLog})
            observer.emit('error',err)
        }        


    }

    protected saveRecords(records:Array<ActiveDownload>) {
        this.getAppState().setPersistedState(DOWNLOADS_STATE_KEY, records)
    }

    protected addRecord(route:Route, targetDir:string, file:string, url:string, session:IDownloadSession) {
        try {
            const routeId = route.description.id
            const records = this.getCurrentDownloads().filter( r => r.routeId!==routeId)
            const record:ActiveDownload = { routeId, version:route.description.version, file:this.getRelativeFile(file,targetDir), url, started:Date.now(), sessionId:session.id }
            records.push(record)

            // a download that was stopped without the app being able to clean up would stay forever otherwise
            const dropped = records.splice(0, Math.max(0,records.length-MAX_ACTIVE_DOWNLOADS))
            dropped.forEach( r => { this.logRecordDropped(r,'limit'); this.discardPartial(this.joinPath(targetDir,r.file)).catch( err=>{ this.logError(err,'addRecord') }) })

            this.saveRecords(records)
            this.logEvent({message:'download record written', routeId, sessionId:session.id})
        }
        catch(err:any) {
            this.logError(err,'addRecord')
        }
    }

    protected removeRecord(routeId:string) {
        try {
            const records = this.getCurrentDownloads()
            if (records.some( r => r.routeId===routeId))
                this.saveRecords( records.filter( r => r.routeId!==routeId))
        }
        catch(err:any) {
            this.logError(err,'removeRecord')
        }
    }

    protected joinPath(dir:string, file:string):string {
        return getBindings().path.join(dir,file)
    }

    protected getRelativeFile(file:string, targetDir:string):string {
        const info = getBindings().path.parse(file)
        return info?.base ?? file.slice(targetDir.length).replace(/^[\\/]+/,'')
    }

    protected logRecordDropped(record:ActiveDownload, reason:string) {
        this.logEvent({message:'download record dropped', routeId:record.routeId, reason, ageMs:Date.now()-record.started})
    }

    protected async _recoverDownloads(startDownload:(routeId:string)=>Promise<RecoveryStart>):Promise<string[]> {
        const ts = Date.now()
        const records = this.getCurrentDownloads().filter( r => !this.recovered.has(r.routeId))
        const taken:Array<string> = []
        let dropped = 0, failed = 0

        for (const record of records) {
            try {
                if (Date.now()-record.started > MAX_DOWNLOAD_AGE_MS) {
                    await this.dropRecord(record,'expired')
                    dropped++
                    continue
                }

                this.pendingRecovery[record.routeId] = record
                const result = await startDownload(record.routeId)
                if (result==='started') {
                    this.recovered.add(record.routeId)
                    taken.push(record.routeId)
                    continue
                }

                delete this.pendingRecovery[record.routeId]
                if (result==='missing') {
                    await this.dropRecord(record,'route-missing')
                    dropped++
                }
            }
            catch(err:any) {
                // the record is kept: the route might be available at the next start
                delete this.pendingRecovery[record.routeId]
                failed++
                this.logEvent({message:'download recovery failed', routeId:record.routeId, reason:'start', error:err?.message})
            }
        }

        this.logEvent({message:'download recovery summary', records:records.length, recovered:taken.length, dropped, failed, durationMs:Date.now()-ts})
        return taken
    }

    protected async dropRecord(record:ActiveDownload, reason:string) {
        this.removeRecord(record.routeId)
        this.logRecordDropped(record,reason)

        const videoDir = this.getKnownVideoDir()
        if (videoDir)
            await this.discardPartial( this.joinPath(videoDir, record.file))
    }

    /** the video folder, without asking the user to select it */
    protected getKnownVideoDir():string|undefined {
        try {
            if (this.isMobile())
                return this.getBindings()?.downloadManager?.getVideoDir?.()
            return useUserSettings().get('videos.directory',null) ?? undefined
        }
        catch {
            return undefined
        }
    }

    /**
     * Removes what an interrupted download of `file` left behind. A download that has a record is not finished, so
     * a file at the target of a binding that writes directly to it can only be incomplete.
     */
    protected async discardPartial(file:string):Promise<void> {
        try {
            const {downloadManager, fs} = this.getBindings()
            if (downloadManager?.deletePart) {
                await downloadManager.deletePart(file)
                return
            }
            const partFile = downloadManager?.hasPartFile?.() ? `${file}.part` : file
            await fs?.unlink(partFile)
        }
        catch(err:any) {
            this.logEvent({message:'could not remove partial download', file, error:err?.message})
        }
    }

    protected async getPartState(file:string, url:string):Promise<PartState> {
        try {
            const state = await this.getBindings()?.downloadManager?.getPartState?.(file,url)
            return state ?? 'unknown'
        }
        catch {
            return 'unknown'
        }
    }

    /**
     * Decides how to continue a download that was interrupted by an app restart (only for routes whose
     * recovery was requested by recoverDownloads()).
     *
     * - the URL is unchanged: the session of the earlier run is taken up, or the download is started again for the
     *   same file (the binding continues or finalizes what it finds)
     * - the URL changed: a file that was complete is finalized under its original name. Anything else is
     *   removed and downloaded again from the current URL
     */
    protected async planRecovery(route:Route, file:string, url:string, targetDir:string):Promise<RecoveryPlan> {
        const routeId = route.description.id
        const record = this.pendingRecovery[routeId]
        const restart:RecoveryPlan = {file,url,path:'restart'}
        if (!record)
            return restart
        delete this.pendingRecovery[routeId]

        try {
            const {downloadManager} = this.getBindings()
            const urlChanged = record.url!==url
            const recordFile = this.joinPath(targetDir, record.file)
            const logRecovered = (plan:RecoveryPlan, partState:PartState) => {
                this.logEvent({message:'download recovered', routeId, path:plan.path, urlChanged, ageMs:Date.now()-record.started, partState})
                return plan
            }

            if (!urlChanged && record.sessionId && downloadManager?.supportsResume?.()) {
                const session = downloadManager.restoreSession?.(record.sessionId, file)
                if (session)
                    return logRecovered({file,url,session,path:'continue'},'unknown')
            }

            const state = await this.getPartState(urlChanged ? recordFile : file, urlChanged ? record.url : url)

            if (state==='complete')
                return logRecovered( urlChanged ? {file:recordFile, url:record.url, path:'finalize'} : {file,url,path:'finalize'}, state)

            // a binding that writes to a temporary file continues or finalizes what it finds. One that writes to the
            // target directly leaves an incomplete video there, which must not be taken for a finished download
            if (!urlChanged && downloadManager?.hasPartFile?.())
                return logRecovered({file,url,path:'continue'}, state)

            await this.discardPartial(recordFile)
            return logRecovered(restart, state)
        }
        catch(err:any) {
            this.logEvent({message:'download recovery failed', routeId, reason:'plan', error:err?.message})
            return restart
        }
    }

    /**
     * The source to download from. A video that has been downloaded before (and then got lost) has the path of
     * the local file in `videoUrl`, which cannot be downloaded from.
     */
    protected getRemoteUrl(route:Route):string|undefined {
        const descr = route?.description
        return [descr?.downloadUrl, descr?.originalVideoUrl, descr?.videoUrl].find(isRemote)
    }

    /**
     * A file in the download folder is a finished download, as a download that fails or is stopped removes its file.
     * It is taken instead of downloading it again, e.g. if the route lost the link to it.
     */
    protected async fileExists(file:string):Promise<boolean> {
        try {
            return !!(await getBindings()?.fs?.existsFile(file))
        }
        catch {
            return false
        }
    }

    protected async restoreFromRepo(route:Route) {
        
        if (!route?.description?.id)
            return;

        await this.getRoutesApi().loadDetails([{route, added:false}],true)

        await waitNextTick()



        const descr = this.getRepo().getDescription(route.description.id)
        return [descr?.downloadUrl, descr?.originalVideoUrl, descr?.videoUrl, route.details?.video?.url].find(isRemote)

    }

    protected onDownloadProgress(id:string, observer:DownloadObserver, pct:number|string,speed:number|string,downloaded:number|string) {

        // don't log on mobile devices, as the binding already does it
        if (!this.isMobile()) {
            const prev = this.progressLogTs[id]||0
            const ts = Date.now()
            if (ts-prev>5000) {
                this.logEvent({message:'download progress', pctComplete:pct, downloaded, downloadSpeed: speed})                                            
                this.progressLogTs[id] = ts
            }

        }

        // emit progress event
        observer.emit('progress',Number(pct))
    }

    protected isMobile() {
        return isMobileApp(this.getBindings()?.appInfo?.getChannel())
    }

    @Injectable
    protected getAppState() {
        return useAppState()
    }

    @Injectable
    protected getBindings() {
        return getBindings()

    }
}

export const useRouteDownload = () => new RouteDownloadService()