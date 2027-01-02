import { IncyclistService } from "../base/service";
import { Observer } from "../base/types";
import { RouteApiDetail } from "../routes/base/api/types";
import { Route } from "../routes/base/model/route"
import { VideoMapping } from "../routes/base/types"
import { FreezeMonitorState, RLVActivityStatus, RLVPlaybackStatus, StallRecovery, VideoSourceType } from "./types"
import { VideoFreezeMonitor } from "./VideoFreezeMonitor"
import { VideoDeliveryMeter } from './VideoDeliveryMeter';
import { BufferFillMeter, BufferFillResult } from './BufferFillMeter';
import { RemoteRateLimit } from './RemoteRateLimit';
import { LocalRateLimit } from './LocalRateLimit';
import { isWindowHidden } from '../utils/platform';
import { v4 as generateUUID } from 'uuid';


const MIN_PLAYBACK_RATE = 0.0625
const MAX_PLAYBACK_RATE = 4    // higher rates can freeze the video decoder
// recorded speeds below this (camera standing still) would ask for an excessive rate
const MIN_VIDEO_SPEED = 5       // km/h
// the video position is not estimated further than this beyond the last reported one,
// otherwise a frozen video looks like it is still in sync and is never forwarded
const MAX_EXTRAPOLATION = 1000  // ms
const SEEK_TIMEOUT = 5000
const MIN_PLAYING_RATE = 0.1
// a player lands on a frame, which can be slightly before the requested video time
const SEEK_TOLERANCE = 0.1              // s
const MAX_DELTA = 200;
const MAX_RATE_UPDATE = 500
const MAX_FWD_FREQ = 60*1000    // once per minute
const MIN_RETURN_GAP = 20       // m - smaller gaps after a return from the background are closed by the playback rate

// The rate the player really achieves is measured over a window of this size. The rate that the player
// reports is the one that was requested, it says nothing about the speed it plays with
const MEASURE_WINDOW = 3000             // ms
const MIN_STARVING_BUFFER = 3           // s - below this, a player that waits for data is starving
// Forwarding a remote video into an unbuffered position restarts the download from zero. While the buffer is
// starving, the video is left to lag behind the rider, unless the gap becomes this large
const MAX_LAG_STARVING = 1000           // m
const FWD_SUPPRESSED_LOG_INTERVAL = 10*1000
// A video that lags this much because of its connection, for this long, is reported as 'slow-connection'
const SLOW_CONNECTION_LAG = 500         // m
const SLOW_CONNECTION_DURATION = 30*1000
// A player that does not play although it has data is woken up by a seek: to the rider, if the data is
// there, otherwise by a tiny one
const RECOVERY_AFTER = 3000             // ms without progress (and between two attempts)
const MAX_RECOVERY_ATTEMPTS = 2
const MIN_RECOVERY_BUFFER = 10          // s - remote videos only
const RECOVERY_NUDGE = 0.1              // s
const RECOVERY_PROGRESS = 0.5           // s of video beyond the seek target, which prove that it plays again
const RECOVERY_MIN_SEEK = 1             // s - a seek to the rider goes at least this far
const RECOVERY_RETRY_OFFSET = 2         // s - the second attempt goes further
// A player which does not react to seeks anymore only gets going again by loading the video anew
const MIN_RELOAD_INTERVAL = 2*60*1000
const MAX_FAILURES_BEFORE_RELOAD = 2
// A player that reported an error does not play anymore until the video is loaded again. If the error comes back,
// the next attempts wait longer. After the last one, only the recovery above remains
const ERROR_RELOAD_DELAYS = [0, 5000, 15000]    // ms
const ERROR_SKIP = 5                    // s - skips the damaged part of the video, further with every attempt
const MEDIA_ERR_DECODE = 3              // see MediaError.code
const HAVE_METADATA = 1                 // readyState: the player has no data to play

// Some players (e.g. AVPlayer on iOS) can not follow frequent playback rate changes: every change disturbs
// the playback, so the video falls behind further, which triggers even more changes.
const MIN_RATE_UPDATE_INTERVAL = 500    // max. 2 rate changes per second
const MIN_RATE_CHANGE = 0.05            // ignore changes below 5% of the current rate
const MAX_RATE_BOOST = 1                // catching up never requests more than "speed needed to keep pace" + 1

const n = (v,i) => Number.isNaN(v)||v===undefined ? '-' : Number(v.toFixed(i))
const f = (v) => n(v,0)


export class VideoSyncHelper extends IncyclistService{

    protected rlvStatus: RLVPlaybackStatus
    protected activityStatus: RLVActivityStatus
    protected rlvPrev: RLVPlaybackStatus
    protected activityPrev: RLVActivityStatus
    protected isPaused: boolean
    protected isStopped: boolean

    protected route: Route
    protected loopMode: boolean

    protected observer: Observer
    protected maxRate: number
    protected maxSuccessRate: number
    protected tsLastIssue: number
    protected bufferedTime: number
    protected tsLastRateIncrease: number
    protected bufferedTimeIssue: number
    protected bufferedTimePrevIncrease: number

    protected cpuTime: number
    protected tsStart:number

    protected cntWaitingEvents: number
    protected maxDelta: number
    protected id:string
    protected tsLastSummeryLog:number
    protected mapping: any
    protected endTime: number

    protected prevDelta: number
    protected tsLastRateUpdate: number
    protected tsSeek: number
    protected seekRetried: boolean
    protected lastRateSent: number
    protected playerState: { readyState?: number, networkState?: number }
    protected freezeMonitor: VideoFreezeMonitor
    protected videoSource: VideoSourceType
    protected progressSamples: Array<{ts:number, time:number}> = []
    protected measuredRateMax: number
    protected forwardsSuppressed = 0
    protected tsLastFwdSuppressedLog: number
    protected tsLagging?: number
    protected slowConnectionReported = false
    protected recovery?: StallRecovery
    protected videoTimeAtResume?: number
    protected seekTarget?: number
    protected deliveryMeter?: VideoDeliveryMeter
    protected videoBitrate?: number
    protected fillMeter?: BufferFillMeter
    protected remoteRateLimit?: RemoteRateLimit
    protected localRateLimit?: LocalRateLimit
    protected buffers?: Array<{start:number,end:number}>
    protected failuresWithoutProgress = 0
    protected seekConfirmed?: boolean
    protected reload?: {time:number, ts:number}
    protected tsReload?: number
    protected reloads = 0
    protected playerError?: {code?:number}
    protected errorReloads = 0
    protected stallRecoveries = 0
    protected stallRecoveryFailures = 0
    protected inBackground = false
    protected tsReturn?: number


    constructor (route:Route, startPos:number, props?:{loopMode?:boolean, observer?:Observer, videoSource?:VideoSourceType}) {
        super('VideoSync')
        this.route = route;
        this.videoSource = props?.videoSource

        try {
            this.validateMappings(route)
            this.initCorrectedMapping(this.route?.details)    
            this.init(startPos, props);
        }
        catch(err) {
            this.logError(err,'VideoSync constructor')
        }
    }

    logEvent(event: any): void {
        if (!event)
            return

        const route = this.route?.details?.title        
        const syncId = this.id
        const logEvent = { message:event.message,route, syncId, ...event }
        super.logEvent(logEvent)
    }

    pause() {
        this.logEvent({message:'video paused'})
        this.logPlaybackSummary()
        this.isPaused = true
        this.progressSamples = []
        delete this.recovery
        delete this.videoTimeAtResume
        delete this.tsLagging
        this.deliveryMeter?.interrupt()
        this.send('rate-update',0)
        this.activityStatus.ts = Date.now()
        this.rlvStatus.ts = Date.now()
        this.freezeMonitor?.suspend()

    }

