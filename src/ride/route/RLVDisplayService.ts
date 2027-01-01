import { ActivityUpdate } from "../../activities/ride/types";
import { getBindings } from "../../api";
import { Injectable } from "../../base/decorators";
import { Observer } from "../../base/types";
import { getCoachesService } from "../../coaches";
import { LocalizationService, useLocalization } from "../../i18n";
import { concatPaths } from "../../maps/MapArea/utils";
import { correctDistanceValues, getNextVideoId, hasNextVideo, RouteListService, useRouteList, validateRoute } from "../../routes";
import { Route } from "../../routes/base/model/route";
import { useRouteVideoResolver } from "../../routes/sharing/client/resolver";
import { RouteInfoText, RoutePoint } from "../../routes/base/types";
import { distanceBetween } from "../../utils/geo";
import { ConnectionSpeedMeter, VideoConversion, VideoSyncHelper, isAudibleRate, resolvePlaybackUrl } from "../../video";
import { VideoSourceType } from "../../video/types";
import { CurrentPosition, CurrentRideDisplayProps, InfotextDisplayProps, OverlayDisplayProps, RLVDisplayProps, StartContentInfo, VideoDisplayProps, VideoSourceLostProps, VideoSegmentProps } from "../base";
import { RouteDisplayService } from "./RouteDisplayService";
import { scrubTokens } from '../../utils/scrub'

/**
 * Video state tracking for playback synchronization.
 * @internal
 */
type VideoState = {
    observer?: Observer
    id?:string,
    source?: string|VideoConversion
    error?: string
    playback?: 'native' | 'converted'
    tsAdded?: number
    tsLoaded?: number
    /** seconds of video buffered beyond the playback position, as last reported by the player */
    bufferedAhead?: number
    loaded?: boolean
    route?: Route
    syncHelper?: VideoSyncHelper
    /** bytes, only known for remote videos that are or were active */
    fileSize?: number
    isCurrent: boolean
    isInitial: boolean
    buffering?:string
    bufferTime?: number
    convertPct?: number
    convertSeconds?: number
    /** the paired computer the video is streamed from; set only while the source is a computer */
    linkId?: string
    /** the one fallthrough to the next source after a failed initial load has been used */
    fellThrough?: boolean
    next?: VideoState
    info?: Array<{start:number, stop:number, props:InfotextDisplayProps}>
}

/** how long the UI is told that the computer the video is streamed from stopped delivering it */
const SOURCE_LOST_NOTICE_MS = 10000

/**
 * Service for managing video playback synchronized with route position.
 *
 * Extends RouteDisplayService to provide video-specific functionality for route-based
 * virtual cycling with video content. Handles video playback synchronization, multiple
 * video segments, and video event management.
 *
 * @emits state-update - When display state changes (video loaded, progress updated, etc)
 * @emits route-updated - When route is modified (e.g., when switching to next video segment)
 */
export class RLVDisplayService extends RouteDisplayService {

    protected currentVideo: VideoState
    protected videos: Array<VideoState>
    protected offset: number
    protected isInitialized: boolean
    /** false while the playback rate is outside the range in which the audio sounds natural */
    protected audibleRate: boolean = true
    protected infotext?: InfotextDisplayProps
    protected sourceLost?: VideoSourceLostProps
    protected sourceLostTimer?: ReturnType<typeof setTimeout>
    protected videosInitialized: boolean = false
    protected startTime: number
    protected isVideoPaused: boolean = false

    
    


    protected slowConnectionNotice?: {ts:number}
    protected slowConnectionReported = false
    protected speedMeter?: ConnectionSpeedMeter

    constructor() {
        super()
        this.isInitialized = false
    }

    /**
     * Initializes the view for video display.
     *
     * Sets up initial video state and loads the original route video asynchronously.
     * Emits 'state-update' event when video initialization completes.
     *
     * @fires state-update When videos are fully initialized
     */
    initView(): void {
        this.currentVideo = undefined
        this.videos = []
        this.audibleRate = true
        delete this.startTime
        delete this.slowConnectionNotice
        this.slowConnectionReported = false

        this.addVideo(this.getRouteList().getRideRoute(), true).then( ()=>this.measureConnectionSpeed() ).then( ()=>{
            this.videosInitialized = true
            this.emit('state-update')
        }).catch( err=>{ this.logError(err,'initView') })

        this.isInitialized = true
        this.offset = 0
    }

    /**
     * Retrieves overlay properties for display elements.
     *
     * @param overlay - Type of overlay (e.g., 'map')
     * @param props - Current ride display properties
     * @returns Overlay properties with show property based on route GPX availability
     */
    getOverlayProps(overlay, props: CurrentRideDisplayProps):OverlayDisplayProps {
        const res = super.getOverlayProps(overlay, props)

        if (overlay==='map') {
            res.show = this.currentRoute.description.hasGpx
        }
        return res
    }


