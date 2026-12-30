import { FileInfo, getBindings } from "../../../api";
import { Card, CardList } from "../../../base/cardlist";
import { Observer, PromiseObserver } from "../../../base/types/observer";
import { useUserSettings } from "../../../settings";
import { sleep } from "../../../utils/sleep";
import { RouteApiDetail } from "../../base/api/types";
import { buildVideoUrl, fileUrlToPath, findMp4Replacement, normalizeFileUrl } from "../../base/parsers/utils";
import { Route } from "../../base/model/route";
import { RouteInfo, RoutePoint,AppStatus  } from "../../base/types";
import { BaseCard } from "./base";
import { RouteCardProps, RouteCardType, RouteSettings, SmoothingPreview, SummaryCardDisplayProps, UIRouteSettings, UIStartSettings } from "./types";
import { getRouteList, useRouteList } from "../service";
import { RoutesDbLoader } from "../loaders/db";
import { valid } from "../../../utils/valid";
import { waitNextTick } from "../../../utils";
import { DownloadObserver } from "../../download/types";
import { useRouteDownload } from "../../download/service";
import { useRouteVideoResolver } from "../../sharing/client/resolver";
import type { LinkSnapshot, RouteAvailability } from "../../sharing/client/types";
import { EventLogger } from "gd-eventlog";
import { checkIsLoop, getNextVideoId, hasNextVideo, getPosition, updateSlopes} from "../../base/utils/route";
import { applySmoothing, getSmoothingGradient, isSmoothingEligible, MAX_SMOOTHING_LEVEL, SmoothingGradient } from "../../base/utils/smoothing";
import { getWorkoutList } from "../../../workouts";
import { ActivitySearchCriteria } from "../../../activities/base/repo/types";
import { checkIsNew } from "../utils";
import { useOnlineStatusMonitoring } from "../../../monitoring";
import { distanceBetween } from "../../../utils/geo";
import { getUnitConversionShortcuts, Unit } from "../../../i18n";
import { Injectable } from "../../../base/decorators";
import { useAppState } from "../../../appstate";
import { usePreviewStore } from "../../previews/store";
import { useRouteShapeStore } from "../../shapes/store";
import type { VideoListPill } from "../../video-availability/types";
import { deleteDownloadedVideo } from "../../download/delete";
import { useContainerPaths } from "../../../fileaccess/container/service";
import { trimTrailingSlashes } from "../../../utils/string";


export const DEFAULT_TITLE = 'Import Route';
export const DEFAULT_FILTERS = [
    { name: 'Routes', extensions: ['gpx', 'epm', 'xml','rlv','pgmf'] },
    { name: 'Tracks', extensions: ['gpx'] },
    { name: 'RLV: ErgoPlanet', extensions: ['epm'] },
    { name: 'RLV: Incyclist, KWT, Rouvy,Virtualtrainer ', extensions: ['xml'] },
    { name: 'RLV: Tacx', extensions: ['rlv','pgmf'] }

];

class ConvertObserver extends Observer {  

    protected conversion?:Observer
    constructor() {
        super()
    }

    setConversion(conversion:Observer) {
        this.conversion = conversion
    }

    stop() {
        if (this.conversion)
            this.conversion.stop()
    }

}

export class RouteCard extends BaseCard implements Card<Route> {

    protected downloadObserver?: DownloadObserver;
    protected convertObserver?: ConvertObserver;
    protected route: Route
    protected list?:CardList<Route> 
    protected deleteable:boolean
    protected startSettings?:RouteSettings
    protected cardObserver = new Observer()
    protected deleteObserver?: PromiseObserver<boolean>
    protected ready:boolean
    protected logger:EventLogger
    protected cntActive: number=0
    protected smoothingPreview?: {key:string, points:Array<RoutePoint>, elevation?:number, gradient:SmoothingGradient}
    /** iOS/iCloud list badge, cached here so it survives every emitUpdate() snapshot regardless
     *  of who triggers it - see architecture.md §3.7.1. Set only via setVideoPill(). */
    protected videoPill?: VideoListPill
    protected availabilityProps?: Record<string, unknown>
    protected availabilityKey?: string

    constructor(route:Route, props?:{list?: CardList<Route>} ) {
        super()
        const {list} = props||{};

        this.route = route
        this.list = list
        this.deleteable = false;

        const descr = this.getRouteDescription()
        if (descr.source || descr.isLocal)
            this.deleteable = true;

        this.ready = !descr.hasVideo || (descr.hasVideo && descr.previewUrl!==undefined)
        this.initialized = false;
        this.logger = new EventLogger('RouteCard')

    }

    canStart(status?:AppStatus) {
        try {
            const {isOnline} = status??{}
            const route = this.route?.description
            if (!route)
                return false

            // the video can only come from a computer, and the details must be on this device or loadable from it
            if (route.linkShared)
                return this.getAvailability().canStart

            if (!route.hasVideo || !(route.isLocal||route.isDownloaded) || route.videoUrl?.startsWith('http'))
                return isOnline || (route.hasVideo && this.hasLinkSource(route))

            // requiresDownload describes the route, not its current state - it stays true after the
            // video has been downloaded. Without the isDownloaded guard an already-downloaded video
            // stays gated on connectivity, even though it plays entirely from local storage.
            if (route.requiresDownload && !route.isDownloaded)
                return isOnline

            return true
        }
        catch(err:any) {
            this.logError(err, 'canStart')
            return false
        }
    }

    getRepo() {
        return new RoutesDbLoader()
    }
    setList(list:CardList<Route>) {
        this.list = list
    }

    verify() {
        try {
            if (this.previewMissing())
                this.createPreview().catch( err=>{ this.logError(err,'verify') })
        }
        catch(err:any) {
            this.logError(err,'verify')
        }
    }

    protected async isVideoMissing() {
        const exists = await this.videoExists()
        return !exists
    }

    /**
     * The video check that runs while the route details are shown: switches an AVI route to its MP4,
     * if there is one, and then tells whether the video of the route is missing
     */
    protected async checkVideo():Promise<boolean> {
        try {
            const mp4Url = await this.findMp4ForAvi()
            if (mp4Url)
                await this.replaceVideo(mp4Url)
        }
        catch(err:any) {
            this.logError(err,'checkVideo')
        }
        return this.isVideoMissing()
    }