    resume() {
        if (this.isStopped)
            return;

        this.logEvent({message:'video resumed'})
        this.isPaused = false
        this.progressSamples = []
        // only a video that has been playing before can fail to continue
        this.videoTimeAtResume = this.rlvStatus.tsProgress===undefined ? undefined : this.rlvStatus.time
        this.activityStatus.ts = Date.now()
        this.rlvStatus.ts = Date.now()
        this.rlvStatus.tsResume = Date.now()
        this.tsSeek = Date.now()
        // the rate sent while pausing does not apply anymore
        delete this.lastRateSent
        this.startFreezeMonitor()
    }

    protected startFreezeMonitor() {
        if (this.inBackground)
            return
        this.freezeMonitor?.start()
        this.freezeMonitor?.onResume()
    }

    /**
     * The app was sent to the background, where the player pauses the video. This is neither a stall nor a freeze,
     * so the video is not synchronised or checked until the app is back
     */
    onBackground() {
        if (this.inBackground || this.isStopped)
            return

        this.logEvent({message:'video in background', time:this.rlvStatus.time})
        this.inBackground = true
        delete this.tsReturn
        delete this.recovery
        delete this.tsLagging
        this.deliveryMeter?.interrupt()
        this.freezeMonitor?.suspend()
    }

    /** The app is visible again: the video continues at the position that the rider has reached in the meantime */
    onForeground() {
        if (!this.inBackground)
            return

        this.inBackground = false
        if (this.isStopped)
            return

        this.logEvent({message:'video back in foreground', time:this.rlvStatus.time})
        this.tsReturn = this.tsSeek = Date.now()
        this.progressSamples = []
        this.rlvStatus.isStalled = false
        delete this.rlvStatus.tsStalled
        this.deliveryMeter?.interrupt()

        if (this.isPaused)
            return
        this.rlvStatus.tsResume = this.tsReturn
        this.videoTimeAtResume = this.rlvStatus.tsProgress===undefined ? undefined : this.rlvStatus.time
        this.startFreezeMonitor()
    }

    reset() {
        this.logEvent({message:'video reset'})
        this.freezeMonitor?.finish()
        this.init(0,{loopMode: this.loopMode, observer: this.observer})
        delete this.endTime
    }

    stop() {
        this.logEvent({message:'video stopped'})
        this.freezeMonitor?.finish()
        this.send('rate-update',0)
        this.isPaused = true
        this.isStopped = true

        delete this.endTime
        delete this.prevDelta
        this.logPlaybackSummary()
    }

    setBufferedTime(time:number) {
        
        this.tsStart = this.tsStart ??Date.now()
        
        this.bufferedTime = time
    }

    /**
     * Sets the size of the video file, which allows to log the speed of the connection in Mbit/s
     *
     * @param bytes size of the complete file
     * @returns the average bitrate of the video in Mbit/s, undefined if it can not be calculated
     */
    setFileSize(bytes:number):number|undefined {
        const bitrate = bytes*8/this.mapping?.at(-1)?.time/1e6
        this.videoBitrate = Number.isFinite(bitrate) && bitrate>0 ? bitrate : undefined
        return this.videoBitrate
    }

    /**
     * Measures the speed of the connection while the player fills its buffer at the start of the ride. To be called
     * with every position that the player reports, also before the rider starts
     */
    onInitialLoad(time:number, e?:{networkState?:number, bufferedTime?:number}):void {
        if (this.videoSource!=='remote' || this.isStopped)
            return

        this.fillMeter = this.fillMeter ?? new BufferFillMeter( (result) => this.logInitialLoad(result) )
        this.fillMeter.onProgress(time, e?.bufferedTime, e?.networkState)
    }

    protected logInitialLoad({rate, isMinimum, seconds, bufferedAhead}:BufferFillResult):void {
        const round = (value?:number,digits=2) => value===undefined ? undefined : n(value,digits)
        const connectionSpeed = rate===undefined || this.videoBitrate===undefined ? undefined : rate*this.videoBitrate

        this.logEvent({message:'video delivery rate', phase:'start', deliveryRate:round(rate), connectionSpeed:round(connectionSpeed), isMinimum,
            videoBitrate:round(this.videoBitrate), measuredSeconds:round(seconds,1), bufferedAhead:round(bufferedAhead,1),
            reason:rate===undefined ? 'buffer already full' : undefined})
    }

    getRate():number {
        if (this.isPaused || this.isStopped)
            return 0
        return this.rlvStatus.rate
    }

    onVideoEnded() { 
        this.logEvent({message:'video ended'})
        this.freezeMonitor?.finish()
        this.isStopped = true
    }

    /** raises the rate limit step by step, once the player copes again after it had to wait for data */
    protected recoverRateLimit() {
        if (this.videoSource==='remote' || this.tsLastIssue===undefined || this.isStarving())
            return

        const timeSinceLastIssue = (Date.now()-this.tsLastIssue)/1000
        const timeSinceLastRateIncrease = (Date.now()-(this.tsLastRateIncrease??0))/1000
        if (timeSinceLastIssue<=5 || timeSinceLastRateIncrease<=1 || !Number.isFinite(this.bufferedTime) || this.bufferedTime<0.75)
            return

        this.maxRate = Math.min(this.maxRate+0.2, MAX_PLAYBACK_RATE)
        this.tsLastRateIncrease = Date.now()
        this.bufferedTimePrevIncrease = this.bufferedTime

        if (timeSinceLastIssue>10 && this.bufferedTime>=2.5)
            this.maxRate = MAX_PLAYBACK_RATE

        this.clearRateIssueAtMaxRate()
    }

    protected clearRateIssueAtMaxRate() {
        if (this.maxRate===MAX_PLAYBACK_RATE) {
            delete this.tsLastIssue
            delete this.bufferedTimePrevIncrease
            delete this.bufferedTimeIssue
        }
    }