    protected async addVideo( route:Route, isCurrent?:boolean, parent?:VideoState):Promise<void> {
        try {

            const videoRoute = route.clone()
            const observer = new Observer()
            const video:VideoState = {isCurrent,isInitial:isCurrent,route:videoRoute, loaded:false,observer, tsAdded:Date.now()}

            if (this.canUseLinkSource(video))
                await this.applyLinkSource(video)
            this.initVideoSource(video)    

            
            const loopMode = isCurrent && this.isLoopEnabled()       
            const startPos = isCurrent ? this.startSettings?.startPos??0 : 0

            if (video.playback==='converted') {
                const conversion = video.source as VideoConversion
                conversion.setStartPos(startPos)

            }

            video.syncHelper = new VideoSyncHelper(videoRoute, startPos,{loopMode,observer, videoSource:this.getVideoSourceType(video)} )
            observer.on('slow-connection', this.onSlowConnection.bind(this))
            this.videos.push(video)

            if (isCurrent) {
                this.currentVideo = video
            }        

            if (videoRoute.details?.infoTexts?.length > 0) {
                video.info = videoRoute.details.infoTexts.map(info => {
                    const start = video.syncHelper.getVideoTimeByPosition(info.distance)
                    const stop = start+5

                    return {
                        start,
                        stop,
                        props: {
                            text: this.getLocalizedText(info),
                            routeDistance: info.distance
                        }
                    }
                })
            }

            if (parent) {
                parent.next = video
            }

            await this.checkForAdditionalVideos(videoRoute)
                

            const nextId = getNextVideoId(videoRoute)

            this.logEvent({message: 'video added', id: videoRoute.description.id, title: videoRoute.description.title, segmentDistance: videoRoute.description.distance,next:nextId, src:video?.source})
        }
        /* istanbul ignore catch */
        catch (err) {
            this.logError(err,'addVideo')
        }
    }



    /**
     * Logs how fast the connection to the server of a remote video is, and what the video needs.
     * The player only gets the video afterwards (3s later at most), as it would share the connection
     */
    protected async measureConnectionSpeed():Promise<void> {
        try {
            const video = this.currentVideo
            if (this.isStopped || !video || !this.isConnectionRelevant(video))
                return

            const url = video.source as string
            this.speedMeter = this.getConnectionSpeedMeter()
            const {speed, fileSize, ...info} = await this.speedMeter.measure(url)
            // an aborted measurement says nothing about the connection
            if (this.isStopped)
                return

            const bitrate = this.setFileSize(video, fileSize)

            this.logEvent({message:'video connection speed', connectionSpeed:this.roundSpeed(speed), videoBitrate:this.roundSpeed(bitrate),
                fileSize, ...info, host:new URL(url).hostname, routeId:video.route?.description?.id})
        }
        catch(err) {
            this.logError(err,'measureConnectionSpeed')
        }
        finally {
            delete this.speedMeter
        }
    }

    /** the connection to a paired computer in the same network is not of interest */
    protected isConnectionRelevant(video:VideoState):boolean {
        return !video.linkId && this.getVideoSourceType(video)==='remote'
    }

    protected setFileSize(video:VideoState, fileSize?:number):number|undefined {
        video.fileSize = fileSize
        return fileSize===undefined ? undefined : video.syncHelper.setFileSize(fileSize)
    }

    /**
     * A following video is not measured, as it already plays when it becomes active. Its size is sufficient to
     * log the speed of the connection, whenever the player had to wait for data
     */
    protected async requestFileSize(video:VideoState):Promise<void> {
        try {
            if (video.fileSize!==undefined || !this.isConnectionRelevant(video))
                return
            this.setFileSize(video, await this.getConnectionSpeedMeter().getFileSize(video.source as string))
        }
        catch(err) {
            this.logError(err,'requestFileSize')
        }
    }

    protected roundSpeed(speed?:number):number|undefined {
        return speed===undefined ? undefined : Math.round(speed*10)/10
    }

    /**
     * Pauses video playback.
     *
     * Pauses the current video's synchronization helper and updates internal state.
     */
    pause() {
        super.pause()

        this.currentVideo?.syncHelper.pause()
        this.isVideoPaused = true
    }

    /**
     * Resumes video playback.
     *
     * Resumes the current video's synchronization helper and updates internal state.
     */
    resume() {
        super.resume()
        this.currentVideo?.syncHelper.resume()
        this.isVideoPaused = false

    }

    onBackground() {
        this.currentVideo?.syncHelper?.onBackground()
    }

    onForeground() {
        this.currentVideo?.syncHelper?.onForeground()
    }

