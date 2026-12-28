import { VideoDeliveryMeter } from './VideoDeliveryMeter'

const MAX_RATE = 4
const MIN_LIMIT = 0.7               // slightly slow video is better than one that stops, but it should not be slow motion
const MARGIN = 0.9                  // share of the delivered speed that is used, so that a buffer can build up
const MIN_BUFFER = 5                // s - buffer that is never used to play faster
const BUFFER_GAIN = 60              // s - buffer (above the minimum) that allows to play 1x faster
const GOOD_BUFFER = 30              // s - the connection delivers more than what is played
const RAISE_STEP = 0.05
const RAISE_INTERVAL = 1000         // ms
const PROBE_INTERVAL = 10000        // ms
const MIN_PROBE_WAIT = 30000        // ms
const MAX_PROBE_WAIT = 240000       // ms
const MIN_STOP_INTERVAL = 2000      // ms - waiting events closer than this belong to the same stop
const RECENT_WAITING = 10000        // ms
const SEEK_SETTLE_TIME = 10000      // ms - a stop so soon after a seek is caused by the seek

/**
 * Limits the playback rate of a remote video to what its connection delivers.
 * 
 * There is no limit until the player had to wait for data. From then on, the limit is based on the delivered speed.
 * How much faster the video may play depends on its buffer: the rate settles where the buffer stays constant,
 * instead of playing the buffer empty again and again
 */
export class RemoteRateLimit {
    private base: number | undefined
    private probeWait = MIN_PROBE_WAIT
    private probed = false
    private tsWaiting: number | undefined
    private tsStop: number | undefined
    private tsSeek: number | undefined
    private tsRaise: number | undefined

    constructor(private readonly meter: VideoDeliveryMeter) {}

    isActive(): boolean {
        return this.base !== undefined
    }

    getLimit(bufferedTime?: number): number {
        if (this.base === undefined)
            return MAX_RATE

        const buffer = Number.isFinite(bufferedTime) ? bufferedTime : 0
        return Math.min(this.base + Math.max(0, buffer - MIN_BUFFER) / BUFFER_GAIN, MAX_RATE)
    }

    /** the player has to wait for data */
    onWaiting(): void {
        const now = Date.now()
        const previous = this.tsWaiting
        if (previous !== undefined && now - previous < MIN_STOP_INTERVAL)
            return
        this.tsWaiting = this.tsStop = now

        const delivered = this.meter.getRecentRate()
        this.base = delivered === undefined
            ? Math.min(this.base ?? 1, 1)
            : Math.min(Math.max(delivered * MARGIN, MIN_LIMIT), MAX_RATE)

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
     * raises the limit, to be called while the video plays
     * @param knowsReadyState false, if the player might report an empty buffer although it has some data
     */
    onPlaying(bufferedTime: number | undefined, knowsReadyState: boolean): void {
        if (this.base === undefined)
            return

        const now = Date.now()
        const sinceRaise = now - (this.tsRaise ?? 0)
        const buffer = Number.isFinite(bufferedTime) ? bufferedTime : 0

        if (buffer >= GOOD_BUFFER) {
            if (sinceRaise >= RAISE_INTERVAL)
                this.raise(now)
        }
        else if (!knowsReadyState && buffer < MIN_BUFFER && now - (this.tsStop ?? 0) > this.probeWait && sinceRaise >= PROBE_INTERVAL) {
            this.raise(now)
            this.probed = true
        }
    }

    private raise(now: number): void {
        this.tsRaise = now
        this.base += RAISE_STEP
        if (this.base < MAX_RATE)
            return

        this.base = undefined
        this.probeWait = MIN_PROBE_WAIT
        this.probed = false
    }
}
