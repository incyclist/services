const REDUCE = 0.9
const RAISE = 1.05
const RAISE_INTERVAL = 2 * 60 * 1000    // ms without a stall, until the limit is raised
const REPEATED = 5 * 60 * 1000          // ms - a single stall within this time can have any cause

/**
 * Limits the playback rate of a local video to what the computer is able to play.
 *
 * There is no limit until the video got stuck twice within a few minutes. From then on, every further time lowers the
 * limit below the rate the video got stuck with, and it is raised slowly as long as the video keeps playing.
 * It is never below normal speed, a rider who needs less gets less
 */
export class LocalRateLimit {
    private limit: number | undefined
    private tsStalled: number | undefined
    private tsChanged: number | undefined

    /** @param log called with the events to be logged */
    constructor(private readonly log: (event: Record<string, unknown>) => void) {}

    /** the highest rate that may be requested, undefined if there is no limit */
    get(): number | undefined {
        return this.limit
    }

    /**
     * The video got stuck
     * @param rate the rate it was playing with
     */
    onStalled(rate: number): void {
        // at normal speed or below, a lower rate is no option
        if (!Number.isFinite(rate) || rate <= 1)
            return

        const now = Date.now()
        const isRepeated = this.tsStalled !== undefined && now - this.tsStalled < REPEATED
        this.tsStalled = now
        if (this.limit === undefined && !isRepeated)
            return

        this.limit = Math.max(1, Math.min(rate, this.limit ?? rate) * REDUCE)
        this.tsChanged = now
        this.log({ message: 'video rate limit lowered', limit: Math.round(this.limit * 100) / 100, rate: Math.round(rate * 100) / 100 })
    }

    /** to be called while the video is playing */
    onPlaying(): void {
        if (this.limit === undefined || Date.now() - this.tsChanged < RAISE_INTERVAL)
            return

        this.limit *= RAISE
        this.tsChanged = Date.now()
    }
}