    /**
     * Retrieves all display properties for rendering the video ride view.
     *
     * @param props - Current ride display properties
     * @returns RLVDisplayProps containing route properties and video information
     *
     * @example
     * ```
     * const displayProps = service.getDisplayProperties(props);
     * if (displayProps.video) {
     *   // Single video scenario
     *   renderVideo(displayProps.video);
     * } else if (displayProps.videos) {
     *   // Multiple videos scenario
     *   renderVideoList(displayProps.videos);
     * }
     * ```
     */
    getDisplayProperties(props: CurrentRideDisplayProps):RLVDisplayProps {
        this.startTime = this.startTime??this.getVideoTime(this.startSettings?.startPos??0)
        const startTime = this.startTime
        const slowConnectionNotice = this.slowConnectionNotice
        delete this.slowConnectionNotice
        const routeProps = {...super.getDisplayProperties(props), slowConnectionNotice}


        if (!this.videosInitialized || !this.currentVideo) {
            return {
                ...routeProps,                
                video: undefined,
                videos: []
            }
        }


        if ( this.videos.length === 1) {
            const autoConvert = this.currentVideo?.playback==='converted'

            const video:VideoDisplayProps = {
                src: this.currentVideo?.source,
                startTime,
                autoConvert,
                info:this.getInfotextDisplayProps(),
                sourceLost:this.sourceLost,
                muted: !this.isVideoAudible(this.currentVideo),
                loop: this.isLoopEnabled() ? true : undefined,
                playback: this.currentVideo?.playback,
                observer: this.currentVideo?.observer,
                segment: this.getSegmentProps(this.currentVideo),
                onLoaded: this.onVideoLoaded.bind(this),
                onLoadError: this.onVideoLoadError.bind(this),
                onPlaybackError: this.onVideoPlaybackError.bind(this),
                onPlaybackUpdate: this.onVideoPlayBackUpdate.bind(this),
                onStalled: this.onVideoStalled.bind(this),
                onWaiting: this.onVideoWaiting.bind(this),
                onEnded: this.onVideoEnded.bind(this),
                onConvertUpdate: this.onConvertUpdate.bind(this)
            }

            return {
                ...routeProps,
                video
            }    
           
        }
        else {
            const videos: Array<VideoDisplayProps> = this.videos.map(video => {

                const autoConvert = video?.playback === 'converted'

                return {
                    src: video.source,
                    id: video.route?.details?.id,
                    startTime: video.isInitial? startTime: 0,
                    autoConvert,
                    hidden: !video.isCurrent,
                    info:video.isCurrent ? this.getInfotextDisplayProps() : undefined,
                    sourceLost:video.isCurrent ? this.sourceLost : undefined,
                    // hidden (preloaded) videos stay muted, otherwise their sound would overlap
                    muted: !(video.isCurrent && this.isVideoAudible(video)),
                    playback: video.playback,
                    observer: video.observer,
                    segment: this.getSegmentProps(video),
                    onLoaded: (bufferedTime: number) => { this.onVideoLoaded(bufferedTime, video) },
                    onLoadError: (error:MediaError) => { this.onVideoLoadError(error,video)},
                    onPlaybackError: (error:MediaError) => { this.onVideoPlaybackError(error,video) },
                    onPlaybackUpdate: (time:number, rate:number,e) => { this.onVideoPlayBackUpdate(time, rate,e,video) },
                    onWaiting: (time:number, rate:number, bufferedTime:number, buffers:Array<{start:number,end:number}>) => {
                        // a hidden video is only preloaded, nobody waits for it. In a local video, a single event
                        // right after the switch would slow it down far below normal speed
                        if (video.isCurrent && this.getVideoSourceType(video)==='remote')
                            this.onVideoWaiting(time, rate, bufferedTime, buffers, video)
                    },
                    onEnded: () => { this.onVideoEnded(video) }                    
                }
            })
            return {
                ...routeProps,
                videos
            }

        }

        
    }

    /** The video can not keep up with the rider: tells the user once per ride, the ride itself is not affected */
    protected onSlowConnection() {
        if (this.slowConnectionReported)
            return

        this.slowConnectionReported = true
        this.slowConnectionNotice = {ts:Date.now()}
        // the own state-update event is only forwarded to the UI until the ride has started
        this.observer?.emit('state-update', this.service.getState())
    }

    protected getInfotextDisplayProps():InfotextDisplayProps {
        return this.infotext 
    }

    protected checkFinishOptions(position:CurrentPosition):boolean {

        if ( !this.videos?.length  || !this.currentVideo?.loaded) {
            return super.checkFinishOptions(position)
        }

        
        if (!this.currentVideo?.next || this.videos?.length===1) {
            return super.checkFinishOptions(position)
        }

        const finished = this.checkIsRouteFinished(position)
        if (finished) {
            this.onNextVideo()
            return false
        }
    }