    /** @returns the url of an MP4 that is stored next to the local AVI video of this route and has the same name */
    protected async findMp4ForAvi():Promise<string|undefined> {
        const videoUrl = this.getRouteDescription().videoUrl ?? this.getRouteData()?.video?.url
        const videoPath = fileUrlToPath(videoUrl)
        if (!videoPath?.toLowerCase().endsWith('.avi'))
            return

        const {fs,path} = getBindings()
        const dir = path.parse(videoPath).dir

        // the folder is gone, e.g. because the drive is not connected: there is nothing to look at and this is not an error
        if (await fs?.existsDir?.(dir) === false)
            return

        const files = await fs?.readdir?.(dir)

        return findMp4Replacement(videoUrl, files ?? [])
    }

    /** Lets the route use another MP4 file as its video and saves that change */
    protected async replaceVideo(url:string):Promise<void> {
        const descr = this.getRouteDescription()

        // the stored details have to be changed as well: when they are loaded, their url wins over the description
        if (!this.getRouteData())
            await getRouteList().getRouteDetails(descr.id)

        const details = this.getRouteData()
        if (!details?.video)
            return

        descr.videoUrl = url
        descr.videoFormat = 'mp4'
        details.video.file = undefined
        details.video.url = url
        details.video.format = 'mp4'

        this.logger.logEvent({message:'using mp4 instead of avi', route:descr.title, file:this.fileNameOf(url)})
        await this.save()
        this.emitUpdate()
    }

    async videoExists():Promise<boolean> {
        const descr = this.getRouteDescription()
        if (!descr?.hasVideo || descr?.videoUrl===undefined)
            return false

        return this.urlExists(descr.videoUrl)
    }

    /**
     * Brings back the download state of a route whose video file is on disk, but whose description
     * was persisted without it (the repo write that carried the completed download used to get lost
     * when it overlapped the previous one). The details record was written independently and still
     * points to the local file, which is what gives the state away.
     *
     * Only acts if that file is really there, so a download that was removed in the meantime is
     * not mistaken for one that was lost.
     */
    async recoverDownloadState():Promise<boolean> {
        const descr = this.getRouteDescription()
        const localUrl = normalizeFileUrl(this.getRouteData()?.video?.url)

        if (!descr?.hasVideo || descr.isLocal || descr.isDownloaded)
            return false
        if (!localUrl || !(localUrl.startsWith('video:///') || localUrl.startsWith('file:///')))
            return false

        // The remote source the file was downloaded from. A download is the only thing that leaves a
        // local file named after it, so this keeps a video the user picked for the route themselves
        // from being taken for a download. (On mobile the description's videoUrl may already have been
        // pointed to the local file when the details were loaded, hence not looking at it alone.)
        const remote = [descr.downloadUrl, descr.originalVideoUrl, descr.videoUrl].find( u=>u?.startsWith('http'))
        if (!remote || this.fileNameOf(remote)!==this.fileNameOf(localUrl))
            return false
        if (!(await this.urlExists(localUrl)))
            return false

        descr.originalVideoUrl ??= remote
        descr.downloadUrl ??= remote
        descr.videoUrl = localUrl
        descr.isDownloaded = true

        await this.save()
        this.emitUpdate()
        return true
    }

    protected fileNameOf(url:string):string {
        const name = url.split('?')[0].split(/[\\/]/).pop() ?? ''
        return this.cleanupEncoding(name)
    }

    protected async urlExists(videoUrl:string|undefined):Promise<boolean> {
        if (!videoUrl)
            return true

        // The stored URL is normally percent-encoded (encodeURI in the URL builders), but URLs
        // that came from a platform file listing may already be decoded. fs.existsFile() needs
        // the real path, so check the decoded spelling first and fall back to the raw one - a
        // decoded name that literally contains e.g. "%20" must still be found.
        // fileUrlToPath decodes before it removes the leading slash of a Windows drive-letter path:
        // separators can be encoded too (file:///P:%5CVideos%5Ca.mp4).
        const decoded = fileUrlToPath(videoUrl)

        // local file
        if (decoded) {
            if (await this.fileExists(decoded))
                return true
            const raw = fileUrlToPath(videoUrl, false)
            return raw!==decoded ? await this.fileExists(raw!) : false
        }
        return true;
    }

    protected async fileExists(path:string):Promise<boolean> {

        const fs = getBindings().fs
        if (!fs) return true
        
        return fs.existsFile(this.getContainerPaths().rebaseOnRead(path,'fileExists'))
    }

    /**
     * Whether the download of this route might have been reset although the video is still on
     * disk: a route with a remote video that is not marked as downloaded. Description only.
     */
    isRecoveryCandidate():boolean {
        const descr = this.getRouteDescription()
        if (!descr?.hasVideo || descr.isLocal || descr.isDownloaded)
            return false
        return this.getRemoteSource()!==undefined
    }

    /**
     * true while the stored paths are being repaired and this route might get its download back
     * by that repair. Until then, the route must neither be started nor downloaded again.
     */
    isRepairPending():boolean {
        return this.getContainerPaths().isRepairing() && this.isRecoveryCandidate()
    }

    /**
     * Brings back the download of a route whose download was reset, if a file with the name of the
     * remote video is still in the download folder
     *
     * @param folder the app's download folder
     * @param anySource also restore routes that only have the url of the video on the server (e.g. a route that was
     * replaced by a new version of the route), not only routes that remember the source of their download
     * @returns true if the download has been restored
     */
    async relocateDownload(folder:string, anySource:boolean=false):Promise<boolean> {
        const fs = getBindings()?.fs
        const remote = anySource ? this.getFolderSource() : this.getRemoteSource()
        if (!fs || !folder || !remote || (!anySource && !this.isRecoveryCandidate()))
            return false

        const name = this.fileNameOf(remote)
        if (!name)
            return false

        const path = `${trimTrailingSlashes(folder)}/${name}`
        if (!(await fs.existsFile(path)))
            return false

        const descr = this.getRouteDescription()
        if (!this.getRouteData())
            await getRouteList().getRouteDetails(descr.id)

        const url = buildVideoUrl(path)
        descr.originalVideoUrl ??= remote
        descr.downloadUrl ??= remote
        descr.videoUrl = url
        descr.isDownloaded = true

        const details = this.getRouteData()
        if (details?.video) {
            details.video.file = undefined
            details.video.url = url
        }

        await this.save()
        getRouteList().logEvent({message:'preload route updated', route:descr.title, reason:'download relocated'})
        this.emitUpdate()
        return true
    }

