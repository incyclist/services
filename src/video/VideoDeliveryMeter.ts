const MIN_CYCLE = 2000          // ms - waiting events closer than this belong to the same stop
const MAX_CYCLE = 60000         // ms - after a longer time the player may have stopped downloading as its buffer was full
const LOG_INTERVAL = 30000      // ms

const RECENT_TIME = 30          // s - time that the recent speed is averaged over
const MAX_AGE = 120000          // ms

type Cycle = { ts: number, played: number, elapsed: number }
type Point = { ts: number, videoTime: number }

/**
 * Measures the speed (in video seconds per second) that the connection of a remote video delivers.
 *
 * Whenever the player has to wait for data, its buffer is empty. The video that was played between two
 * of these moments is therefore what has been downloaded in between. This only needs the playback position,
 * as not all players report their buffer precisely
 */
export class VideoDeliveryMeter {
    private start: Point | undefined
    private videoSeconds = 0
    private wallSeconds = 0
    private windowVideo = 0
    private windowWall = 0
    private tsLog: number | undefined
    private cycles: Cycle[] = []

    constructor(private readonly log: (event: Record<string, unknown>) => void) {}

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

        this.log({ message: 'video delivery rate', deliveryRate: round(this.windowVideo / this.windowWall), measuredSeconds: Math.round(this.windowWall), requestedRate })
        this.tsLog = now
        this.windowVideo = this.windowWall = 0
    }

    /** to be called when the position or the playback is changed on purpose (seek, pause, reload) */
    interrupt(): void {
        this.start = undefined
    }

    /** speed delivered most recently, undefined if it was not measured in the last two minutes */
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

    /** average of all measurements, undefined if the player never had to wait twice */
    getResult(): { deliveryRate?: number, deliverySeconds?: number } {
        if (!this.wallSeconds)
            return {}
        return { deliveryRate: round(this.videoSeconds / this.wallSeconds), deliverySeconds: Math.round(this.wallSeconds) }
    }
}

const round = (value: number) => Math.round(value * 100) / 100