    protected preparePointsForMerge(currentPoints:RoutePoint[], nextPoints:RoutePoint[]) {
        // as the route might contain jumps (detected during parsing), the distance values might not fit to the routeDistance values
        // therefore we need to correct these issues before merging
        correctDistanceValues(currentPoints)
        correctDistanceValues(nextPoints)
        nextPoints.forEach(p=>{
            delete p.routeDistance
            delete p.cnt; 
            delete p.elevationGain
            delete p.slope
        })

        // the elevation profiles of these two routes might not be aligned
        // we need to see if there is a jump of elevation between last point of first route
        // and first point of second route. 
        // This jump needs to be corrected in the 2nd route
        const pLastCurrent = currentPoints.at(-1)
        const pFirstNext  = nextPoints[0]
        const distance = distanceBetween(pLastCurrent,pFirstNext)
        const elevationGain = distance < 5 ? 0 : pLastCurrent.slope*distance/100
        const elevationDelta = (pLastCurrent.elevation+elevationGain)-pFirstNext.elevation
        nextPoints.forEach( p=>{ p.elevation+=elevationDelta })
    }

    protected onNextVideo() { 

        const old = this.currentVideo
        const next = this.currentVideo?.next

        if (!next || !old) 
            return

        old.isCurrent = false
        old.isInitial = false

        next.isCurrent = true

        // reset start position for next ride of current video
        this.savePosition(0)

        // prepare next video
        this.offset += old.route.description.distance
        next.syncHelper.updateRate( old.syncHelper.getRate())

        // switch to next video
        this.currentVideo = next
        this.requestFileSize(next).catch( err=>{ this.logError(err,'onNextVideo') })

        // stop/reset old video
        old.syncHelper.stop()
        setTimeout(() => {
            // reset for a potential restart
            old.syncHelper.reset()
        }, 2000)

        const currentPoints = this.getCurrentRoute().details.points
        const nextPoints = next.route.details.points
        this.preparePointsForMerge(currentPoints,nextPoints)
        // update current route
        concatPaths(currentPoints,nextPoints ,'after')
        validateRoute(this.getCurrentRoute(),false)
        this.emit('route-updated', this.getCurrentRoute())

        this.getCoaches().updateRoute(this.getCurrentRoute())



        this.logEvent({message: 'switching to next video', route: this.getCurrentRoute().details.title,
                       segment:this.currentVideo?.route.description.title, offset: this.offset, segmentDistance: this.currentVideo?.route.description.distance,
                       totalDistance: this.getCurrentRoute().details.distance})

    }

    protected checkInfotextDisplayProps(time:number) {
        if (!this.currentVideo?.info)
            return

        const info = this.currentVideo?.info.find(i => i.start <= time && i.stop > time)
        if (info) {
            this.infotext = info.props         
        }
        else {
            this.infotext = undefined
        }
    }

    protected getUIText(input:string): string {
        // replace \n with <br> in text
        let text = input                     
        if (text?.length) {
            text = text.replaceAll('\\n', '<br>')
        }

        return text

    }

    protected getLocalizedText(info: RouteInfoText): string {
        
        let text
        if (info.localizedText) {
            text = this.getLocalization().getLocalized(info.localizedText)
        }
        else {
            text = info.text
        }

        return this.getUIText(text)
    }


    /**
     * Retrieves properties for the start overlay display.
     *
     * @returns Object containing video state, error, and progress information
     */
    getStartOverlayProps() {
        const videoState = this.getVideoState()
        const videoStateError = this.currentVideo?.error
        const videoProgress = this.getVideoLoadProgress()

        return {
            videoState,
            videoStateError,
            videoProgress
        }

    }

    /**
     * Retrieves logging properties for ride analytics.
     *
     * @returns Object containing mode, route, and ride settings for logging
     */
    getLogProps(): object {
        const bikeProps = this.getBikeLogProps()
        const {realityFactor,startPos,endPos,segment,showPrev,loopOverwrite, nextOverwrite} = this.startSettings 
        const smoothingLevel = this.getRouteList().getAppliedSmoothingLevel()
        return {
            mode: 'video',
            route: this.getOriginalRoute().description.title,
            showPrev,
            realityFactor: `${realityFactor}%`,
            smoothingLevel, 
            start: startPos,
            end:endPos,
            segment,
            finishAtEndOfLoop: loopOverwrite,          
            finishAtEndOfVideo: nextOverwrite,      

            ...bikeProps

        }
        
    }

    /**
     * Checks if the ride has successfully started and video is loaded.
     *
     * @returns True if current video is loaded, false or undefined otherwise
     */
    isStartRideCompleted(): boolean {
        return this.currentVideo?.loaded
    }

    /**
     * Logs how much of the video was buffered when the ride started.
     * The ride does not wait for a buffer yet, so the reason is always 'none'.
     */
    onStarted():void {
        super.onStarted()

        const video = this.currentVideo
        if (!video)
            return

        this.logEvent({message:'video start ready', reason:'none', msWaitedForCushion:0,
            bufferedAhead:video.bufferedAhead, msSinceLoaded:this.getElapsed(video.tsLoaded), playback:video.playback})
    }