    onVideoPlaybackUpdate(time:number,rate:number,e:{readyState?:number, networkState?:number, bufferedTime?:number} ) {

        try {
            this.endTime = this.endTime ?? this.getVideoTimeByPosition(this.route.description?.distance)
            const endTime = this.endTime


            if (this.isStopped || this.isPaused)
                return

            if ( time> endTime-0.3 && !this.loopMode && !this.rlvStatus.timeRequested) { 
                this.updateRate(0)
                return
            }

            const tsStart = Date.now()
            this.rlvPrev = {...this.rlvStatus}
            this.playerState = {readyState:e?.readyState, networkState:e?.networkState}

            this.tsStart = this.tsStart ??Date.now()
            const updates:string[] = []

            if (e.bufferedTime!==undefined) {
                this.setBufferedTime(e.bufferedTime)
            }

            if (this.videoSource==='remote' && this.rlvStatus.timeRequested===undefined) {
                this.deliveryMeter?.onProgress(time, this.bufferedTime, e.networkState)
                this.remoteRateLimit?.onProgress(this.bufferedTime, e.networkState, time)
            }

            if (this.rlvStatus.timeRequested!==undefined && time>=this.rlvStatus.timeRequested-SEEK_TOLERANCE) {
                delete this.rlvStatus.timeRequested
                this.seekConfirmed = true
                if (!this.recovery)
                    this.resetRateLimitAfterForward()
                this.progressSamples = []
                this.logEvent({message:'video forwarded', time})
                this.freezeMonitor.onSeek()
                
                updates.push('rlv:time-reset')
            }
            else if (this.rlvStatus.timeRequested!==undefined) {
                //console.log('# waiting for video time', time, this.rlvStatus.timeRequested)
            }

            
            else if (this.rlvStatus.rateRequested!==undefined && rate>=this.rlvStatus.rateRequested)  {
                delete this.rlvStatus.rateRequested 
                delete this.rlvStatus.tsLastRateRequest

                this.recoverRateLimit()
            }
            else if (this.rlvStatus.rateRequested!==undefined && (Date.now()-(this.rlvStatus.tsLastRateRequest??0)>2000)) {          
                delete this.rlvStatus.rateRequested
                this.logEvent({message:'video rate update timeout'})
                
            }
            // a limited rate, which is too close to the current one, is never requested. The limit
            // therefore also has to recover while the player just keeps playing
            else if (this.rlvStatus.rateRequested===undefined && rate>0 && !this.rlvStatus.isStalled) {
                this.recoverRateLimit()
            }

            this.checkRecovered(time)
            this.checkReloaded(time)
            this.checkIfStalledEnded(time)
            this.checkSeekTimeout()

            if (this.isPaused) {
                this.rlvStatus.ts = Date.now()
                this.rlvStatus.time = time
                this.rlvStatus.rate = 0
                return
            }

            const prevTime = this.rlvPrev.time

            this.rlvStatus.ts = Date.now()
            this.rlvStatus.time = time
            this.rlvStatus.rate = rate
            this.trackProgress(time)
            this.learnSuccessRate()
            if (rate>0 && time>prevTime)
                this.localRateLimit?.onPlaying()
            this.freezeMonitor.onProgress(time)
            if (this.rlvStatus.tsProgress===undefined || time>prevTime)
                this.rlvStatus.tsProgress = Date.now()

            if ( this.isNextLap(time) ) {
                const vt = this.getLapTime(time)
                const mapping = this.getMappingByTime(vt)
                if (mapping) {
                    this.rlvStatus.routeDistance = this.getPositionByVideoTime(vt)
                    this.rlvStatus.speed = mapping.videoSpeed
                    this.rlvStatus.lap++
                    this.rlvStatus.lapRequested = true
                }       

                // this.rlvStatus.speed should be set by now. If not: log an error, as this might lead to incorrect rate updates
                if (this.rlvStatus.speed==null) {
                    this.logError( new Error('RLV Speed undefined'), 'onVideoPlaybackUpdate',{mapping})
                }

                updates.push('rlv:lap')
                
            }           
            else {
                if (this.rlvStatus.lapRequested && time<prevTime && time<10) { // new lap confirmed
                    delete this.rlvStatus.lapRequested
                }

                const vt = this.loopMode ? this.getLapTime(time) : (time>this.getTotalTime() ? this.getTotalTime() : time)
                const mapping = this.getMappingByTime(vt)
                if (mapping) {
                    this.rlvStatus.routeDistance = this.getPositionByVideoTime(vt)
                    this.rlvStatus.speed = mapping.videoSpeed
                }       
                if (this.rlvStatus.routeDistance>this.rlvPrev.routeDistance) {
                    updates.push('rlv:distance')
                }
            }

            if (this.rlvStatus.speed!==this.rlvPrev.speed) {
                updates.push('rlv:speed')
            }

            this.cpuTime = (this.cpuTime??0) + (Date.now()-tsStart)

            this.onUpdate(updates)


        }
        catch(err) {
            this.logError(err,'onVideoPlaybackUpdate')            

        }


       
    }

    onVideoStalled(time:number, _bufferedTime:number) {
        if (this.inBackground)
            return

        this.logEvent({message:'video stalled', time, source:'event'})
        this.rlvStatus.isStalled = true
        this.rlvStatus.tsStalled = this.rlvStatus.tsStalled ?? this.rlvStatus.tsProgress ?? Date.now()
        // the download of a remote video can pause for a moment, while it is still played from the buffer
        if (this.videoSource!=='remote')
            this.limitRateToAchieved()
    }
    onVideoWaiting(time:number, rate:number, bufferedTime:number,buffers:Array<{start:number,end:number}>) {
        this.logEvent({message: 'video waiting',time, bufferedTime,buffers, ...this.playerState})
        this.buffers = buffers
        if (this.inBackground)
            return

        this.freezeMonitor?.onWaiting()

        // ignore while we are resetting time
        if (this.rlvStatus.timeRequested ) {
            return;
        }

        this.cntWaitingEvents++
        if (this.videoSource==='remote') {
            this.onRemoteVideoWaiting(time, rate, bufferedTime)
            return
        }

        // rate was requested might have caused the waiting event (too fast)
        if (this.rlvStatus.rateRequested) {
            if (this.rlvStatus.rateRequested>this.maxSuccessRate) { // we are beyond the fastest confirmed playback rate
                this.maxRate = Math.max(this.maxSuccessRate,0.5)
            }
            else {  // we are less or equal the fastest confirmed playback rate
                // reduce maximum allowed rate for next updates
                this.maxRate = Math.min(1,this.rlvStatus.rateRequested-0.1)
            }
        }

        this.tsLastIssue = Date.now()
        this.bufferedTimeIssue = bufferedTime
        delete this.rlvStatus.rateRequested
        this.rlvStatus.rate = rate
        this.limitRateToAchieved()

        //this.onUpdate(['rlv:waiting'])
    }

    /** the speed the connection currently delivers, undefined (and therefore not logged) if it is not known */
    protected getDeliveredRate():number|undefined {
        const rate = this.deliveryMeter?.getCurrent()?.rate
        return rate===undefined ? undefined : n(rate,2) as number
    }

    /** a remote video waits because of its connection: it gets limited to what the connection delivers */
    protected onRemoteVideoWaiting(time:number, rate:number, bufferedTime:number) {
        delete this.rlvStatus.rateRequested
        this.rlvStatus.rate = rate
        if (this.isPaused)
            return

        this.deliveryMeter?.onWaiting(time, this.lastRateSent)
        this.remoteRateLimit?.onWaiting(time, bufferedTime)
    }

    onActivityUpdate(routeDistance:number,speed:number) {
        if (routeDistance==this.activityStatus.routeDistance && speed==this.activityStatus.speed) {
            return;            
        }
        if (this.isStopped)
            return

        this.activityPrev = {...this.activityStatus}

        const totalDistance = this.route.description.distance
        const distance = Math.max(0, this.loopMode ? routeDistance % totalDistance : Math.min(routeDistance, totalDistance))


        const updates:string[] = []
        if (distance<this.activityStatus.routeDistance-100) {
            updates.push('activity:lap')
            this.activityStatus.lap++
        }
        else if (distance>this.activityStatus.routeDistance) {
            updates.push('activity:distance')
        }
        if (speed!==this.activityStatus.speed) {
            updates.push('activity:speed')
        }

        if (speed>0 && (this.isPaused||this.rlvStatus.speed===undefined)) {
            this.resume()
        }

        this.activityStatus.ts = Date.now()
        this.activityStatus.routeDistance = distance
        this.activityStatus.speed = speed      

        if (this.inBackground)
            return
        
        this.checkIfStalled()
        this.checkPlayerError()
        this.checkStallRecovery()
        this.checkSeekTimeout()

        this.onUpdate(updates)

    }

