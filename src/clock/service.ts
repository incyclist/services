import { IncyclistService } from "../base/service";
import { Singleton } from "../base/types";
import { ClockSource, IClockService } from "./types";

const TICK_MS = 1000
const MAX_TICK_DELTA_MS = 5000
const WALL_CLOCK_TOLERANCE_MS = 2000

/**
 * Provides the time elapsed since app launch, independent of changes to the system clock
 * (manual changes, NTP/RTC sync after a long offline period, ...).
 *
 * Consumers must use differences of `getElapsedMs()` to measure durations (instead of `Date.now()`),
 * wall-clock time should only be used for timestamps that are shown to the user or stored.
 *
 * The service uses a monotonic clock (`performance.now()`) when the platform provides one.
 * Otherwise it falls back to a 1s timer: whenever the timer fires and the wall clock delta is
 * greater than 0 and not larger than a threshold, the delta is added, otherwise 1s is added.
 *
 * @class
 * @public
 * @noInheritDoc
 */
@Singleton
export class ClockService extends IncyclistService implements IClockService {

    protected source: ClockSource
    protected tsOrigin: number
    protected elapsed = 0
    protected tsPrevWall: number
    protected tsPrevCheck: number
    protected timer: ReturnType<typeof setInterval>|undefined

    constructor() {
        super('Clock')

        const monotonic = this.readMonotonic()
        this.source = monotonic===undefined ? 'timer' : 'monotonic'
        this.tsOrigin = monotonic ?? 0
        this.tsPrevWall = Date.now()
        this.tsPrevCheck = 0    // elapsed time starts at 0, independent of the origin of the monotonic clock

        if (this.source==='timer')
            this.startTimer()

        this.logEvent({ message: 'clock service init', timeSource:this.source } )

    }

    /**
     * Returns the number of milliseconds since the app was launched.
     * The value never jumps with the system clock.
     */
    getElapsedMs(): number {
        if (this.source==='monotonic') {
            const elapsed = (this.readMonotonic() ?? this.tsOrigin) - this.tsOrigin
            this.checkWallClock(elapsed)
            return elapsed
        }

        this.advance(false)
        return this.elapsed
    }

    getSource(): ClockSource {
        return this.source
    }

    protected readMonotonic(): number|undefined {
        const perf = globalThis.performance
        if (typeof perf?.now !== 'function')
            return undefined
        const ts = perf.now()
        return Number.isFinite(ts) ? ts : undefined
    }

    protected startTimer() {
        this.timer = setInterval(() => { this.advance(true) }, TICK_MS)
        this.timer.unref?.()
    }

    protected advance(isTick: boolean) {
        const now = Date.now()
        const delta = now - this.tsPrevWall
        this.tsPrevWall = now

        if (delta > 0 && delta <= MAX_TICK_DELTA_MS) {
            this.elapsed += delta
            return
        }

        // the system clock was changed (or the timer was stalled): do not trust the delta
        if (isTick)
            this.elapsed += TICK_MS
        this.logEvent({ message: 'system clock jump detected', source: this.source, deltaMs: delta })
    }

    /**
     * Compares wall clock and monotonic clock to log changes of the system clock (for diagnostics only)
     */
    protected checkWallClock(elapsed: number) {
        const now = Date.now()
        const wallDelta = now - this.tsPrevWall
        const monotonicDelta = elapsed - this.tsPrevCheck
        this.tsPrevWall = now
        this.tsPrevCheck = elapsed

        const drift = wallDelta - monotonicDelta
        if (Math.abs(drift) > WALL_CLOCK_TOLERANCE_MS)
            this.logEvent({ message: 'system clock jump detected', source: this.source, deltaMs: drift })
    }
}

export const useClock = () => new ClockService()