    /**
     * @returns the name of the file that a download of this route is stored as, if the route could have lost its download
     */
    getDownloadFileName():string|undefined {
        const remote = this.getFolderSource()
        return remote ? this.fileNameOf(remote) : undefined
    }

    /**
     * The server source of a route that could have lost its download. Unlike `getRemoteSource()` this also
     * looks at `videoUrl`: a route that was replaced by a new version of the route has nothing else left.
     */
    protected getFolderSource():string|undefined {
        const descr = this.getRouteDescription()
        if (!descr?.hasVideo || descr.isLocal || descr.isDownloaded || descr.linkShared)
            return undefined
        return [descr.downloadUrl, descr.originalVideoUrl, descr.videoUrl].find( url => url?.startsWith('http'))
    }

    protected getRemoteSource():string|undefined {
        const descr = this.getRouteDescription()
        return [descr?.downloadUrl, descr?.originalVideoUrl].find( url => url?.startsWith('http'))
    }

    cleanupEncoding(path:string):string {
        try {
            path = decodeURIComponent(path)
        }
        catch { /**/ }
        return path
    }

    previewMissing() {
        try {
            const descr = this.getRouteDescription()
            // a pending copy means the source is not readable right now: a screenshot attempt
            // would run against a video we also cannot read
            if (valid(descr.previewSource))
                return false
            return descr.hasVideo && !valid(descr.previewUrl)
        }
        catch(err:any) {
            this.logError(err,'previewMissing')
        }
    }

    setInitialized(init:boolean) {
        try {
            const prev=this.initialized
            this.initialized= init
            if (init && !prev)
                this.emitUpdate()
        }
        catch(err:any) {
            this.logError(err,'setInitialized')
        }
    
    }

    setVisible(visible: boolean): void {

        try {
            const prev = this.visible
            this.visible = visible
            if (visible!==prev)
                this.emitUpdate()
        }
        catch(err:any) {
            this.logError(err,'setVisible')
        }
    
    }

    reset(onlyObserver:boolean = false) {
        try {
            if (!onlyObserver)
                super.reset()
            this.cardObserver.reset()
        }
        catch(err:any) {
            this.logError(err,'reset')
        }

    }

    getData(): Route { 

        this.verifyRoute(this.route)

        return this.route
    }


    setData(data: Route) { 
        try {
            const old = this.route
            this.route = data
            if (this.ready && this.getRouteDescription().previewUrl===undefined ) {
                this.getRouteDescription().previewUrl = old.description.previewUrl
            }
        }
        catch(err:any) {
            this.logError(err,'setData')
        }

    }

    getRouteDescription(): RouteInfo {         
        return this.route?.description||{}        
    }

    getRouteData(): RouteApiDetail {return this.route?.details}

    setRouteData(details:RouteApiDetail ): void {
        this.route?.addDetails(details)
    }

    getCardType(): RouteCardType {
        return 'Route';
    }

    getTitle() {
        return this.route.title

    }

    async setActiveCount( cnt:number, update:boolean = true) {
        const prev = this.cntActive??0
        this.cntActive = cnt??0
        if (update && prev!==this.cntActive) {
            await waitNextTick()
            this.emitUpdate()
        }
    } 


    getDisplayProperties(): SummaryCardDisplayProps {
        const [C,U] = getUnitConversionShortcuts()


        try {
            const descr = this.getRouteDescription()
            const details = this.getRouteData()
            const country = descr?.country??details?.country
            const countryISO = country==='UK' ? 'GB' : country

            // bugfix: some legacy routes had localizedTitle as String
            if ( typeof(descr.localizedTitle)==='string') {
                descr.localizedTitle = { en:descr.localizedTitle}
                this.save().catch( err=>{ this.logError(err,'getDisplayProperties') })
            }

            let points = details?.points ?? descr.points
            if (points && !Array.isArray(points)) {
                points = undefined
            }

            const isNew = checkIsNew(descr);
            const loaded = details!==undefined

            const loading = this.deleteObserver!==undefined

            const totalDistance = descr.distance===undefined ? undefined : {
                value: C( descr.distance,'distance',{digits:1}),
                unit: U('distance')
            }
            const totalElevation = descr.elevation===undefined ? undefined : {
                value: C(descr.elevation,'elevation',{digits:0}),
                unit: U('elevation')
            }


            return {...descr, initialized:this.initialized, loaded,ready:true,state:'loaded',visible:this.visible,isNew,
                    totalDistance,totalElevation,
                    canDelete:this.canDelete(), points, loading, title:this.getTitle(),
                    observer:this.cardObserver, cntActive:this.cntActive, country:countryISO,
                    videoPill:this.videoPill, ...this.availabilityProps, shape:this.getRouteShapeStore().get(descr.id)}
        }
        catch(err:any) {
            this.logError(err,'getDisplayProperties')

            // avoid linting issue
            return null as any as SummaryCardDisplayProps
        }
        
    }

    getMarkers(settings?:RouteSettings):Array<RoutePoint> {
        const markers:Array<RoutePoint> = []
        try {
            const startSettings = settings || this.getSettings()
            this.adjustStartPosAvi(startSettings)

            const startDistance = startSettings.startPos??0
            const startPos = getPosition(this.route, {distance:startDistance,nearest:true})
            if (startPos)
                markers.push(startPos)
        }
        catch(err:any) {
            this.logError(err,'getMarkers')            
        }
        return markers
    }

    updateMarkers(startPos?:{value:number, unit:Unit}):Array<RoutePoint> {
        const [C] = getUnitConversionShortcuts()
        

        const markers:Array<RoutePoint> = []
        try {
            if (startPos!==undefined && startPos!==null) {
                const startDistance = C( startPos.value,'distance', {from: startPos.unit,to:'m'} )
                const position = getPosition(this.route, {distance:startDistance,nearest:true})
                if (position) {
                    markers.push(position)
                }
            }
        }
        catch(err:any) {
            this.logError(err,'updateMarkers')            
        }
        return markers


    }

    getId(): string {
        return this.route?.description?.id
    }

    enableDelete(enabled:boolean=true) {
        this.deleteable = enabled
    }

    canDelete() {
        try {
            // a route that exists only because a computer shares it has nothing local to delete (without a local copy)
            if (this.route?.description?.linkShared && !this.hasLocalCopy())
                return false
            return this.deleteable
        }
        catch(err:any) {
            this.logError(err,'canDelete')
            return false
        }
    }

