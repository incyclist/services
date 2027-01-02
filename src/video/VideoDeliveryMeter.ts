const MIN_CYCLE = 2000          // ms - waiting events closer than this belong to the same stop
const MAX_CYCLE = 60000         // ms - after a longer time the player may have stopped downloading as its buffer was full
const LOG_INTERVAL = 30000      // ms
const RECENT_TIME = 30          // s - time that the speed between stops is averaged over
const MAX_AGE = 120000          // ms

const WINDOW = 10000            // ms - time over which the current speed is measured
const MIN_WINDOW = 8000         // ms
const MAX_POINT_AGE = 60000     // ms
const MIN_GROWTH = 0.01         // s
const MAX_GROWTH = 60           // s - more at once was not downloaded: the buffer has reached a part that was loaded before
const NETWORK_IDLE = 1          // see HTMLMediaElement.networkState

type Cycle = { ts: number, played: number, elapsed: number }
type Point = { ts: number, videoTime: number }

export type DeliveryMeasurement = {
    /** video seconds per second */
    rate: number
    /** ms since the player last reported that more was downloaded */
    age: number
    /** seconds of video by which the buffer grew in the last report, i.e. how precise the player reports it */
    resolution: number
}

/**
 * Measures the speed (in video seconds per second) that the connection of a remote video delivers.
 *
 * 1. All the time: while the player downloads, the end of its buffer moves on with the delivered speed.
 * 2. Between two stops: whenever the player has to wait for data, its buffer is empty. The video that was played
 *    between two of these moments is therefore what has been downloaded in between. This only needs the playback
 *    position, as not all players report their buffer precisely
 */
export class VideoDeliveryMeter {
    private start: Point | undefined
    private videoSeconds = 0
    private wallSeconds = 0
    private windowVideo = 0
    private windowWall = 0
    private tsLog: number | undefined
    private cycles: Cycle[] = []
    private points: Point[] = []
    private resolution = 0

    /**
     * @param log called with the events to be logged
     * @param getBitrate average bitrate of the video in Mbit/s, undefined if it is not known
     */
    constructor(
        private readonly log: (event: Record<string, unknown>) => void,
        private readonly getBitrate?: () => number | undefined
    ) {}

    /**
     * to be called with every position reported by the player
     * @param networkState as defined for the HTML video element, undefined if the player does not know it
     */
    onProgress(videoTime: number, bufferedTime: number | undefined, networkState?: number): void {
        // without a network state, 0 can also mean that the buffer is too small to be reported
        if (!Number.isFinite(bufferedTime) || (bufferedTime === 0 && networkState === undefined))
            return

        // the buffer is full: it does not grow anymore, whatever the connection is able to deliver
        if (networkState === NETWORK_IDLE) {
            this.points = []
            return
        }

        const now = Date.now()
        const end = videoTime + bufferedTime
        const last = this.points.at(-1)
        const growth = last ? end - last.videoTime : 0

        if (last && Math.abs(growth) <= MIN_GROWTH)
            return
        if (growth < 0 || growth > MAX_GROWTH)
            this.points = []
        else if (last)
            this.resolution = growth

        this.points.push({ ts: now, videoTime: end })
        while (this.points.length > 2 && now - this.points[1].ts >= WINDOW)
            this.points.shift()
    }

    /** to be called when the player has to wait for data */
    onWaiting(videoTime: number, requestedRate?: number): void {
        const now = Date.now()
        const start = this.start
        if (start && now - start.ts < MIN_CYCLE)
            return

        this.start = { ts: now, videoTime }
        if (!start || now - start.ts > MAX_CYCLE || videoTime < start.videoTime)
            return

        const played = videoTime - start.videoTime
        const elapsed = (now - start.ts) / 1000
        this.videoSeconds += played
        this.wallSeconds += elapsed
        this.windowVideo += played
        this.windowWall += elapsed
        this.cycles = [...this.cycles.filter(c => now - c.ts <= MAX_AGE), { ts: now, played, elapsed }]

        if (now - (this.tsLog ?? 0) < LOG_INTERVAL)
            return

        const delivered = this.windowVideo / this.windowWall
        const bitrate = this.getBitrate?.()
        const connectionSpeed = bitrate === undefined ? undefined : round(delivered * bitrate)
        this.log({ message: 'video delivery rate', phase: 'waiting', deliveryRate: round(delivered), connectionSpeed, measuredSeconds: Math.round(this.windowWall), requestedRate })
        this.tsLog = now
        this.windowVideo = this.windowWall = 0
    }

    /** to be called when the position or the playback is changed on purpose (seek, pause, reload) */
    interrupt(): void {
        this.start = undefined
        this.points = []
    }

    /** the speed that is delivered at the moment, undefined if it is not known */
    getCurrent(): DeliveryMeasurement | undefined {
        if (this.points.length < 2)
            return undefined

        const now = Date.now()
        const first = this.points[0]
        const last = this.points.at(-1)
        const span = last.ts - first.ts
        const age = now - last.ts
        if (age > MAX_POINT_AGE || (span < MIN_WINDOW && now - first.ts < WINDOW))
            return undefined

        // since the last report, less than one further step has been downloaded
        const delivered = last.videoTime - first.videoTime
        const rate = 1000 * Math.min(delivered / span, (delivered + this.resolution) / (now - first.ts))
        return { rate, age, resolution: this.resolution }
    }

    /** speed delivered between the most recent stops, undefined if there were none in the last two minutes */
    getRecentRate(): number | undefined {
        const now = Date.now()
        let played = 0
        let elapsed = 0
        for (let i = this.cycles.length - 1; i >= 0 && elapsed < RECENT_TIME; i--) {
            const cycle = this.cycles[i]
            if (now - cycle.ts > MAX_AGE)
                break
            played += cycle.played
            elapsed += cycle.elapsed
        }
        return elapsed > 0 ? played / elapsed : undefined
    }

    /** average of all measurements between stops, undefined if the player never had to wait twice */
    getResult(): { deliveryRate?: number, deliverySeconds?: number } {
        if (!this.wallSeconds)
            return {}
        return { deliveryRate: round(this.videoSeconds / this.wallSeconds), deliverySeconds: Math.round(this.wallSeconds) }
    }
}

const round = (value: number) => Math.round(value * 100) / 100