    onUpdate( updates:string[]=[] ) {
        if (this.isStopped  || this.rlvStatus.timeRequested || this.inBackground || this.isWaitingForRider())
            return
        if (!updates?.length)
            return

        try {
            const tsStart = Date.now()
            
            const totalDistance = this.route.description.distance

            const sRlv = (source:'rlv' | 'activity') => {
                const tDelta = (source==='rlv' ? Math.min(Date.now()-this.rlvStatus.ts, MAX_EXTRAPOLATION) : Date.now()-this.activityStatus.ts)/1000
                const s0 = source==='rlv' ? this.rlvStatus.routeDistance : this.activityStatus.routeDistance
                const v = source==='rlv' ? (this.rlvStatus.speed??0)/3.6*(this.rlvStatus.rate??1) : (this.activityStatus.speed??0)/3.6
                return s0 + (tDelta)*v            
            }

            let rlvDistance = sRlv('rlv')
            let actDistance = sRlv('activity')

            if (updates.includes('rlv:lap')) {
                //console.log( '# distance after lap update', rlvDistance, {tDelta:Date.now()-this.rlvStatus.ts, s0:this.rlvStatus.routeDistance, v:this.rlvStatus.speed/3.6},this.rlvStatus )

            }


            const canLog = ()=> {
                const changed = updates.filter( u=>u!=='rlv:distance') 
                return (changed.length>0 || Date.now()-(this.rlvStatus.tsVideoUpdate??0)>1000) 
            }
            const isNewVideoUpdate = ()=> {
                if (!canLog())
                    return false
                return updates.some( u=>u.startsWith('rlv'))
            }

            const log = ()=> {
                if (!canLog())
                    return

                // add debug info if delta is large
                let debug={}                
                if (Math.abs(delta)>1000) { 
                    const mapping = this.getMappingByTime(this.rlvStatus.time) 
                    const tDelta = (Date.now()-this.rlvStatus.ts) /1000
                    const s0 = this.rlvStatus.routeDistance 
                    const v = this.rlvStatus.speed/3.6*(this.rlvStatus.rate??1) 
                    debug = {mapping, tDelta, s0, v}

                }

                // add debug info if no valid rlv distance is available
                if (f(rlvDistance)==='-') {
                    debug = { ...debug, rlvStatus:this.rlvStatus, activityStatus: this.activityStatus }
                }
                this.logEvent({message:'video playback update',updates:updates.join('|'),delta:n(delta,1), bufferedTime:n(this.bufferedTime,1), rlvDistance:f(rlvDistance), actDistance:f(actDistance), 
                                    rlvTime: n(this.rlvStatus?.time,2),rate: n(this.rlvStatus.rate,2), maxRate: n(this.maxRate,2), maxSuccessRate: n(this.maxSuccessRate,2), measuredRate: this.getDeliveredRate(),...debug  })

            }

            if (this.loopMode && actDistance>totalDistance) {
                actDistance = actDistance % totalDistance
                rlvDistance = rlvDistance % totalDistance
            }


            let delta = rlvDistance-actDistance
            if (this.loopMode) {
                const deltaActAhead = rlvDistance-(actDistance+totalDistance)
                const deltaRlvAhead = (rlvDistance+totalDistance)-actDistance
                // get the value with the lowest abs value from delta, deltaActAhead and deltaRlvAhead                
                delta = [delta, deltaActAhead, deltaRlvAhead].reduce((best, cur) => Math.abs(cur) < Math.abs(best) ? cur : best, delta)        
            }

            if (Math.abs(delta)>Math.abs(this.maxDelta)) {
                this.maxDelta = delta
            }

            log()
            this.checkSlowConnection(delta)

            if (isNewVideoUpdate()) {
                this.rlvStatus.tsVideoUpdate = Date.now()
            }

            
            if (!this.rlvStatus.timeRequested) {

                if ( this.isForwardNeeded(delta) ) {

                    const newTime = this.getVideoTimeByPosition(actDistance) 
                    if (newTime-this.rlvStatus.time>1) {
                        this.logEvent({message:'video forward requested', newTime})
                        this.updateTime( newTime)
                        this.prevDelta = delta
                    }
                    else {
                        const time = this.rlvStatus.time
                        const vt = this.loopMode ? this.getLapTime(time) : (time>this.getTotalTime() ? this.getTotalTime() : time)
                        const mapping = this.getMappingByTime(vt)

                        this.logEvent({message:'video forwarded skipped', 
                            newTime,rlvTime:this.rlvStatus.time,rlvSpeed:this.rlvStatus.speed, rate:this.rlvStatus.rate,
                            routeDistance:this.rlvStatus.routeDistance, tDelta:Date.now()-this.rlvStatus.ts,
                            mapping
                        })
                    }
                }
                else {
                    this.prevDelta = delta
                    if (delta===0) {
                        if (updates.includes('activity:speed') || updates.includes('rlv:speed') ) {
                            this.updateRate(this.getKeepPaceRate())
                        }
                        this.cpuTime = (this.cpuTime??0) + (Date.now()-tsStart)
                        return
                    }

                    this.updateRate(this.getCorrectedRate(delta))
                }

            }
        

            this.cpuTime = (this.cpuTime??0) + (Date.now()-tsStart)


        }
        catch(err) {
            this.logError(err,'onUpdate')
            
        }


    }

    /** after a return from the background, the position of the rider is outdated until the next activity update */
    protected isWaitingForRider():boolean {
        return this.tsReturn!==undefined && this.activityStatus.ts<this.tsReturn
    }

    protected isForwardNeeded(delta:number):boolean {
        const isReturning = this.tsReturn!==undefined
        delete this.tsReturn
        if (isReturning && delta<-MIN_RETURN_GAP)
            return true

        return Math.abs(delta)>MAX_DELTA && this.canRequestForward() && !this.suppressForward(delta)
    }

    protected canRequestForward():boolean {
        return Date.now()-(this.rlvStatus.tsLastTimeRequest??0)>MAX_FWD_FREQ
    }

    /**
     * The player of a remote video has (almost) nothing buffered: a forward would seek into data that is not 
     * downloaded and freeze the video again. The video is left to lag behind the rider (the rate correction
     * continues, limited to what the connection delivers) until the buffer has recovered.
     * The same applies as long as the connection is known to be slow: the forward would throw away the buffer
     */
    protected suppressForward(delta:number):boolean {
        if (this.videoSource!=='remote')
            return false
        const starving = Number.isFinite(this.bufferedTime) && this.bufferedTime<MIN_STARVING_BUFFER
        if (!starving && !this.remoteRateLimit?.isActive())
            return false
        if (Math.abs(delta)>MAX_LAG_STARVING)
            return false

        this.forwardsSuppressed++
        if (Date.now()-(this.tsLastFwdSuppressedLog??0)>=FWD_SUPPRESSED_LOG_INTERVAL) {
            this.tsLastFwdSuppressedLog = Date.now()
            this.logEvent({message:'video forward suppressed', reason:starving ? 'starving-buffer' : 'slow-connection', delta:n(delta,0), bufferedTime:n(this.bufferedTime,1)})
        }
        return true
    }

    /** reports (once), that the video can not keep up with the rider, because its connection is too slow */
    protected checkSlowConnection(delta:number) {
        if (this.slowConnectionReported || this.isPaused)
            return

        const isLagging = this.videoSource==='remote' && this.remoteRateLimit?.isActive() && delta<=-SLOW_CONNECTION_LAG
        if (!isLagging) {
            delete this.tsLagging
            return
        }

        this.tsLagging = this.tsLagging ?? Date.now()
        if (Date.now()-this.tsLagging<SLOW_CONNECTION_DURATION)
            return

        this.slowConnectionReported = true
        this.logEvent({message:'video slow connection', delta:n(delta,0), measuredRate:this.getDeliveredRate()})
        this.send('slow-connection')
    }

    /** the player waits for data (or does not play at all) and has no considerable buffer to play from */
    protected isStarving():boolean {
        // a local file does not have to be downloaded: asking for less would not help
        if (this.videoSource==='local' || this.videoSource==='converted')
            return false
        const readyState = this.playerState?.readyState
        return readyState!==undefined && readyState<3 && Number.isFinite(this.bufferedTime) && this.bufferedTime<MIN_STARVING_BUFFER
    }