    /**
     * Where the route can be played from, from cached state only (never a request).
     *
     * @param links the state of the computers, when it was already read for a whole list
     */
    getAvailability(links?: LinkSnapshot): RouteAvailability {
        try {
            return this.getVideoResolver().getRouteAvailability(this.getRouteDescription(), { hasDetails: valid(this.getRouteData()), links })
        }
        catch(err:any) {
            this.logError(err,'getAvailability')
            // fallback: the route can not be played from anywhere
            return { canStart: false, availability: 'unavailable', unavailableReason: 'noSource' }
        }
    }

    /** true if the video of the route is a file on this device */
    hasLocalCopy(): boolean {
        try {
            const descr = this.route?.description
            return !!descr?.isDownloaded && !!descr.videoUrl && !descr.videoUrl.startsWith('http')
        }
        catch(err:any) {
            this.logError(err,'hasLocalCopy')
            return false
        }
    }



    openSettings():RouteCardProps {

        const [C,U] = getUnitConversionShortcuts()

        const settings =this.getSettings();
        this.adjustStartPosAvi(settings)

        const uiSettings:UIRouteSettings = {
            ...settings,
            startPos: { value: C(settings.startPos,'distance',{digits:1}), unit: U('distance') },
            endPos: settings.endPos===undefined ? undefined : { value: C(settings.endPos,'distance',{digits:1}), unit: U('distance') }
        }


        const workouts = getWorkoutList()
        const isOnline = this.getOnlineStatusMonitoring().onlineStatus
        let canStart = this.canStart( {isOnline})
        const descr  = this.getRouteDescription()

        let videoMissing;
        let videoChecking = false
        const repairing = this.isRepairPending()

        if (repairing) {
            // the stored paths are being repaired, which might bring the download of this route back:
            // neither start nor offer a download until it is known
            canStart = false
            videoChecking = true
            this.getContainerPaths().prioritise(descr.id)
            videoMissing = this.getContainerPaths().whenRepaired().then( ()=> this.checkVideo())
        }
        else if (this.isMobile() ) {

            // TODO:  final solution

            // temporary fix as long we haven't implemented a local 
            canStart = canStart && (descr?.isLocal || (!descr.requiresDownload ||descr?.isDownloaded) || this.hasLinkSource(descr))

        }
        else if (descr?.hasVideo && (descr?.isLocal||descr?.isDownloaded) && !descr.linkShared ) {
            canStart = false
            videoChecking = true
            videoMissing = this.checkVideo()
        }
        

        // The route's full details are loaded lazily, so a card can legitimately be asked for its
        // settings before they have arrived. Everything derived from them is therefore provisional,
        // and `detailsAvailable` tells the caller whether it needs to read the settings again once
        // the load completes.
        const details = this.getRouteData()
        const detailsAvailable = valid(details)

        if (descr?.linkShared) {
            // the video address comes from the computer when the ride starts; availability decides
            canStart = this.getAvailability().canStart
        }
        else if (descr?.hasVideo && !descr.videoUrl && !repairing) {
            if (!detailsAvailable) {
                // Without the details there is no way to tell whether the video is reachable, so the
                // ride cannot be started yet - but it must not be reported as missing either.
                canStart = false
            }
            else if (details.video?.url) {
                canStart = false            
                videoChecking = true
                videoMissing = this.checkVideo()

            }
            else {
                canStart = false            
                videoMissing = true;
            }
            
        }

        let showLoopOverwrite, showNextOverwrite;
        let hasWorkout=true
        let showWorkoutOption=false


        try {
            showLoopOverwrite = this.route?.description?.isLoop
            const next = getNextVideoId(this.route)
            showNextOverwrite = !!next

            hasWorkout = valid(workouts.getSelected())
            showWorkoutOption = !hasWorkout

            if (showNextOverwrite) {
                const card = getRouteList().getCard(next)
                const route = card?.getData()
                if (!route || (route.description.requiresDownload && !route.description.isDownloaded)) {
                    showNextOverwrite = false
                }
            }

            if (showNextOverwrite) {
                const nextVideoEnabled = this.isMobile() ? this.getAppState().hasFeature('MOBILE_NEXT_VIDEO') : true
                if (!nextVideoEnabled) {
                    // next-video chaining is not (yet) supported on mobile: hide the option
                    // and behave as if the user had chosen to stop at the end of the current video
                    showNextOverwrite = false
                    uiSettings.nextOverwrite = true
                }
            }

        }
        catch(err:any) {
            this.logError(err,'openSettings')
        }

        const uDist = U('distance')
        const uEl   = U('elevation')
        const totalDistance = { value: C(this.route.distance,'distance',{digits:1}), unit: uDist}
        const totalElevation = { value: C(this.route.description.elevation,'elevation',{digits:0}), unit:uEl }
        const xScale = { value: C( 1, 'distance'), unit: uDist }
        const yScale = { value: C( 1, 'elevation'), unit: uEl }

        const smoothingAvailable = this.isSmoothingAvailable()

        // a stored level takes effect immediately, before the user touches the control: showing the
        // original profile while an active setting says otherwise would mean starting a ride on
        // terrain that was never displayed
        const {smoothedPoints, smoothedElevation, smoothedGradient} = this.getSmoothingPreview(uiSettings.smoothingLevel)

        return {settings:uiSettings,totalDistance, totalElevation, showLoopOverwrite,showNextOverwrite,hasWorkout,showWorkoutOption,canStart, videoChecking, videoMissing, repairing, detailsAvailable,
                xScale, yScale,
                smoothingAvailable, smoothingMaxLevel: MAX_SMOOTHING_LEVEL, smoothedPoints, smoothedElevation, smoothedGradient,
                updateStartPos: this.updateStartPos.bind(this),
                updateMarkers: this.updateMarkers.bind(this)
        }

    }

    updateStartPos(p:number|RoutePoint, data:UIStartSettings ) : UIStartSettings|null {

        const [C,U] = getUnitConversionShortcuts()


        if (p===undefined || p===null)
            return null

        let value
        if (typeof p==='number')
            value = p
        else  {
            const point:RoutePoint = p
            value = C( point.routeDistance, 'distance')??0
        }

        if (data?.startPos.value===value)
            return null;

        const startPos = { value, unit: U('distance')??'m' }

        const updated = { ...data}
        updated.startPos = startPos       
        
        this.adjustStartPosAvi(updated)
        
        delete updated.endPos
        delete updated.segment
        return updated

    }

