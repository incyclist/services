const MAX_DURATION = 15000      // ms - a connection that does not fill the buffer by then is measured until here
const MIN_DURATION = 1000       // ms - a shorter time is not enough to tell the speed
const SETTLE_TIME = 2000        // ms - the buffer is full, if it grows much slower for this long
const MAX_GAP = 3000            // ms - without reports, it is not known when the data was loaded
const FILLED = 4                // s - growth of the buffer which proves that the player loaded faster than it played
const STARVING_BUFFER = 1       // s
const MIN_GROWTH = 0.01         // s
const SEEK_TOLERANCE = 2        // s
const MAX_RATE = 4
const NETWORK_IDLE = 1          // see HTMLMediaElement.networkState

type Point = { ts: number, end: number }
type Report = { ts: number, videoTime: number, bufferedTime: number }

export type BufferFillResult = {
    /** video seconds per second, undefined if there was not enough to measure */
    rate?: number
    /** The player did not need more: the connection is at least this fast */
    isMinimum?: boolean
    /** time that was measured */
    seconds?: number
    /** seconds of video that are buffered at the end */
    bufferedAhead: number
}

/**
 * Measures the speed (in video seconds per second) of the connection of a remote video, while the player fills its
 * buffer at the start: this is the only time it downloads as fast as the connection allows. Once the buffer is full,
 * it only downloads as much as it plays.
 *
 * Some players (Chromium) only load a few seconds ahead. With them, a connection that is faster than the video needs
 * can't be measured, the result is then marked as a minimum
 */
export class BufferFillMeter {
    private points: Point[] = []
    private first: Report | undefined
    private last: Report | undefined
    private finished = false

    /** @param onResult called once, as soon as the buffer is full or enough has been measured */
    constructor(private readonly onResult: (result: BufferFillResult) => void) {}

    /**
     * to be called with every position reported by the player, also if it is paused
     * @param networkState as defined for the HTML video element, undefined if the player does not know it
     */
    onProgress(videoTime: number, bufferedTime: number | undefined, networkState?: number): void {
        // without a network state, 0 can also mean that the player does not know its buffer
        if (this.finished || !Number.isFinite(bufferedTime) || (bufferedTime === 0 && networkState === undefined))
            return

        const report = { ts: Date.now(), videoTime, bufferedTime }
        if (!this.last || this.isInterrupted(report))
            this.restart(report)
        this.last = report

        const end = videoTime + bufferedTime
        if (end - this.points.at(-1).end > MIN_GROWTH)
            this.points.push({ ts: report.ts, end })

        if (networkState === NETWORK_IDLE)
            this.finish(this.points)
        else
            this.checkFull(report.ts)
    }

    private restart(report: Report): void {
        this.first = report
        this.points = [{ ts: report.ts, end: report.videoTime + report.bufferedTime }]
    }

    /** the position was changed, the video was loaded again, or there was no report for some time */
    private isInterrupted({ ts, videoTime, bufferedTime }: Report): boolean {
        const elapsed = ts - this.last.ts
        const advanced = videoTime - this.last.videoTime
        return elapsed > MAX_GAP || advanced < -MIN_GROWTH || advanced > MAX_RATE * elapsed / 1000 + SEEK_TOLERANCE
            || advanced + bufferedTime - this.last.bufferedTime < -SEEK_TOLERANCE
    }

    private checkFull(now: number): void {
        // some players report their buffer in large steps: one step that is still missing does not mean it is full
        const steps = this.points.slice(1).map((p, i) => p.ts - this.points[i].ts)
        const settleTime = Math.max(SETTLE_TIME, 2 * Math.max(0, ...steps))

        const filled = this.points.filter(p => now - p.ts >= settleTime)
        const before = this.getRate(filled)
        if (before !== undefined) {
            const recent = (this.points.at(-1).end - filled.at(-1).end) * 1000 / (now - filled.at(-1).ts)
            if (recent < before / 2) {
                this.finish(filled)
                return
            }
        }

        if (now - this.first.ts >= MAX_DURATION)
            this.finish(this.points)
    }

    /** The first report can be older than it looks, therefore the speed is measured from the first growth on */
    private getMeasured(points: Point[]): Point[] {
        return points.length > 2 ? points.slice(1) : points
    }

    private getRate(points: Point[]): number | undefined {
        const measured = this.getMeasured(points)
        const ms = measured.length > 1 ? measured.at(-1).ts - measured[0].ts : 0
        return ms >= MIN_DURATION ? (measured.at(-1).end - measured[0].end) * 1000 / ms : undefined
    }

    private finish(points: Point[]): void {
        this.finished = true
        const { bufferedTime: bufferedAhead } = this.last
        const rate = this.getRate(points)

        if (rate === undefined) {
            this.onResult({ bufferedAhead })
            return
        }
        const measured = this.getMeasured(points)
        const growth = bufferedAhead - this.first.bufferedTime
        const isMinimum = growth > -FILLED && growth < FILLED && bufferedAhead > STARVING_BUFFER
        this.onResult({ rate, isMinimum, seconds: (measured.at(-1).ts - measured[0].ts) / 1000, bufferedAhead })
    }
}
