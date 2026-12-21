/** buffer that is enough to start the ride */
export const START_BUFFER_TARGET_S = 10
/** the ride starts after this time (counted from 'loaded'), whatever the buffer is */
export const START_BUFFER_TIMEOUT_MS = 15000
/** the buffer did not grow for this time: waiting longer is pointless */
export const START_BUFFER_STALLED_MS = 8000
/** visible waiting time after which the rider may skip the wait */
export const START_BUFFER_SKIP_AFTER_MS = 5000

const TICK_MS = 1000
const MIN_GROWTH_S = 0.5

export type StartBufferReason = 'cushion'|'local'|'complete'|'timeout'|'stalled'|'skipped'|'no-report'

export type StartBufferResult = {
    reason: StartBufferReason
    /** time during which the video was the only thing the rider was waiting for */
    msWaited: number
}

export type StartBufferInfo = {
    /** unknown if the player did not report anything yet */
    bufferedSeconds?: number
    targetSeconds: number
    /** 0..1, progress towards the start of the ride - never goes backwards */
    progress: number
    /** it is measured that the video is loaded slower than it is played */
    slow: boolean
    canSkip: boolean
}

/**
 * Holds back the start of a video ride until the player has buffered enough video to play smoothly.
 * The wait is always bounded: it ends on a timeout, on a stalled buffer or on request of the rider.
 */
export class StartBufferGate {

    protected tsLoaded?: number
    protected tsGrowth?: number
    protected buffered?: number
    protected maxBuffered = 0
    protected complete = false
    protected progress = 0
    protected result?: StartBufferResult
    protected timer?: ReturnType<typeof setInterval>

    /**
     * @param onChange - called whenever the waiting info changed or the gate opened on its own
     * @param getTsDevicesReady - time at which the control devices were ready
     * @param getLoadRate - measured seconds of video loaded per second, undefined if not measured
     */
    constructor( protected onChange:()=>void, protected getTsDevicesReady:()=>number|undefined,
                 protected getLoadRate:()=>number|undefined = ()=>undefined) {}

    onBufferUpdate(bufferedAhead?:number, complete?:boolean):void {
        if (typeof bufferedAhead!=='number' || Number.isNaN(bufferedAhead))
            return

        this.buffered = bufferedAhead
        if (complete)
            this.complete = true

        if (bufferedAhead>=this.maxBuffered+MIN_GROWTH_S) {
            this.maxBuffered = bufferedAhead
            this.tsGrowth = Date.now()
        }

        if (this.check())
            this.onChange()
    }

    /** the video is loaded: from now on the wait is running */
    onLoaded(isLocal:boolean):void {
        if (this.result || this.tsLoaded!==undefined)
            return

        this.tsLoaded = Date.now()
        this.tsGrowth = this.tsLoaded
        // what was buffered before (e.g. before the player moved to the start position) is no reference for growth
        this.maxBuffered = this.buffered??0

        if (isLocal) {
            this.open('local')
            return
        }

        if (!this.check())
            this.timer = setInterval( ()=>{ this.check(); this.onChange() }, TICK_MS)
    }

    /** the rider does not want to wait any longer */
    skip():boolean {
        if (!this.isWaiting())
            return false
        this.open('skipped')
        return true
    }

    isOpen():boolean {
        return this.result!==undefined
    }

    isWaiting():boolean {
        return this.tsLoaded!==undefined && !this.result
    }

    getResult():StartBufferResult|undefined {
        return this.result
    }

    getInfo():StartBufferInfo|undefined {
        if (!this.isWaiting())
            return undefined

        const now = Date.now()
        const byBuffer = (this.buffered??0)/START_BUFFER_TARGET_S
        const byTime = (now-this.tsLoaded)/START_BUFFER_TIMEOUT_MS
        this.progress = Math.max(this.progress, Math.min(1, Math.max(byBuffer,byTime)))

        const loadRate = this.getLoadRate()
        const slow = loadRate!==undefined && loadRate<1

        return {
            bufferedSeconds: this.buffered,
            targetSeconds: START_BUFFER_TARGET_S,
            progress: this.progress,
            slow,
            // with a connection that is too slow, waiting does not help
            canSkip: this.getVisibleWait()>=START_BUFFER_SKIP_AFTER_MS || (slow && this.getTsDevicesReady()!==undefined)
        }
    }

    stop():void {
        if (this.timer)
            clearInterval(this.timer)
        delete this.timer
    }

    protected check():boolean {
        if (!this.isWaiting())
            return false

        const reason = this.getOpenReason()
        if (!reason)
            return false

        this.open(reason)
        return true
    }

    protected getOpenReason():StartBufferReason|undefined {
        const now = Date.now()

        if (this.complete)
            return 'complete'
        // a player that does not report its buffer would always run into the timeout
        if (this.buffered===undefined)
            return 'no-report'
        if (this.buffered>=START_BUFFER_TARGET_S)
            return 'cushion'
        if (now-this.tsLoaded>=START_BUFFER_TIMEOUT_MS)
            return 'timeout'
        if (now-this.tsGrowth>=START_BUFFER_STALLED_MS)
            return 'stalled'
    }

    protected getVisibleWait():number {
        const tsDevicesReady = this.getTsDevicesReady()
        if (tsDevicesReady===undefined || this.tsLoaded===undefined)
            return 0
        return Math.max(0, Date.now()-Math.max(tsDevicesReady, this.tsLoaded))
    }

    protected open(reason:StartBufferReason):void {
        this.result = { reason, msWaited: this.getVisibleWait() }
        this.stop()
    }
}