    changeSettings(props:RouteSettings|UIRouteSettings):void {

        const [C,U] = getUnitConversionShortcuts()

        const isUI = typeof props.startPos !== 'number'
        

        try {
            
            delete (props as any).prevRides

            if (isUI) {
                const  uiProps  = props as UIRouteSettings
                const {realityFactor, segment, showPrev, loopOverwrite,nextOverwrite,smoothingLevel} = uiProps

                const startPos:number= C(uiProps.startPos.value,'distance',{from:U('distance'), to:'m'})??0
                const endPos:number|undefined= uiProps.endPos===undefined ? undefined : C(uiProps.endPos.value,'distance',{from:U('distance'), to:'m'})
                
                this.startSettings = {
                    ...this.startSettings,
                    startPos, endPos, realityFactor, segment, showPrev, loopOverwrite,nextOverwrite,
                    // an explicit `undefined` here (e.g. a caller with no opinion on smoothing)
                    // would otherwise overwrite the spread above and silently reset the route's
                    // stored level to "off" without the user touching the control - this was a
                    // real defect (opening an activity's route from the activity list reset it).
                    // `??` only falls through on null/undefined, so an explicit 0 ("off", e.g.
                    // from Ride Again on an unsmoothed activity) is still preserved as 0.
                    smoothingLevel: smoothingLevel ?? this.startSettings?.smoothingLevel
                }
            }
            else {
                const {startPos, endPos, realityFactor, segment, showPrev,loopOverwrite,nextOverwrite,smoothingLevel} = props as RouteSettings

                this.startSettings = {
                    ...this.startSettings,
                    startPos, endPos, realityFactor, segment, showPrev, loopOverwrite,nextOverwrite,
                    smoothingLevel: smoothingLevel ?? this.startSettings?.smoothingLevel
                }

            }
            

            // update User Settings
            const userSettings = useUserSettings()
            const key = this.buildSettingsKey();

            userSettings.set(key,{...this.startSettings},true)

            // bugfix: prevRides were added in previous versions. We need to delete them as they would blow up settings.json
            userSettings.set( key+'.prevRides',null,true)

        }
        catch(err:any) {
            this.logError(err,'changeSettings')
        }
            
    }

    /**
     * Computes the elevation profile this route would have at a given smoothing level.
     *
     * This is a pure query: it never writes to the user settings, so the UI can let the user
     * compare levels freely and only persist the choice (via {@link changeSettings}) when the
     * ride is actually started.
     *
     * Returns an empty result - never throws - when there is nothing to show: the feature is
     * turned off, the route is not eligible, the level is 0/absent, or the transform failed.
     *
     * @param level smoothing level; 0 or absent means off
     * @returns the preview points and the elevation gain they add up to, or `{}`
     */
    getSmoothingPreview(level?:number):SmoothingPreview {
        const none:SmoothingPreview = {}

        try {
            if (!Number.isFinite(level) || level<1)
                return none

            if (!this.isSmoothingAvailable())
                return none

            const key = `${this.getRouteDescription()?.id}:${Math.round(level)}`

            if (this.smoothingPreview?.key!==key) {
                const smoothed = applySmoothing(this.route, level)
                const points = smoothed?.points

                if (!points?.length)
                    return none

                const elevation = smoothed.description?.elevation ?? smoothed.details?.elevation
                const routeElevation = this.route.description?.elevation ?? this.route.details?.elevation

                this.smoothingPreview = {
                    key,
                    points,
                    // in metres, as stored on the route; the display unit is applied per call, so a
                    // change of unit preference is picked up without invalidating the cache
                    elevation,
                    gradient: getSmoothingGradient(this.route.points, points, routeElevation, elevation)
                }
            }

            const {points:smoothedPoints, elevation, gradient} = this.smoothingPreview
            const [C,U] = getUnitConversionShortcuts()

            return {
                smoothedPoints,
                smoothedElevation: Number.isFinite(elevation)
                    ? { value: C(elevation,'elevation',{digits:0}), unit: U('elevation') }
                    : undefined,
                smoothedGradient: gradient
            }
        }
        catch(err:any) {
            this.logError(err,'getSmoothingPreview')
            return none
        }
    }

    /** true when the smoothing control may be offered for this route */
    protected isSmoothingAvailable():boolean {
        return isSmoothingEligible(this.route)
    }

    /**
     * The previous-rides comparison criteria for this route, given the settings currently being
     * previewed. Owned here, not duplicated per UI, because building it correctly requires
     * isSmoothingAvailable() - the actual eligibility rule - which callers must not reconstruct
     * themselves; that would be a *how* decision leaking out of the *what* decision this class
     * already owns.
     *
     * A prediction, not a fact: no ride copy exists yet at this point, so the smoothing level
     * here mirrors what buildRideRoute() would end up applying (0 when the route is not actually
     * eligible) rather than the raw previewed value. `initPrevActivities()` (in-ride) builds its
     * own criteria instead of calling this: it has the fact, via getAppliedSmoothingLevel(), and
     * using a prediction there would be a regression, not a simplification.
     */
    getPrevRidesFilter(settings:UIStartSettings):ActivitySearchCriteria {
        const routeHash = this.getRouteDescription()?.routeHash
        // routeId only stands in when there is no hash to match on - sending both would AND them
        // together, which could rule out a legitimate match rather than widen the search.
        const routeId = routeHash ? undefined : this.getRouteDescription()?.id
        const smoothingLevel = this.isSmoothingAvailable() ? (settings.smoothingLevel ?? 0) : 0

        return {
            routeHash,
            routeId,
            startPos: settings.startPos,
            endPos: settings.endPos,
            realityFactor: settings.realityFactor,
            smoothingLevel,
        }
    }

    protected adjustStartPosAvi(settings:RouteSettings|UIStartSettings) {
        try {
            if (this.route.description.videoFormat==='avi') {
                settings.startPos = 0
            }

            if (this.route.details?.video?.format==='avi') {
                settings.startPos = 0
            }
        }
        catch(err:any) {
            this.logError(err,'adjustStartPosAvi')
        }
    }

    async save():Promise<void> {
        try {
            return await this.getRepo().save(this.route)        
        }
        catch(err:any) {
            this.logError(err,'save')
        }
        
    }

    delete(props?:{enforced?:boolean,source:'user'|'system'}):PromiseObserver<boolean> {
        const {enforced,source='user'} = props??{}

        try {
           
            this.logger.logEvent({message: 'delete card',card:this.getTitle()})
            const service = getRouteList()
            service.unselectCard(this)

            // already deleting
            if (this.deleteObserver)
                return this.deleteObserver

            this.deleteObserver = new PromiseObserver< boolean> ( this._delete(enforced,source) )
            return this.deleteObserver
        }
        catch(err:any) {
            this.logError(err,'delete')
        }

    }