    protected getElapsed(since?:number):number|undefined {
        return since===undefined ? undefined : Date.now()-since
    }

    /**
     * Stops video playback and cleans up resources.
     *
     * Stops the current video's synchronization helper and clears start time.
     *
     * @async
     */
    async stop() {
        try {
            this.speedMeter?.stop()
            this.currentVideo?.syncHelper.stop()
            this.clearSourceLost()
            delete this.startTime
            await super.stop()

        }
        /* istanbul ignore catch */
        catch(err) {
            this.logError(err,'stop')
        }
    }

    protected getVideoState() {
        let state = 'Starting'
        if (!this.isInitialized) {
            return state
        }

        if ( this.currentRoute?.description?.hasGpx && !this.currentRoute?.points?.length) {
            state = 'Start:Failed'
            const errMessage = 'Invalid route (GPX missing)'
            if (!this.currentVideo?.error) {
                this.logError( new Error(errMessage), 'getVideoState',{route:this.currentVideo.route})
            }
            this.currentVideo.error = errMessage
            
        }
        if ( this.isStartRideCompleted()) {
            state = 'Started'
        }
        else if (this.currentVideo?.error) {
            state = 'Start:Failed'
        }
        else if (this.currentVideo?.buffering!==undefined) {
            const val = this.currentVideo?.buffering
            state = `Buffering (${val})`
        }
        return state
    }

    /**
     * Describes the content row of the start overlay. For a video that is converted while the
     * rider waits, the conversion progress is included.
     */
    getStartContentInfo(): StartContentInfo {
        const videoState = this.getVideoState()
        let state: StartContentInfo['state'] = 'loading'
        if (videoState==='Started')
            state = 'ready'
        else if (videoState==='Start:Failed')
            state = 'failed'

        const info: StartContentInfo = { kind:'video', label:'Video', state }
        if (this.currentVideo?.playback==='converted') {
            info.progress = { convertPct: this.currentVideo.convertPct, convertSeconds: this.currentVideo.convertSeconds }
        }
        return info
    }

    protected getVideoLoadProgress() {
        return {loaded:this.currentVideo?.loaded, bufferTime:this.currentVideo?.bufferTime}
    }

    protected onConvertUpdate(progress:number, frames:number, time:number) {
        if (!this.currentVideo || this.currentVideo.loaded)
            return;

        if (progress===100) {
            this.logEvent({message: 'video conversion finished'})
            this.onVideoLoaded(0)
        }
        else {
            this.currentVideo.convertPct = progress
            this.currentVideo.convertSeconds = time
            if (time!==undefined) {
                this.currentVideo.buffering = `${time}s`
                this.currentVideo.bufferTime = time
                if (time>200) {
                    this.logEvent({message: 'video conversion >200s'})
                    this.onVideoLoaded(0)
                }
            }
            else if (progress!==undefined)
                this.currentVideo.buffering = `${progress}%`
            this.emit('state-update')
        }
    }


    protected onVideoLoaded(bufferedTime: number, video:VideoState = this.currentVideo) {
        this.logEvent({message: 'video loaded',bufferedTime, msToLoaded:this.getElapsed(video.tsAdded)})
        video.tsLoaded = Date.now()
        video.bufferedAhead = bufferedTime
        video.syncHelper.setBufferedTime(bufferedTime)
        video.loaded = true
        if (video.isInitial)
            this.emit('state-update')
    }

    /** true if route sharing is available and the route has a remote original (checked without any await, so that other routes are not delayed) */
    protected canUseLinkSource(video:VideoState):boolean {
        try {
            const resolver = this.getVideoResolver()
            const descr = video.route?.description
            return !!descr && resolver.isAvailable() && resolver.isEligible(descr)
        }
        catch {
            return false
        }
    }

    /**
     * Official routes can be streamed from a paired computer. The address is set on the ride's own
     * copy of the route only: it carries a media token and is never persisted.
     */
    protected async applyLinkSource(video:VideoState, skipLinks?:string[]):Promise<boolean> {
        try {
            const resolver = this.getVideoResolver()
            const descr = video.route?.description
            if (!descr || !resolver.isAvailable() || !resolver.isEligible(descr))
                return false

            const resolved = await resolver.resolve(descr, {skipLinks})
            if (resolved.source==='link') {
                descr.videoUrl = resolved.url
                video.linkId = resolved.linkId
                return true
            }
            if (resolved.source==='remote' && skipLinks?.length) {
                descr.videoUrl = resolved.url
                delete video.linkId
                return true
            }
        }
        catch (err) {
            this.logError(err,'applyLinkSource')
        }
        return false
    }

    /** The video of the first source did not load: the next source is tried, once. */
    protected fallThroughToNextSource(error:MediaError, video:VideoState):boolean {
        try {
            if (!video.isInitial || !video.linkId || video.fellThrough)
                return false

            video.fellThrough = true
        }
        catch(err) {
            this.logError(err,'fallThroughToNextSource')
            return false
        }
        this.tryNextSource(error, video).catch(err => this.logError(err,'tryNextSource'))
        return true
    }