    protected trackProgress(time:number) {
        const now = Date.now()
        const last = this.progressSamples.at(-1)
        if (last && time<last.time)     // video was reset, or started a new lap
            this.progressSamples = []

        this.progressSamples.push({ts:now, time})
        const oldest = now-2*MEASURE_WINDOW
        while (this.progressSamples.length>2 && this.progressSamples[0].ts<oldest)
            this.progressSamples.shift()
    }

    /**
     * The rate (video seconds per second) that the video really played with during the last seconds
     * @returns undefined, if there is not enough data to tell
     */
    protected getMeasuredRate():number|undefined {
        const now = Date.now()
        const last = this.progressSamples.at(-1)
        if (!last || now-last.ts>MEASURE_WINDOW)
            return undefined

        // the most recent sample that is at least one window older than the latest
        const first = this.progressSamples.findLast( s=> last.ts-s.ts>=MEASURE_WINDOW)
        if (!first)
            return undefined

        return Math.max(0,(last.time-first.time)/((last.ts-first.ts)/1000))
    }

    /** raises the rate that is known to work, but only up to what the player has really achieved */
    protected learnSuccessRate() {
        const measured = this.getMeasuredRate()
        if (measured===undefined || this.rlvStatus.isStalled || !Number.isFinite(this.bufferedTime) || this.bufferedTime<=1)
            return

        this.measuredRateMax = Math.max(this.measuredRateMax??0, measured)
        this.maxSuccessRate = Math.max(this.maxSuccessRate, Math.min(this.rlvStatus.rate, measured))
    }

    /**
     * The player starves: whatever it was asked for, it did not deliver. The limit for the next requests is
     * the rate that it was really playing with (at least normal speed) 
     */
    protected limitRateToAchieved() {
        const cap = Math.max(1, this.getMeasuredRate() ?? 1)
        this.maxRate = Math.min(this.maxRate, cap)
        this.tsLastIssue = Date.now()
    }

    /** A forward does not tell anything new about a remote connection: what was learned about its speed stays */
    protected resetRateLimitAfterForward() {
        if (this.videoSource==='remote')
            return

        delete this.tsLastIssue
        delete this.bufferedTimeIssue 
        this.maxSuccessRate = 1
        this.maxRate = MAX_PLAYBACK_RATE
    }

    /**
     * Calculates the playback rate that closes the given delta (in m) within ~5 seconds
     * The rate is limited, so that catching up does not require excessive playback rates
     * (large gaps are closed by forwarding the video instead)
     */
    protected getCorrectedRate(delta:number):number {
        const tTarget = 5 // aim is to reach delta=0 in 5 seconds
        const maxCorrection = Math.max(20,this.rlvStatus.time<100 ? 15 : (this.bufferedTime??0)/2.5*15) // max correction in m withing tTarget
        const correction = Math.sign(delta)*Math.min(Math.abs(delta),maxCorrection)

        if (!this.rlvStatus.speed) 
            return 1

        const rate=(this.activityStatus.speed-correction/tTarget*3.6)/this.getVideoSpeed()
        return Math.min(rate, this.getKeepPaceRate()+MAX_RATE_BOOST)
    }

    protected getVideoSpeed():number {
        return Math.max(this.rlvStatus.speed, MIN_VIDEO_SPEED)
    }

    protected getKeepPaceRate():number {
        return this.rlvStatus.speed ? this.activityStatus.speed/this.getVideoSpeed() : 1
    }

    /**
     * a seek that does not complete would block the synchronisation for the rest of the ride
     */
    protected checkSeekTimeout() {
        const time = this.rlvStatus.timeRequested
        if (time===undefined || this.isPaused || this.isStopped || this.inBackground)
            return
        if (Date.now()-(this.tsSeek??Date.now())<SEEK_TIMEOUT)
            return

        if (this.seekRetried) {
            this.logEvent({message:'video forward timeout', newTime:time})
            delete this.rlvStatus.timeRequested
            if (this.failuresWithoutProgress>0)
                this.requestReload('seek-timeout')
            return
        }

        this.logEvent({message:'video forward retry', newTime:time})
        this.seekRetried = true
        this.tsSeek = Date.now()
        this.send('time-update', time)
    }

    /**
     * Decides if a rate change should be skipped, as the player is still busy with the previous one 
     * or as the change is too small to be worth disturbing the playback
     */
    protected isRateChangeTooFrequent(rate:number):boolean {
        const current = this.rlvStatus.rate
        if (this.isPaused || this.isStopped || !current || rate===0)
            return false

        if (Date.now()-(this.tsLastRateUpdate??0)<MIN_RATE_UPDATE_INTERVAL)
            return true

        return Math.abs(rate-current) < MIN_RATE_CHANGE*current
    }

    /**
     * limits the requested rate to the maximum that the player has been able to handle so far
     */
    protected limitRate(requested:number):number {
        // the player could not be woken up: don't ask it for more than normal speed until it plays again
        if (this.recovery?.failed)
            requested = Math.min(requested,1)

        if (this.videoSource==='remote') {
            this.maxRate = this.remoteRateLimit?.getLimit(this.bufferedTime) ?? MAX_PLAYBACK_RATE
            return Math.max(0, Math.min(requested, this.maxRate))
        }

        requested = Math.min(requested, this.localRateLimit?.get() ?? MAX_PLAYBACK_RATE)
        if (this.tsLastIssue===undefined) {
            return Math.max(0, Math.min(requested, this.maxRate))
        }

        const maxTarget = this.bufferedTime>1 ? (this.maxSuccessRate+this.maxRate)/2 : this.maxSuccessRate
        return Math.max(0, Math.min(requested, maxTarget))
    }

    updateRate(requested:number) {

        if (requested===undefined)
            return
        if (Number.isNaN(requested)) {
            delete this.rlvStatus.rateRequested
            return
        }

        const rate = this.limitRate(requested)

        // compared after limiting: a video that plays faster than the limit has to be slowed down
        if (!this.isPaused && !this.isStopped && this.rlvStatus.rate!==undefined && Math.abs(rate-this.rlvStatus.rate)<0.01)  {
            delete this.rlvStatus.rateRequested
            return;
        }

        if (rate===this.rlvStatus.rate)
            return;

        // a player that starves does not get asked for more
        if (rate>0 && rate>(this.rlvStatus.rate??0) && this.isStarving())
            return

        if (!!this.rlvStatus.rateRequested && rate===this.rlvStatus.rateRequested)
            return

        if (this.isRateChangeTooFrequent(rate))
            return

        this.tsLastRateUpdate = Date.now()
        this.logEvent({message:'video rate update requested', rate:Math.round(rate*100)/100})
        

        if (this.isPaused && rate>0) {
            this.resume()
        }
        else if (this.isPaused && rate===0) {
            delete this.rlvStatus.rateRequested
            return
        }

        this.rlvStatus.rateRequested = rate
        this.rlvStatus.tsLastRateRequest = Date.now()

        this.send('rate-update', rate)                

    }

    updateTime(time:number) {
        if (this.rlvStatus.timeRequested)
            return

        this.rlvStatus.tsLastTimeRequest = Date.now()
        if (this.videoSource!=='remote')
            delete this.tsLastIssue
        delete this.tsLastRateIncrease
        delete this.recovery
        delete this.videoTimeAtResume

        this.seek(time)
    }

    protected seek(time:number) {
        this.rlvStatus.timeRequested = time
        this.seekTarget = time
        this.rlvStatus.ts = Date.now()
        this.tsSeek = Date.now()
        this.seekRetried = false
        this.freezeMonitor?.onForward(time)
        this.deliveryMeter?.interrupt()
        this.remoteRateLimit?.onSeek()
        delete this.tsLastRateUpdate
        delete this.rlvStatus.rateRequested
        delete this.rlvStatus.tsLastRateRequest

        this.send('time-update', time)
    }