    protected async _delete(enforced?:boolean,source:'user'|'system'='user'):Promise<boolean> {

        // let the caller of delete() consume an intialize the observer first
        await waitNextTick()
        let deleted:boolean = false

        try {

            this.deleteObserver.emit('started')
            this.emitUpdate()

            if (enforced) {
                await this.deleteRoute()
                getRouteList().forgetRoute(this.route)
            }

            else if ( this.list.getId()==='myRoutes') {

                const route:RouteInfo = this.getRouteDescription()

                if (route.isDownloaded) {
                    // removes the downloaded video file and resets the download
                    await this.deleteDownload()

                    this.deleteFromUIList()
                    this.enableDelete(false)
                    getRouteList().addCardAgain(this)
                    return true
                }
                else if (!route.isLocal) {
                    await this.markDeleted()    

                }
                else {
                    await this.deleteRoute()
                    getRouteList().forgetRoute(this.route)
                } 
                    

            }
            else {
                await this.markDeleted()
            }

            
            // remove from list in UI
            this.deleteFromUIList();
    
            // delete route related user settings
            this.deleteRouteUserSettings();
            this.logger.logEvent({message: 'card deleted',card:this.getTitle()})

            getRouteList().emitLists('updated',{log:true,source});
            deleted =true;   
        }
        catch {
            deleted =  false
        }
        finally {
            this.deleteObserver?.emit('done',deleted)
            waitNextTick().then( ()=> {
                delete this.deleteObserver
                this.emitUpdate()
            }).catch( err=>{ this.logError(err,'_delete') })

        }

        

        return deleted

    }



    start() {
        try {
            const service = getRouteList()

            this.enforceNextVideoOverrideOnMobile()
            service.select( this.route)
            service.setStartSettings({type:this.getCardType(), ...this.startSettings})

            this.route.description.tsLastStart = Date.now()
            this.updateRoute(this.route)
        }
        catch(err:any) {
            this.logError(err,'start')
        }
    }


    cancel() {
        const service = getRouteList()
        service.unselect()

    }

    addWorkout() {
        try {
            const service = getRouteList()

            this.enforceNextVideoOverrideOnMobile()
            service.select( this.route)
            service.setStartSettings({type:this.getCardType(), ...this.startSettings})

            this.route.description.tsLastStart = Date.now()
            this.updateRoute(this.route)
        }
        catch(err:any) {
            this.logError(err,'addWorkout')
        }
    }

    // next-video chaining is not (yet) supported on mobile: regardless of what
    // this.startSettings currently holds (stale persisted value, or changeSettings()
    // never having been called), force it to behave as if the user chose to stop
    // at the end of the current video.
    protected enforceNextVideoOverrideOnMobile() {
        try {
            if (!this.isMobile())
                return;

            if (!this.startSettings || !hasNextVideo(this.route))
                return

            const nextVideoEnabled = this.getAppState().hasFeature('MOBILE_NEXT_VIDEO')
            if (!nextVideoEnabled) {
                this.startSettings.nextOverwrite = true
            }
        }
        catch(err:any) {
            this.logError(err,'enforceNextVideoOverrideOnMobile')
        }
    }

    getCurrentDownload():Observer {
        return this.downloadObserver;
    }
    getVideoDir():string {
        try {
            const settings = useUserSettings()

            const videoDir = settings.get('videos.directory',null)
            if (videoDir)
                return videoDir
        }
        catch(err:any) {
            this.logError(err,'getVideoDir')
        }
    
    }
    setVideoDir(dir:string):void {
        try {
            const settings = useUserSettings()
            settings.set('videos.directory',dir)
        }
        catch(err:any) {
            this.logError(err,'setVideoDir')
        }

    }

    async onVideoSelected(info:FileInfo) {

        const dropped = Array.isArray(info)?info[0]:info
        const ext = dropped.ext.toLowerCase()

        if (ext!=='mp4' && ext!=='avi') {
            return 'Unsupported video format - Please select MP4 or AVI'
        }
        

        const droppedUrl = normalizeFileUrl(dropped.url)
        const path = droppedUrl.replace('file:///','')
        const exists = await this.fileExists(path)
        if (!exists) {
            return 'Could not open file'
        }

        const descr = this.getRouteDescription()
        const details = this.getRouteData()
        descr.videoUrl = droppedUrl
        descr.videoFormat = ext
        details.video.file = undefined
        details.video.url = droppedUrl
        details.video.format = ext

        this.save().catch( err=>{ this.logError(err,'onVideoSelected') })


        return null

    }

    download(): Observer {
        try {        

            
            // the repair of the stored paths might bring the download back
            if (!this.downloadObserver && this.isRepairPending())
                return undefined

            if (!this.downloadObserver) {           
                
                const routeDescr = this.route?.description

                const lv = (v:any) => {
                    if (v===null) return 'null'
                    if (v===undefined) return undefined
                    return v
                }


                getRouteList().logEvent({message:'download started', route:routeDescr?.title, videoUrl:lv(routeDescr?.videoUrl), downloadUrl:lv(routeDescr?.downloadUrl)})
                const dl = this.getRouteDownload()
                this.downloadObserver = dl.download(this.route)
                this.downloadObserver
                    .on('done', this.onDownloadCompleted.bind(this))
                    .on('error',this.onDownloadError.bind(this))
            }


        }
        catch(err:any) {
            this.logError(err,'download')
        }
        return this.downloadObserver!;
    }

    

    stopDownload(immediate:boolean = false) {
        try {
            getRouteList().logEvent({message:'download stopped', route:this.route?.description?.title, })

            this.getRouteDownload().stopDownload( this.route)

            this.downloadObserver?.reset()

            if (immediate) {
                delete this.downloadObserver
            }
            else {
                sleep(5).then( ()=>{ delete this.downloadObserver}).catch( err=>{ this.logError(err,'stopDownload') })
            }
        }
        catch(err:any) {
            this.logError(err,'stopDownload')
        }
        
    }

    async deleteDownload() {
        try {
            await deleteDownloadedVideo(this.getRouteDescription(), event => this.logger.logEvent(event))

            await this.resetDownload()
        }
        catch(err:any) {
            this.logError(err, 'deleteDownload')
        }



    }