    /** Applies the next source; if there is none (or it fails), the load error is reported. Never rejects. */
    protected async tryNextSource(error:MediaError, video:VideoState):Promise<void> {
        try {
            const changed = await this.applyLinkSource(video, [video.linkId])
            if (changed) {
                this.logEvent({message: 'video source changed after load failure'})
                delete video.error
                this.initVideoSource(video)
                this.emit('state-update')
                return
            }
            this.reportVideoLoadError(error,video)
        }
        catch(err) {
            this.logError(err,'fallThroughToNextSource')
            this.reportVideoLoadError(error,video)
        }
    }

    protected onVideoLoadError(error:MediaError, video:VideoState = this.currentVideo )  {
        try {
            if (this.fallThroughToNextSource(error,video))
                return
            this.reportVideoLoadError(error,video)
        }
        catch(err) {
            this.logError(err,'onVideoLoadError')
        }
    }

    protected reportVideoLoadError(error:MediaError, video:VideoState = this.currentVideo )  {
        try {
            this.doReportVideoLoadError(error,video)
        }
        catch(err) {
            this.logError(err,'reportVideoLoadError')
        }
    }

    protected doReportVideoLoadError(error:MediaError, video:VideoState)  {
        video.loaded = false
        video.error = this.buildVideoError(error,video)

        // isCurrentVideo distinguishes "the error landed on the video state the overlay/ride
        // machinery is actually reading" from "it landed on an orphaned video object" - the
        // latter would silently leave getVideoState() reading a currentVideo with no error set,
        // stuck on 'Starting' with the failure only ever visible in this log line.
        const isCurrentVideo = video === this.currentVideo

        if (video.isInitial) {
            this.logEvent({message: 'could not load video',video:scrubTokens(this.getVideoUrl(video)),error:scrubTokens(error.message), errorCode:this.getCode(error),isCurrentVideo})
        }
        else {
            this.logEvent({message: 'could not load next video',video:scrubTokens(this.getVideoUrl(video)),error:scrubTokens(error.message), errorCode:this.getCode(error),isCurrentVideo})

            // remove all videos with an index >= the video that failed to load
            const errIdx = this.videos.indexOf(video)
            if (errIdx!==-1) {
                this.videos.splice(errIdx)
                this.logEvent({message: 'changed video config',videos:this.videos.map( v => scrubTokens(this.getVideoUrl(v))).join('|')})                
            }
        }
        this.emit('state-update')
    }

    // ffmpeg conversion failures (e.g. missing binary, corrupt source) previously had no
    // subscriber and were silently swallowed - see design/video-decode-diagnostics.md §3.4.
    // Routed through the same onVideoLoadError()/buildVideoError() chokepoint as native
    // decode errors: a raw conversion error has no real MediaError.code, and both
    // getCode()/buildVideoError() already tolerate a missing code by falling back to
    // error.message, so no MediaError-shaped fake code is needed.
    protected onConvertError(message:string, video:VideoState = this.currentVideo) {
        if (!video)
            return
        this.onVideoLoadError({message} as unknown as MediaError, video)
    }

    protected onVideoStalled(time:number, bufferedTime:number, buffers:Array<{start:number,end:number}>,video:VideoState = this.currentVideo ) {
        video.syncHelper.onVideoStalled(time, bufferedTime)
    }   
    protected onVideoWaiting(time:number, rate,  bufferedTime:number, buffers:Array<{start:number,end:number}>, video:VideoState = this.currentVideo ) {
        video.syncHelper.onVideoWaiting(time,rate, bufferedTime, buffers)
    }   

    protected getCode(error:MediaError) {
        const codes = [ 'MEDIA_ERR_ABORTED', 'MEDIA_ERR_NETWORK','MEDIA_ERR_DECODE',  'MEDIA_ERR_SRC_NOT_SUPPORTED' ]
        try {
            let codeStr
            if (error.code!==undefined) {
                codeStr = codes?.[error.code-1]
                if (codeStr) {
                    codeStr = `${codeStr} (${error.code})`
                }
                else {
                    codeStr = error.code.toString()
                }
            }
            return codeStr
        }
        /* istanbul ignore catch */
        catch(err) {
            this.logError(err,'getCode')
        }
    }

    protected onVideoPlaybackError(error:MediaError, video:VideoState = this.currentVideo ) {

        try {
            this.logEvent({message:'video playback error', video:scrubTokens(this.getVideoUrl(video)), error:scrubTokens(error.message), errorCode:this.getCode(error)})
            video.syncHelper?.onPlaybackError(error)
            this.checkSourceLost(video)
        }
        catch(err) {
            this.logError(err,'onVideoPlaybackError')
        }
    }