    getCurrentPlaybackSpeed() {
        const {rate,speed} = this.rlvStatus
        return rate*speed
    }



    /**
     * returns the video time in seconds for a given routeDistance in meters
     * if loopMode is enabled, the routeDistance is wrapped around the total route distance
     * @param routeDistance the route distance in meters
     * @returns the video time in seconds
     */
    getVideoTimeByPosition(routeDistance:number):number {
        try {
            const mappings = this.mapping

            const totalDistance = this.route.description.distance
            const distance = Math.max(0,this.loopMode ? routeDistance % totalDistance : Math.min(routeDistance, totalDistance))

            if (!mappings?.length || distance===0) {
                return 0;
            }

            // end of video reached ? last mapping record represents enf of video
            if ( distance===totalDistance)  {
                return mappings.at(-1).time
            }

            const mapping = this.getMappingByDistance(routeDistance)
            if (!mapping)   {
                return 0
            }

            if (mapping.videoSpeed===undefined || mapping.videoSpeed===null) {
                const idx = mappings.indexOf(mapping)
                if (idx===mappings.length-1) {
                    mapping.videoSpeed = mappings[idx-1].videoSpeed??mappings[0].videoSpeed
                }
                else {
                    mapping.videoSpeed = mappings[idx+1].videoSpeed
                }
            }

            const s0 = mapping.distance
            const v = mapping.videoSpeed/3.6
            const t = mapping.time===0 ? mapping.time +distance/v : mapping.time +(distance-s0)/v

            if (!Number.isNaN(t) ) {
                return t
            }
            else {
                this.logEvent({message:'error', fn:'getVideoTimeByPosition', error:'invalid time', routeId:this.route.description.id,routeDistance,mapping, distance, s0, v, t})
                return 0
            }

        }
        catch(err) {
            this.logError(err,'getVideoTimeByPosition')
            return 0
        }

    }
    getPositionByVideoTime(vt:number):number {

        try  {
            let time = vt
            const mappings = this.mapping


            const totalTime = mappings.at(-1).time
            if (time>totalTime){
                time = totalTime
            }

            const mapping = this.getMappingByTime(time)

            if (!mapping)   
                return 0
            if (mapping.time>=time) {
                return mapping.distance
            }

            const s0 = mapping.distance
            const v = mapping.videoSpeed/3.6
            const t = mapping.time
            const distance = s0 + (time-t)*v

            return distance

        }
        catch(err) {
            this.logError(err,'getPositionByVideoTime',{routeId:this.route.description.id,time:vt, mappings:this.mapping})
            return 0
        }

    }

    getMappingByDistance(routeDistance:number) {

        const {points} = this.route?.details??{}

        const mappings = this.mapping
        const totalDistance = this.route?.description?.distance??0
        const distance = this.loopMode ? routeDistance % totalDistance : Math.min(routeDistance, totalDistance)

        if (!points?.length || !mappings?.length)
            return undefined;
        
        const mappingIdx = mappings.findIndex( (m) => m.distance>=distance ) 
        if (mappingIdx===-1)    
            return undefined;
        let mapping = mappings[mappingIdx]
        if (mappingIdx>0 && mapping.distance>distance) {
            mapping = mappings[mappingIdx-1]            
        }

        return mapping
    }

    getMappingByTime(time:number) {

        const mappings = this.mapping
        if (!mappings?.length)
            return undefined;

        const totalTime = mappings.at(-1).time
        if (totalTime<=time) {
            return mappings.at(-1)
        }

        
        const mappingIdx = mappings.findIndex( (m) => m.time>=time ) 
        if (mappingIdx===-1)    
            return undefined;
        let mapping = mappings[mappingIdx]
        if (mappingIdx>0 && mapping.time>time) {
            mapping = mappings[mappingIdx-1]            
        }

        return mapping
    }


    protected init(startPos: number, props: { loopMode?: boolean; observer?: Observer; }) {
        try {
            this.rlvStatus = {
                ts: Date.now(),
                rate: 0,
                time: this.getVideoTimeByPosition(startPos),
                routeDistance: startPos,
                speed: this.getMappingByDistance(startPos)?.videoSpeed,
                lap: 1,
            };

            this.activityStatus = {
                ts: Date.now(),
                routeDistance: startPos,
                speed: 0,
                lap: 1,
            };

            this.loopMode = props?.loopMode ?? this.route.description.isLoop;
            this.observer = props?.observer;
            this.isPaused = true;
            this.isStopped = false;
            this.maxRate = MAX_PLAYBACK_RATE;
            this.maxSuccessRate = MIN_PLAYBACK_RATE;

            this.cntWaitingEvents = 0;
            this.maxDelta = 0;
            this.progressSamples = []
            this.forwardsSuppressed = 0
            this.stallRecoveries = 0
            this.stallRecoveryFailures = 0
            delete this.recovery
            delete this.videoTimeAtResume
            delete this.seekTarget
            delete this.buffers
            delete this.reload
            delete this.tsReload
            delete this.seekConfirmed
            delete this.playerError
            this.errorReloads = 0
            this.failuresWithoutProgress = 0
            this.reloads = 0
            delete this.measuredRateMax
            delete this.tsLastFwdSuppressedLog
            delete this.tsLagging
            delete this.tsReturn
            this.slowConnectionReported = false
            delete this.tsStart;
            delete this.tsLastRateUpdate;
            delete this.lastRateSent;
            this.cpuTime = 0;
            this.id = generateUUID()
            this.deliveryMeter = new VideoDeliveryMeter( (event) => this.logEvent(event), () => this.videoBitrate )
            this.remoteRateLimit = new RemoteRateLimit(this.deliveryMeter)
            this.localRateLimit = this.videoSource==='local' ? new LocalRateLimit( (event) => this.logEvent(event) ) : undefined
            this.freezeMonitor = new VideoFreezeMonitor(
                (event) => this.logEvent(event),
                () => this.getFreezeMonitorState()
            )

        }
        catch(err) {
            this.logError(err,'init')
        }
    }


    protected getFreezeMonitorState():FreezeMonitorState {
        const requestedRate = this.lastRateSent ?? this.rlvStatus.rate
        return {
            // while a recovery seek is pending, the video is still frozen
            expectedPlaying: !this.isPaused && !this.isStopped && (this.rlvStatus.timeRequested===undefined || this.recovery!==undefined || this.reload!==undefined) && requestedRate>=MIN_PLAYING_RATE,
            videoTime: this.rlvStatus.time,
            requestedRate,
            playerRate: this.rlvStatus.rate,
            bufferedAhead: this.bufferedTime,
            ...this.playerState,
            windowHidden: isWindowHidden(),
            videoSource: this.videoSource,
            measuredRateMax: this.measuredRateMax,
            ...this.deliveryMeter?.getResult(),
            forwardsSuppressed: this.forwardsSuppressed,
            stallRecoveries: this.stallRecoveries,
            stallRecoveryFailures: this.stallRecoveryFailures,
            reloads: this.reloads
        }
    }

    /** an intended standstill is no stall, and the time it took is not held against the player */
    protected onRateSent(rate:number) {
        if (rate===0) {
            this.deliveryMeter?.interrupt()
            this.rlvStatus.isStalled = false
            delete this.rlvStatus.tsStalled
            delete this.recovery
        }
        else if (this.lastRateSent===0) {
            if (this.rlvStatus.tsProgress!==undefined)
                this.rlvStatus.tsProgress = Date.now()
            if (this.videoTimeAtResume!==undefined)
                this.rlvStatus.tsResume = Date.now()
        }
    }