    /**
     * The video of the route was copied to this device (from a computer): from now on the route
     * plays from the local file, exactly as after a download.
     *
     * @param url the `video://` URL of the local file
     */
    async onCopiedToDevice( url:string):Promise<void> {
        try {
            await this.onDownloadCompleted(url)
        }
        catch(err:any) {
            this.logError(err,'onCopiedToDevice')
        }
    }

    protected async onDownloadCompleted( url:string) {
        try {
            getRouteList().logEvent({message:'download completed', route:this.route?.description?.title})

            // loaded before the description is changed: a download recovered after an app restart can finish
            // for a route whose details are not loaded yet
            await this.ensureRouteDetails()

            // save original video URL, in case we delete at a later point in time
            this.saveOriginalVideoUrl();

            const descr = this.getRouteDescription()
            descr.videoUrl = url;
            descr.isDownloaded = true;
            descr.tsImported = Date.now()

            this.setDetailsVideoUrl(url)

            this.updateRoute( this.route)
            sleep(5).then( ()=>{
                this.downloadObserver?.reset()
                delete this.downloadObserver
            }).catch( err=>{ this.logError(err,'onDownloadCompleted') })

            if (this.list.getId()!=='myRoutes') {
                this.list.remove(this)
                this.list = undefined
                getRouteList().addCardAgain(this)
            }
        }
        catch(err:any) {
            this.logError(err,'onDownloadComplete')
        }
    }

    // if they cannot be loaded, only the description of the route gets updated
    private async ensureRouteDetails():Promise<void> {
        if (!this.getRouteData())
            await getRouteList().getRouteDetails(this.getRouteDescription().id)
    }

    // the stored details have to be changed as well: when they are loaded, their url wins over the description
    private setDetailsVideoUrl(url:string|undefined) {
        const video = this.getRouteData()?.video
        if (!video)
            return
        video.file = undefined
        video.url = url
    }

    private saveOriginalVideoUrl() {
        const descr = this.getRouteDescription()

        descr.originalVideoUrl = descr.videoUrl
        if (!descr.downloadUrl && descr.videoUrl?.startsWith('http')) {
            descr.downloadUrl = descr.videoUrl;
        }
        this.save().catch( err=>{ this.logError(err,'saveOriginalVideoUrl') })
    }
    private restoreVideoUrl() {
        const descr = this.getRouteDescription()

        descr.videoUrl = descr.originalVideoUrl ?? descr.downloadUrl
    }

    protected async onDownloadError(err:Error) {    
        
        try {
            getRouteList().logEvent({message:'download failed', reason:err.message, route:this.route?.description?.title})
            this.downloadObserver?.stop()

            sleep(5).then( ()=>{
                this.downloadObserver?.reset()
                delete this.downloadObserver
            }).catch( err=>{ this.logError(err,'onDownloadError') })
        }
        catch(err:any) {
            this.logError(err,'onDownloadError')
        }

    }

    getCurrentConversion():Observer {
        return this.convertObserver;
    }

    convert(): Observer {
        try {
            if (this.convertObserver)
                return this.convertObserver;

            
            const video = getBindings().video
            const route = this.getRouteDescription()
            this.convertObserver = new ConvertObserver()

            // a video that is not there (e.g. its drive is not connected) cannot be converted: don't even start ffmpeg
            this.urlExists(route.videoUrl)
                .then( exists => {
                    if (!exists)
                        throw new Error('video file not found')
                    return video.convert(route.videoUrl,{enforceSlow:true})
                })
                .then( observer=> { this.monitorConversion(route, observer);})
                .catch( err => { this.handleConversionError(err)})

            process.nextTick( ()=>{this.convertObserver.emit('started') })
        }
        catch(err:any) {
            this.logError(err,'convert')
        }

        return this.convertObserver
    }

    stopConversion() {
        try {
            if (!this.convertObserver)
                return
            this.convertObserver.stop()        
            this.convertObserver.emit('done');
            setTimeout( ()=>{ this.convertObserver=undefined}, 200)
        }
        catch(err:any) {
            this.logError(err,'stopConversion')
        }

    }

    protected monitorConversion(route: RouteInfo, observer: Observer) {
        this.convertObserver.setConversion(observer)
        getRouteList().logEvent({ message: 'video conversion started', url: route.videoUrl });

        observer.on('conversion.progress', (progress) => {
            getRouteList().logEvent({ message: 'video conversion progress', progress });
            this.convertObserver.emit('progress', progress.percent ?? progress.completed);
        });

        observer.on('conversion.done', (url: string) => {
            getRouteList().logEvent({ message: 'video conversion completed', url });
            this.finishConversion({ url }).catch( err=>{ this.logError(err,'monitorConversion') });
            this.convertObserver.emit('done');
        });
        observer.on('conversion.error', (error: Error) => {
            getRouteList().logEvent({ message: 'video conversion error', error: error.message });
            this.convertObserver.emit('error', error);
            this.finishConversion({ error }).catch( err=>{ this.logError(err,'monitorConversion') });
        });
    }

    protected handleConversionError(err:Error) {
        
        process.nextTick( ()=> {
            this.convertObserver.emit('error', err);
            this.finishConversion({ error:err }).catch( fErr=>{ this.logError(fErr,'handleConversionError') });
        })

        
    }

    protected async finishConversion( result:{error?:Error,url?:string } ) {
        let {url} = result

        if (url) {
            const description = this.getRouteDescription()
            const details = this.getRouteData()

            if (url.startsWith('file:'))
                url = url.replace('file:','video:')

            description.videoUrl = url;
            description.videoFormat = 'mp4'

            details.video.file = undefined
            details.video.url = url;
            details.video.format = 'mp4'

            await this.save();
        }
        await sleep(200)
        delete this.convertObserver


    }

    /**
     * The iOS/iCloud list badge, cached as real card state (architecture.md §3.7.1) rather than
     * an ad-hoc emitUpdate() override: emitUpdate() is a complete-snapshot channel everywhere
     * else in this codebase, so a value that only ever rode along inside one caller's payload
     * would get silently erased by any of this card's other emitUpdate() callers.
     *
     * Returns whether the value actually changed, so callers only pay for an emitUpdate() when
     * it's worth one.
     */
    setVideoPill(pill?: VideoListPill): boolean {
        if (this.videoPill === pill)
            return false
        this.videoPill = pill
        return true
    }