    /**
     * A video that was streamed from a paired computer stopped during the ride: the UI is told for
     * a short while, naming the computer. Nothing else changes - the ride is not paused or stopped.
     */
    protected checkSourceLost(video:VideoState) {
        try {
            if (video!==this.currentVideo || !video.linkId || !video.loaded || this.sourceLost)
                return
            const computerName = this.getVideoResolver().getLinkSnapshot().get(video.linkId)?.displayName
            if (!computerName)
                return

            this.sourceLost = { computerName }
            this.logEvent({message:'video source lost', computerName})
            this.sourceLostTimer = setTimeout( ()=>this.onSourceLostTimer(), SOURCE_LOST_NOTICE_MS)
            this.emit('state-update')
        }
        catch(err) {
            this.logError(err,'checkSourceLost')
        }
    }

    protected onSourceLostTimer() {
        try {
            this.clearSourceLost()
            this.emit('state-update')
        }
        catch(err) {
            this.logError(err,'onSourceLostTimer')
        }
    }

    protected clearSourceLost() {
        try {
            if (this.sourceLostTimer)
                clearTimeout(this.sourceLostTimer)
            delete this.sourceLostTimer
            delete this.sourceLost
        }
        catch(err) {
            this.logError(err,'clearSourceLost')
        }
    }

    protected onVideoPlayBackUpdate(time:number, rate:number,e, video:VideoState = this.currentVideo) {
        video.bufferedAhead = e?.bufferedTime ?? video.bufferedAhead
        video.syncHelper.onVideoPlaybackUpdate(time,rate,e)
        this.checkInfotextDisplayProps(time)
        if (video===this.currentVideo)
            this.checkAudibleRate(rate)
    }

    // the audio is muted at extreme playback rates (see isAudibleRate) - the UI only needs to be
    // updated when this changes and sound is enabled at all
    protected checkAudibleRate(rate:number):void {
        const audible = isAudibleRate(rate, this.audibleRate)
        if (audible===this.audibleRate)
            return

        this.audibleRate = audible
        if (this.isVideoSoundEnabled())
            this.emit('state-update')
    }

    protected onVideoEnded(video:VideoState = this.currentVideo) { 
        video.syncHelper.onVideoEnded()

        if (this.currentVideo?.next) {
            this.onNextVideo()
        }
    }


    /**
     * Processes activity position updates and synchronizes video playback.
     *
     * Updates the video sync helper with the current route distance and speed,
     * accounting for multi-segment offset. Skips sync updates when video is paused.
     *
     * @param activityPos - Current activity update with route distance and speed
     * @param data - Additional activity data
     *
     * @fires state-update When playback state changes
     */
    onActivityUpdate(activityPos:ActivityUpdate, data: any):void {
        super.onActivityUpdate(activityPos,data)
        const offset = this.offset??0
        const {routeDistance,speed} = activityPos

        if (!this.isVideoPaused) {
            this.currentVideo?.syncHelper.onActivityUpdate(routeDistance-offset,speed)
        }
    }

    protected initVideoSource(video:VideoState) {
        const route = video.route
        const videoFormat = route?.details?.video?.format??route.description.videoFormat
        const src = this.getVideoUrl(video)


        if (!src) {
            video.error = 'No video source found'
            return;
        }


        if (videoFormat==='avi') {
            return this.initAviVideoSource(video)
        }
        this.initMp4VideoSource(video)
    }

    protected getVideoSourceType(video:VideoState):VideoSourceType {
        if (video.playback==='converted')
            return 'converted'
        return typeof video.source==='string' && video.source.startsWith('http') ? 'remote' : 'local'
    }

    protected initMp4VideoSource(video:VideoState):void {
        const src = this.getVideoUrl(video)
        if (src) {
            video.source = this.cleanupUrl(src, video.route?.description?.id)
            video.playback = 'native'
        }
    }


    protected buildVideoError(error:MediaError,video=this.currentVideo) {
        // TODO

        const src = this.getVideoUrl(video)
        const remote = src?.startsWith('http')

        try {
            switch (error.code) {
                case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
                    if (error.message.includes('Format error'))
                        return remote ? 'Could not load video' : 'Could not open video file' ;
                    return 'Could not decode video'

                case MediaError.MEDIA_ERR_NETWORK:
                    return remote ? 'Could not load video' : 'Could not open video file' ;
                case MediaError.MEDIA_ERR_ABORTED:
                    return 'The playback was canceled'
                case MediaError.MEDIA_ERR_DECODE:
                    return 'Could not decode video'

            }
        }
        catch { // ignore
            }
        return error.message    
    }

    protected getVideoUrl(video:VideoState): string {
        return video?.route?.description?.videoUrl
                ??video?.route?.details?.video?.url
                ??video?.route?.details?.video?.file
    }

    protected getVideoTime(routeDistance:number, video:VideoState = this.currentVideo) {
        return video.syncHelper.getVideoTimeByPosition(routeDistance)
    }