    protected send(event, ...args) {       
        if (event==='rate-update') {
            this.onRateSent(args[0])
            this.lastRateSent = args[0]
            this.freezeMonitor?.onRateRequest(args[0])
        }
        if (this.observer)
            this.observer.emit(event,...args)
    }


    protected isNextLap(vt:number):boolean {
        try  {
            const time = vt
            const totalTime = this.mapping.at(-1).time
            return  (time>totalTime && this.loopMode && !this.rlvStatus.lapRequested)
        }
        catch(err) {
            this.logError(err,'isNextLap')
            return false
        }

    }

    protected getTotalTime():number {
        return this.mapping.at(-1).time        
    }

    protected getLapTime(vt:number):number {
        try  {
            const totalTime = this.mapping.at(-1).time
            return  vt%totalTime
        }
        catch(err) {
            this.logError(err,'getLapTime')
            return vt
        }
        
    }


    protected validateMappings(route:Route) {
        try {
            const mappings = route?.details?.video?.mappings
            if (!mappings || mappings?.length<2)
                return;

            const first = mappings[0]
            const second = mappings[1]
            
            if (first.distance !== 0) {
                // insert new record into mappings with distance and time=0
                const newMappings = [...mappings]
                newMappings.unshift({distance:0,time:0,videoSpeed:second.videoSpeed})
                route.details.video.mappings = newMappings
            }

        }
        catch(err) {
            this.logError(err,'validateMappings')
        }

    }

    /**
     * Some video files contain a last record that jumps back in time. As the last record represents the end
     * of the video, the video would be stopped at this time
     */
    protected removeInvalidEnd(mappings:VideoMapping[]):VideoMapping[] {
        const result = [...mappings]
        while (result.length>1 && result.at(-1).time<result.at(-2).time) {
            const removed = result.pop()
            // the speed of the previous record was calculated from the removed one
            const last = result.pop()
            result.push({...last, videoSpeed:result.at(-1)?.videoSpeed ?? last.videoSpeed})
            this.logEvent({message:'video mapping ignored', reason:'jumps back in time', time:n(removed.time,1), prevTime:n(last.time,1), distance:removed.distance})
        }
        return result
    }

    protected   initCorrectedMapping( routeData:RouteApiDetail) {

        // Some video files contain an incomplete mapping (in extrem case: just one record with constant VideoSpeed)
        // The parsers do not address this
        // But as we need to have the mapping for the whole distance of the video, we need to correct these cases here
        // otherwise the video playback would be "stuttering"

        if (!routeData?.video?.mappings || !Array.isArray(routeData.video.mappings)) {
            return;
        }

        try {
            const mappings = routeData.video.mappings;
            const totalDistance = routeData.distance;
            const framerate = routeData.video.framerate
            
            const newMappings = this.removeInvalidEnd(mappings)
            this.mapping = newMappings

            let lastRecord = newMappings.at(-1)
            let error = false

            // if the mappings do not cover the full distance, fill up with records containing constant speed (every 1s)
            while (lastRecord?.distance<totalDistance && lastRecord?.videoSpeed>0 && !error) {
                try {
                    let time = Math.floor(lastRecord.time)+1
                    const t = time-lastRecord.time
                    const v = lastRecord.videoSpeed/3.6
                    const s = v*t
                    let distance = lastRecord.distance + s

                    if (distance>totalDistance) {
                        const s = totalDistance-lastRecord.distance
                        const t = s/v
                        time = lastRecord.time+t
                        distance = totalDistance

                    }          
                    const frame =   Math.round(time*framerate)
                    newMappings.push({...lastRecord, frame, time, distance})
                }
                catch(err) {
                    error = err
                }
                lastRecord = newMappings.at(-1)
            }

            return newMappings;

        }
        catch(err) {
            this.logError(err,'initCorrectedMapping')
        }

    }


    protected logPlaybackSummary() {
        // if previous log was done within last minute, don't log again
        if (Date.now()-(this.tsLastSummeryLog??0)<60000)
            return;

        const totalTime = Date.now()-this.tsStart
        this.logEvent({message:'video playback summary', routeId:this.route.description.id, maxDelta: n(this.maxDelta,1), cntWaiting:this.cntWaitingEvents, totalTime:f(totalTime??0), cpuTime: f(this.cpuTime??0), pct: n(this.cpuTime/totalTime*100,1)})
        this.tsLastSummeryLog = Date.now()

    }

    protected checkIfStalled() {
        if ( this.rlvStatus.tsProgress===undefined)
            return 

        const timeSinceLastUpdate = Date.now()-this.rlvStatus.tsProgress
        const timeSinceLastResume = Date.now()-(this.rlvStatus.tsResume??0)

        const timeToCheck = Math.min(timeSinceLastUpdate,timeSinceLastResume)
        if (timeToCheck>2000 && !this.rlvStatus.isStalled && this.isPlaybackRequested() && !this.isPaused && !this.isStopped) { 
            this.rlvStatus.isStalled = true
            this.rlvStatus.tsStalled = timeToCheck===timeSinceLastUpdate ? this.rlvStatus.tsProgress : this.rlvStatus.tsResume
            this.logEvent( {message:'video stalled', time:this.rlvStatus.time,source:'timeout', windowHidden:isWindowHidden() })
            if (this.videoSource==='remote')
                this.remoteRateLimit?.onStalled()
            else
                this.limitRateToAchieved()

            if (this.isStalledByRate())
                this.localRateLimit?.onStalled(this.rlvStatus.rate)
        }
    }

    /**
     * A seek or a start after a pause can take long at any rate, and the timers of a hidden window are slowed down:
     * these stalls do not tell anything about the rate the computer is able to play
     */
    protected isStalledByRate():boolean {
        return this.rlvStatus.timeRequested===undefined && this.videoTimeAtResume===undefined && !isWindowHidden()
    }

    /**
     * The player reported an error during the playback and stopped: the video is loaded again. During a pause
     * this is done as soon as the ride continues
     *
     * @param error the error as reported by the player
     */
    onPlaybackError(error?:{code?:number}) {
        if (this.isStopped || this.videoSource==='converted')
            return

        this.playerError = {code:error?.code}
        this.checkPlayerError()
    }

    protected checkPlayerError() {
        if (!this.playerError || this.isPaused || this.isStopped || this.inBackground)
            return

        const timeSinceReload = Date.now()-(this.tsReload??0)
        if (timeSinceReload>=MIN_RELOAD_INTERVAL)
            this.errorReloads = 0

        const delay = ERROR_RELOAD_DELAYS[this.errorReloads]
        if (delay!==undefined && timeSinceReload<delay)
            return

        const {code} = this.playerError
        delete this.playerError
        if (delay===undefined)
            return

        this.errorReloads++
        const skip = code===MEDIA_ERR_DECODE ? ERROR_SKIP*this.errorReloads : 0
        this.reloadVideo('player-error', this.rlvStatus.time+skip)
    }

    /** wakes up a player which does not play, although it should be able to */
    protected checkStallRecovery() {
        // seeking does not help a player that is waiting to be loaded again
        if (this.playerError)
            return

        // a pending forward is left alone, a pending recovery seek may be followed by the next attempt
        if (this.isPaused || this.isStopped || (this.rlvStatus.timeRequested!==undefined && !this.recovery))
            return

        // after a failure only a confirmed seek shows that the player still reacts
        if (this.failuresWithoutProgress>0 && !this.seekConfirmed)
            return

        const kind = this.getRecoveryKind()
        if (!kind || Date.now()-(this.recovery?.tsAttempt??0)<RECOVERY_AFTER)
            return

        const attempts = this.recovery?.attempts??0
        if (attempts<MAX_RECOVERY_ATTEMPTS)
            this.startRecovery(kind, attempts+1)
        else if (!this.recovery.failed)
            this.giveUpRecovery()
    }

