import { VideoDeliveryMeter } from './VideoDeliveryMeter'

const MAX_RATE = 4
const MIN_LIMIT = 0.5               // lowest value of the limit - not a minimum rate: a rider who needs less gets less
const MARGIN = 0.9                  // share of the delivered speed that is used, so that a buffer can build up
const MIN_BUFFER = 5                // s - buffer that is never used to play faster
const BUFFER_GAIN = 60              // s - buffer (above the minimum) that allows to play 1x faster
const FULL_BUFFER = 20              // s - for players which do not tell whether they are still downloading
const NETWORK_IDLE = 1              // see HTMLMediaElement.networkState
const RAISE_STEP = 0.1
const RAISE_INTERVAL = 1000         // ms
const PROBE_STEP = 0.05
const PROBE_INTERVAL = 5000         // ms
const MIN_PROBE_WAIT = 30000        // ms
const MAX_PROBE_WAIT = 240000       // ms
const UP_TO_DATE = 5000             // ms - age of a measurement
const COARSE = 10                   // s - a buffer reported in larger steps shows too late that the connection got slower
const MIN_STOP_INTERVAL = 2000      // ms - waiting events closer than this belong to the same stop
const MIN_GROWTH = 0.1              // s
const RECENT_WAITING = 10000        // ms
const SEEK_SETTLE_TIME = 10000      // ms - a stop so soon after a seek is caused by the seek

/**
 * Limits the playback rate of a remote video to what its connection delivers.
 *
 * There is no limit until the player had to wait for data. From then on, the limit follows the delivered speed.
 * How much faster the video may play depends on its buffer: the rate settles where the buffer stays constant,
 * instead of playing the buffer empty again and again.
 *
 * Chromium still reports parts that were played before as buffered, after it has dropped their data (e.g. in the
 * second lap). A player that has to wait in spite of its buffer is therefore not trusted, until its buffer grows
 */
export class RemoteRateLimit {
    private base: number | undefined
    private probeWait = MIN_PROBE_WAIT
    private probed = false
    private tsWaiting: number | undefined
    private tsStop: number | undefined
    private tsSeek: number | undefined
    private tsRaise: number | undefined
    private untrustedEnd: number | undefined    // s - video time where the buffer ends, that turned out to be wrong

    constructor(private readonly meter: VideoDeliveryMeter) {}

    isActive(): boolean {
        return this.base !== undefined
    }

    getLimit(bufferedTime?: number): number {
        if (this.base === undefined)
            return MAX_RATE

        const buffer = this.getUsableBuffer(bufferedTime)
        return Math.min(this.base + Math.max(0, buffer - MIN_BUFFER) / BUFFER_GAIN, MAX_RATE)
    }

    /**
     * the player has to wait for data
     * @param videoTime position of the player
     * @param bufferedTime buffer (in s) that the player claims to have at this position
     */
    onWaiting(videoTime?: number, bufferedTime?: number): void {
        if (bufferedTime > MIN_BUFFER)
            this.untrustedEnd = videoTime + bufferedTime

        const now = Date.now()
        const previous = this.tsWaiting
        if (previous !== undefined && now - previous < MIN_STOP_INTERVAL)
            return
        this.tsWaiting = this.tsStop = now

        const current = this.meter.getCurrent()
        const isPrecise = current !== undefined && current.age <= UP_TO_DATE && current.resolution < COARSE
        const delivered = isPrecise ? current.rate : this.meter.getRecentRate()
        this.base = delivered === undefined ? Math.min(this.base ?? 1, 1) : this.getTarget(delivered)

        // the limit was raised without knowing the buffer, and that was too much: wait longer before the next try
        if (this.probed && now - (this.tsSeek ?? 0) > SEEK_SETTLE_TIME)
            this.probeWait = Math.min(this.probeWait * 2, MAX_PROBE_WAIT)
        this.probed = false
    }

    /** the video does not progress. This only tells something new, if the player did not report that it waits */
    onStalled(): void {
        const now = Date.now()
        this.tsStop = now
        if (now - (this.tsWaiting ?? 0) > RECENT_WAITING)
            this.base = Math.min(this.base ?? 1, 1)
    }

    onSeek(): void {
        this.tsSeek = Date.now()
    }

    /**
     * adapts the limit to the connection, to be called with every position reported by the player
     * @param networkState as defined for the HTML video element, undefined if the player does not know it
     */
    onProgress(bufferedTime: number | undefined, networkState?: number, videoTime?: number): void {
        if (this.base === undefined)
            return

        this.checkTrusted(videoTime + bufferedTime, networkState)
        const isBufferKnown = networkState !== undefined && this.untrustedEnd === undefined
        const buffer = this.getUsableBuffer(bufferedTime)
        const isFull = networkState === undefined ? buffer >= FULL_BUFFER : networkState === NETWORK_IDLE
        const current = this.meter.getCurrent()

        if (current) {
            const target = this.getTarget(current.rate)
            const mayLower = !isFull && current.resolution < COARSE
            if (target > this.base || mayLower)
                this.base = target
        }

        if (isFull)
            this.raise(RAISE_STEP, RAISE_INTERVAL)
        else if (!isBufferKnown && buffer < MIN_BUFFER && (current === undefined || current.age > UP_TO_DATE))
            this.probe()

        if (this.base >= MAX_RATE) {
            this.base = undefined
            this.probeWait = MIN_PROBE_WAIT
            this.probed = false
        }
    }

    private getUsableBuffer(bufferedTime: number | undefined): number {
        return Number.isFinite(bufferedTime) && this.untrustedEnd === undefined ? bufferedTime : 0
    }

    /** the end of a wrong buffer does not move. It can be earlier after a new lap or a seek, but is still not proven */
    private checkTrusted(end: number, networkState?: number): void {
        // only the HTML video element (which knows its network state) reports a wrong buffer
        if (networkState === undefined)
            this.untrustedEnd = undefined
        if (this.untrustedEnd === undefined || !Number.isFinite(end))
            return
        if (end > this.untrustedEnd + MIN_GROWTH)
            this.untrustedEnd = undefined
        else
            this.untrustedEnd = end
    }

    private getTarget(delivered: number): number {
        return Math.min(Math.max(delivered * MARGIN, MIN_LIMIT), MAX_RATE)
    }

    /** the player might report an empty buffer although it has data: carefully try whether more is possible */
    private probe(): void {
        if (Date.now() - (this.tsStop ?? 0) > this.probeWait && this.raise(PROBE_STEP, PROBE_INTERVAL))
            this.probed = true
    }

    private raise(step: number, interval: number): boolean {
        const now = Date.now()
        if (now - (this.tsRaise ?? 0) < interval)
            return false

        this.tsRaise = now
        this.base += step
        return true
    }
}