    protected initAviVideoSource(video:VideoState):VideoConversion {

        const src = this.getVideoUrl(video)
        if (!src)
            return undefined

        // check for relative URLs that were not correctly converted during import
        
        if (src?.startsWith('video://.') || src?.startsWith('video:///.')) {
            video.error = 'Cannot play video due to a failure during last import. Please import again';
            return;
        }
  
        video.playback = 'converted'
        video.source = new VideoConversion(this.cleanupUrl(src, video.route?.description?.id), video?.route )
        video.source.getObserver().on( 'convert-progress', this.onConvertUpdate.bind(this))
        video.source.getObserver().on( 'convert-error', (message:string) => this.onConvertError(message, video))
    }

    // resolves the stored url to the url that is played. If both differ, they are logged (once per
    // segment, as this is only called when the video source of a segment is initialized), so that
    // a malformed url can be told apart from an undecodable file when playback fails
    protected cleanupUrl(url:string, routeId?:string) {
        const resolvedUrl = resolvePlaybackUrl(url)
        if (resolvedUrl!==url) {
            this.logEvent({message:'video url resolved', routeId, storedUrl:url, resolvedUrl})
        }
        return resolvedUrl
    }

    protected getSegmentProps(video:VideoState):VideoSegmentProps {
        return {
            routeId: video.route?.description?.id,
            index: this.videos.indexOf(video),
            count: this.videos.length,
            hasNext: !!video.next
        }
    }

    // sound is played if the user enabled it, the playback rate is in the audible range and the
    // video actually has sound (converted videos only have it if the platform can stream audio)
    protected isVideoAudible(video?:VideoState): boolean {
        if (!this.isVideoSoundEnabled() || !this.audibleRate)
            return false
        if (video?.playback==='converted')
            return this.isConvertedAudioSupported()
        return true
    }

    protected isConvertedAudioSupported(): boolean {
        try {
            return this.getBindings()?.video?.isConvertAudioSupported?.() ?? false
        }
        catch {
            return false
        }
    }

    protected isVideoSoundEnabled(): boolean {
        return this.getUserSettings().get('preferences.video.sound', false) === true
    }

    protected isLoopEnabled(): boolean {
        return this.isLoop() && !this.startSettings?.loopOverwrite
        
    }

    protected savePosition(startPos?:number) {

        
        
        try {
            const { lapDistance,routeDistance  } = this.position

            let distance = startPos
            if (startPos=== undefined) {
                distance = this.isLoopEnabled() ? lapDistance : routeDistance-(this.offset??0)
                if (distance>this.currentVideo?.route.details.distance) {
                    distance = 0
                }
            }
            const routeId = this.currentVideo?.route.description.id

            this.getUserSettings().set(`routeSelection.video.prevSetting.${routeId}.startPos`,distance)

        }
        catch (err) {
            this.logEvent({ message: 'error', fn: 'savePosition()', position: this.position, error:err.message, stack:err.stack })
        }

    }




    protected async checkForAdditionalVideos( route:Route = this.currentRoute ):Promise<boolean> {
           
        
        if (!hasNextVideo(route) || this.startSettings?.nextOverwrite)
            return false

        // does the user has imported the next route?
        const nextId = getNextVideoId(route)
        const nextRouteDetails = await this.getRouteList().getRouteDetails(nextId,true)

        if (!nextRouteDetails) 
            return false

        // already added? 
        if (this.videos.some(v => v.route?.details?.id === nextRouteDetails.id)) { 
            // if this points back to the first video, we close the loop
            if ( this.videos[0].route.details?.id === nextId) { 
                const current = this.videos.find(v => v.route?.details?.id === route.details.id)
                current.next = this.videos[0]
                return false
            }
        }

        const current = this.videos.find(v => v.route?.details?.id === route.details.id)
        // the chained segment is prepared the same way as the one the ride was started with
        const nextRoute  = this.getRouteList().getRideRoute(nextId)
        if (!nextRoute) {
            return false
        }

        this.addVideo( nextRoute, false,current).catch( err=>{ this.logError(err,'checkForAdditionalVideos') })
        return true

    }

    /* istanbul ignore next */
    @Injectable
    protected getBindings() {
        return getBindings()
    }

    /* istanbul ignore next */
    @Injectable
    protected getConnectionSpeedMeter():ConnectionSpeedMeter {
        return new ConnectionSpeedMeter()
    }

    /* istanbul ignore next */
    @Injectable
    protected getVideoResolver() {
        return useRouteVideoResolver()
    }

    /* istanbul ignore next */
    @Injectable
    protected getRouteList(): RouteListService {
        return useRouteList()
    }

    /* istanbul ignore next */
    @Injectable
    protected getLocalization(): LocalizationService {
        return useLocalization()
    }

    /* istanbul ignore next */
    @Injectable
    protected getCoaches() {
        return getCoachesService()
    }

}