    /**
     * The rate that was asked for decides, if the video should be playing: a player that was paused does not
     * report anymore, so its last reported rate stays
     */
    protected isPlaybackRequested():boolean {
        return (this.lastRateSent ?? this.rlvStatus.rate)>=MIN_PLAYING_RATE
    }

    /** why the player needs to be woken up - undefined, if it does not */
    protected getRecoveryKind():StallRecovery['kind']|undefined {
        // nothing requested yet (just resumed) is no request to stand still
        if (this.lastRateSent!==undefined && this.lastRateSent<MIN_PLAYING_RATE)
            return
        if (this.isStuckAfterResume())
            return 'resume'
        if (this.isStuckWithData())
            return 'nudge'
    }

    protected isStuckAfterResume():boolean {
        const speed = this.activityStatus.speed
        if (this.videoTimeAtResume===undefined || !Number.isFinite(speed) || speed<=0)
            return false
        // at the start of a new lap the video time goes backwards, which is no sign of a stuck video
        if (this.rlvStatus.lapRequested || (this.videoSource==='converted' && !this.hasRecoveryBuffer()))
            return false
        return this.rlvStatus.time<=this.videoTimeAtResume+RECOVERY_PROGRESS && Date.now()-this.rlvStatus.tsResume>=RECOVERY_AFTER
    }

    protected isStuckWithData():boolean {
        const {isStalled,tsStalled} = this.rlvStatus
        if (!isStalled || Date.now()-(tsStalled??Date.now())<RECOVERY_AFTER)
            return false
        return this.videoSource==='local' || this.hasRecoveryBuffer()
    }

    protected hasRecoveryBuffer():boolean {
        return this.bufferedTime>=MIN_RECOVERY_BUFFER
    }

    /**
     * The video time to seek to: the position of the rider, if the data for it is available, otherwise
     * the current position
     */
    protected getRecoveryTarget(kind:StallRecovery['kind'], attempt:number):number {
        const {time} = this.rlvStatus
        const fallback = time + (kind==='nudge' ? RECOVERY_NUDGE : 0)

        const riderTime = this.getRiderVideoTime()
        const offset = attempt>1 ? RECOVERY_RETRY_OFFSET : 0
        const target = Math.min(Math.max(riderTime, time+RECOVERY_MIN_SEEK)+offset, this.getTotalTime()-RECOVERY_MIN_SEEK)

        if (!Number.isFinite(target) || target<=time || !this.isAvailable(target))
            return fallback
        return target
    }

    protected isAvailable(time:number):boolean {
        if (this.videoSource==='local')
            return true
        return this.buffers?.some( b=> time>=b.start && time<b.end) ?? false
    }

    protected startRecovery(kind:StallRecovery['kind'], attempt:number) {
        const rateBefore = this.lastRateSent ?? this.rlvStatus.rate
        const tsStalled = this.recovery?.tsStalled ?? this.rlvStatus.tsStalled ?? this.rlvStatus.tsResume
        const time = this.getRecoveryTarget(kind, attempt)

        this.recovery = {kind, attempts:attempt, tsAttempt:Date.now(), tsStalled, time}
        this.stallRecoveries++
        this.logEvent({message:'video stall recovery', attempt, kind, bufferedTime:n(this.bufferedTime,1), rateBefore:n(rateBefore,2), newTime:n(time,1), windowHidden:isWindowHidden()})

        this.send('rate-update', Math.min(rateBefore||1, 1))
        // not a forward: it does not count against the forward limit, so a forward remains as fallback
        this.seek(time)
    }

    protected giveUpRecovery() {
        this.recovery.failed = true
        this.stallRecoveryFailures++
        delete this.rlvStatus.timeRequested
        this.logEvent({message:'video stall recovery failed', attempts:this.recovery.attempts, videoSource:this.videoSource, bufferedTime:n(this.bufferedTime,1), windowHidden:isWindowHidden()})

        this.failuresWithoutProgress++
        this.seekConfirmed = false
        if (this.playerState?.readyState<=HAVE_METADATA)
            this.requestReload('no-data')
        else if (this.failuresWithoutProgress>=MAX_FAILURES_BEFORE_RELOAD)
            this.requestReload('recovery-failed')
    }

    protected checkRecovered(time:number) {
        if (this.videoTimeAtResume!==undefined && time>this.videoTimeAtResume+RECOVERY_PROGRESS)
            delete this.videoTimeAtResume

        if (!this.recovery || time<=this.recovery.time+RECOVERY_PROGRESS)
            return

        this.logEvent({message:'video stall recovered', durationMs:Date.now()-this.recovery.tsStalled})
        delete this.recovery
        this.failuresWithoutProgress = 0
    }

    protected checkReloaded(time:number) {
        // the position jump of a later seek is no playback
        if (!this.reload || time<=Math.max(this.reload.time, this.seekTarget??0)+RECOVERY_PROGRESS)
            return

        this.logEvent({message:'video reload done', durationMs:Date.now()-this.reload.ts})
        delete this.reload
    }

    /**
     * Asks the player to load the video again and to continue at the position of the rider.
     * A player which does not support this ignores the request
     */
    protected requestReload(reason:'no-data'|'seek-timeout'|'recovery-failed') {
        if (this.isPaused || this.isStopped || this.videoSource==='converted')
            return
        if (Date.now()-(this.tsReload??0)<MIN_RELOAD_INTERVAL)
            return

        this.reloadVideo(reason)
    }

    /** @param minTime the video does not continue before this time, even if the rider is not there yet */
    protected reloadVideo(reason:'no-data'|'seek-timeout'|'recovery-failed'|'player-error', minTime=0) {
        const riderTime = this.getRiderVideoTime()
        const target = Math.max(Number.isFinite(riderTime) ? riderTime : this.rlvStatus.time, minTime)
        const time = Math.max(0, Math.min(target, this.getTotalTime()-RECOVERY_MIN_SEEK))

        this.tsReload = Date.now()
        this.reload = {time, ts:Date.now()}
        this.reloads++
        this.failuresWithoutProgress = 0
        delete this.recovery
        delete this.rlvStatus.rateRequested
        this.logEvent({message:'video reload', reason, readyState:this.playerState?.readyState, newTime:n(time,1), windowHidden:isWindowHidden()})

        this.rlvStatus.timeRequested = time
        this.seekTarget = time
        this.tsSeek = Date.now()
        this.seekRetried = false
        this.freezeMonitor?.onReload(time)
        this.deliveryMeter?.interrupt()
        this.remoteRateLimit?.onSeek()
        this.send('reload', time)
    }

    /** the video time which belongs to the current position of the rider */
    protected getRiderVideoTime():number {
        const {routeDistance,speed,ts} = this.activityStatus
        const position = routeDistance + (Date.now()-ts)/1000*(speed??0)/3.6
        return this.getVideoTimeByPosition(this.loopMode ? position % this.route.description.distance : position)
    }

    protected checkIfStalledEnded(time:number) {
        if (!this.rlvStatus.isStalled)
            return 

        // the position jump caused by a seek is no progress
        if (this.seekTarget!==undefined && time<=this.seekTarget+RECOVERY_PROGRESS)
            return
        delete this.seekTarget

        if (!this.rlvPrev)
            return

        if (time>this.rlvPrev.time) {
            this.failuresWithoutProgress = 0
            this.rlvStatus.isStalled = false
            const duration = Date.now()-(this.rlvStatus.tsStalled??0)
            delete this.rlvStatus.tsStalled
            this.logEvent( {message:'video playback unstalled', time:this.rlvStatus.time, duration})
        }

    }


}