    /**
     * Where the route plays from (`availability`, `sourceLabel`, `unavailableReason`,
     * `thumbnailLink`), computed by the page service for the whole list and kept as card state so
     * that it rides along with every snapshot. A computer coming or going then reaches the route
     * through its own observer, without the list being rendered again.
     *
     * Returns whether the value actually changed.
     */
    setAvailabilityProps(props?: Record<string, unknown>): boolean {
        const key = props ? JSON.stringify(props) : undefined
        if (this.availabilityKey === key)
            return false
        this.availabilityKey = key
        this.availabilityProps = props
        return true
    }

    /**
     * Pushes a fresh, complete set of display properties to whoever is holding this card's own
     * observer (the list item component) - the per-card channel a page service uses to reflect
     * a change without going through the page's own routes array: `RoutesTable` is memoized on
     * the route id list alone, so a prop change that leaves every id in place would never
     * re-render it, or the RouteItem inside it, if it only went through that array.
     */
    emitUpdate() {
        if (this.cardObserver)
            this.cardObserver.emit('update', this.getDisplayProperties())
    }
    emitRedraw() {
        if (this.cardObserver) {
            this.cardObserver.emit('redraw', this.getDisplayProperties())
        }

    }

    updateRoute(route:Route) {
        try {
            this.route = route
            this.save().catch( err=>{ this.logError(err,'updateRoute') })
            this.emitUpdate()
        }
        catch(err:any) {
            this.logError(err,'updateRoute')
        }

    }

    /** Remembers that the rider does not want to see the credits of the 3D world when riding this route */
    hideWorldCredits():void {
        try {
            this.startSettings = { ...(this.startSettings ?? this.getSettings()), hideWorldCredits: true }
            useUserSettings().set(this.buildSettingsKey(), { ...this.startSettings }, true)
        }
        catch(err:any) {
            this.logError(err,'hideWorldCredits')
        }
    }

    protected buildSettingsKey(legacy=false) {
        let type = 'followRoute';
        if (this.route.description.hasWorld) type = 'world';
        else if (this.route.description.hasVideo) type = 'video';
        const id = legacy ? this.route.description.legacyId : this.route.description.id;
        const key = `routeSelection.${type}.prevSetting.${id}`;
        return key;
    }

    protected async createPreview() {    
        
        const descr = this.getRouteDescription()
        await useRouteList().createPreview( descr )
        this.ready = true;
        this.updateRoute(this.route)
        
    }

    protected deleteRouteUserSettings() {
        const key = this.buildSettingsKey();
        useUserSettings().set(key, null);
    }

    protected deleteFromUIList() {
        if (this.list) {
            this.list.remove(this);
        }
    }

    protected async markDeleted():Promise<void> {
        const descr = this.getRouteDescription()
        descr.isDeleted = true

        await this.save();
        this.emitUpdate()
    }

    async resetDownload():Promise<void> {
        await this.ensureRouteDetails()

        const descr = this.getRouteDescription()
        descr.isDownloaded = false

        
        this.restoreVideoUrl()
        // a route that exists because of a computer keeps its place in the list
        if (!descr.linkShared)
            descr.tsImported = null
        this.setDetailsVideoUrl(descr.videoUrl)


        if (this.downloadObserver) {
            this.downloadObserver.stop()
            process.nextTick( ()=>{delete this.downloadObserver})
        }

        await this.save();
        this.emitUpdate()

    }

    protected async deleteRoute():Promise<void> {
        this.getRouteDownload().forgetDownload(this.route)
        await this.getRepo().delete(this.route)
        await this.getPreviewStore().release(this.route.description.id)
        await this.getRouteShapeStore().delete(this.route.description.id)
    }

    protected logError( err:Error, fn:string) {
        this.logger.logEvent({message:'error', error:err.message, fn, stack:err.stack})
    }
    
    protected getSettings():RouteSettings {
        this.startSettings = { startPos: 0, realityFactor: 100, type: this.getCardType() };

        try {
            // read vaues from User Settings
            let migrate = false;

            const legacy = this.buildSettingsKey(true);
            const legacySettings = useUserSettings().get(legacy, null);
            if (legacySettings) {
                this.startSettings = legacySettings;
                migrate = true;
            }


            const key = this.buildSettingsKey();
            const startSettings = useUserSettings().get(key, null);
            if (startSettings) {
                this.startSettings = startSettings;
            }


            if (migrate) {
                // TODO: uncomment next line, once feature toggle NEW_ROUTES_UI has been removed
                //useUserSettings().set(legacy,null)
                useUserSettings().set(key, this.startSettings);

            }
        }
        catch(err:any) {
            this.logError(err, 'getSettings');
        }
        return this.startSettings
    }

    protected verifyRoute(route:Route) {
        if (route.description.isLoopVerified)
            return;
        
        if ( checkIsLoop(route) ) {
            const points = route.details?.points??[]
            if (!points.length)
                return;

            const p0 = points[0]
            const pN = points.at(-1)
            const distance = Math.abs(distanceBetween(p0,pN))
            const slope = (points[0].elevation-points.at(-1).elevation)/ distance * 100

            if (Math.abs(slope)>1){
                this.logger.logEvent({message:'Loop elevation profile adjusted', route: route.description.title})
                updateSlopes(route.details.points)
                route.description.isLoopVerified = true
            }

        }
    }

        
    protected isMobile():boolean {
        const {appInfo} = this.getBindings()

        // istanbul ignore next
        if (!appInfo) {
            return false
        }
        const channel = appInfo.getChannel()
        return channel==='mobile'
    }

    @Injectable
    protected getBindings() {
        return getBindings()
    }

    /** true if a connected paired computer is known to have the video (cached state only, never a request) */
    protected hasLinkSource(descr: RouteInfo): boolean {
        try {
            return this.getVideoResolver().hasLinkSource(descr)
        }
        catch(err:any) {
            this.logError(err,'hasLinkSource')
            return false
        }
    }

    @Injectable
    protected getVideoResolver() {
        return useRouteVideoResolver()
    }

    @Injectable
    protected getOnlineStatusMonitoring() {
        return useOnlineStatusMonitoring()
    }

    @Injectable
    protected getAppState() {
        return useAppState()
    }

    @Injectable
    protected getContainerPaths() {
        return useContainerPaths()
    }

    @Injectable
    protected getPreviewStore() {
        return usePreviewStore()
    }

    @Injectable
    protected getRouteShapeStore() {
        return useRouteShapeStore()
    }

    protected getRouteDownload() {
        return useRouteDownload()
    }

}
