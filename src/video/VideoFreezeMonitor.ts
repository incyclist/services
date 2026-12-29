import { FreezeMonitorState } from './types'

const TICK = 1000
const MAX_TICK_DURATION = 2000      // longer gaps (device asleep) are not counted
const MIN_PROGRESS = 0.1            // video seconds
const FREEZE_AFTER = 3000
const RECOVERY_PROGRESS = 1         // video seconds which have to be played ...
const RECOVERY_WINDOW = 3000        // ... within this time, to end a freeze
const TRIGGER_WINDOW = 8000
const SEEK_TOLERANCE = 0.1          // video seconds a player can land before the requested time

type Trigger = 'rate-change' | 'resume' | 'seek'

/**
 * Measures how long the video of one playback session was frozen.
 *
 * A freeze is a period of at least 3s in which the video is expected to play, but does not progress.
 * It only observes: it does not try to recover the player.
 */
export class VideoFreezeMonitor {
    private timer: ReturnType<typeof setInterval> | undefined
    private tsTick = 0
    private tsProgress = 0
    private progressPoint: number | undefined
    private recovery: { ts: number, time: number } | undefined
    private seekTarget: number | undefined
    private freeze: { no: number, ms: number } | undefined
    private readonly actions: Partial<Record<Trigger, number>> = {}
    private finished = false

    private playingMs = 0
    private frozenMs = 0
    private freezeCount = 0
    private freezeMaxMs = 0
    private rateRequests = 0
    private forwards = 0
    private maxRequestedRate = 0
    private waitingCount = 0

    constructor(
        private readonly log: (event: Record<string, unknown>) => void,
        private readonly getState: () => FreezeMonitorState
    ) {}

    /** starts (or continues) measuring */
    start(): void {
        if (this.timer || this.finished)
            return

        this.tsTick = this.tsProgress = Date.now()
        this.timer = setInterval(() => this.tick(), TICK)
    }

    /** stops measuring while the playback is paused - an open freeze stays open */
    suspend(): void {
        if (!this.timer)
            return

        this.tick()
        clearInterval(this.timer)
        delete this.timer
        this.recovery = undefined
    }

    /** to be called with every playback position reported by the player */
    onProgress(time: number): void {
        if (!this.timer)
            return

        this.tick()

        // the position jump of a seek is no playback, also if the seek was never confirmed
        if (this.seekTarget !== undefined && time >= this.seekTarget - SEEK_TOLERANCE) {
            this.seekTarget = undefined
            this.progressPoint = time
            return
        }

        if (this.progressPoint === undefined || time < this.progressPoint) {
            this.progressPoint = time
            return
        }
        if (time - this.progressPoint < MIN_PROGRESS)
            return

        const previous = this.progressPoint
        this.progressPoint = time
        this.tsProgress = Date.now()
        this.checkRecovery(previous, time)
    }

    /** a completed seek moves the position, but is no playback progress */
    onSeek(): void {
        this.seekTarget = undefined
        this.progressPoint = undefined
        this.recovery = undefined
    }

    onResume(): void {
        this.actions.resume = Date.now()
    }

    onRateRequest(rate: number): void {
        if (rate <= 0)
            return

        this.rateRequests++
        this.maxRequestedRate = Math.max(this.maxRequestedRate, rate)
        this.actions['rate-change'] = Date.now()
    }

    onForward(target?: number): void {
        this.seekTarget = target
        this.forwards++
        this.actions.seek = Date.now()
    }

    /** the video is loaded again and continues at the given time */
    onReload(target: number): void {
        this.seekTarget = target
        this.actions.seek = Date.now()
    }

    onWaiting(): void {
        this.waitingCount++
    }

    /** ends the session and logs the summary - only the first call has an effect */
    finish(): void {
        if (this.finished)
            return

        this.suspend()
        this.finished = true

        const unrecovered = this.freeze ? 1 : 0
        if (this.freeze)
            this.endFreeze('session-end')

        if (this.playingMs === 0)
            return

        const state = this.getState()
        this.log({
            message: 'video session summary',
            playingMs: this.playingMs, frozenMs: this.frozenMs,
            freezeCount: this.freezeCount, freezeMaxMs: this.freezeMaxMs, freezesUnrecovered: unrecovered,
            rateRequests: this.rateRequests, forwards: this.forwards,
            maxRequestedRate: this.maxRequestedRate, waitingCount: this.waitingCount,
            videoSource: state.videoSource,
            measuredRateMax: state.measuredRateMax===undefined ? undefined : Math.round(state.measuredRateMax*100)/100,
            deliveryRate: state.deliveryRate,
            deliverySeconds: state.deliverySeconds,
            forwardsSuppressed: state.forwardsSuppressed,
            stallRecoveries: state.stallRecoveries,
            stallRecoveryFailures: state.stallRecoveryFailures,
            reloads: state.reloads
        })
    }

    private tick(): void {
        const now = Date.now()
        const elapsed = Math.max(now - this.tsTick, 0)
        const duration = Math.min(elapsed, MAX_TICK_DURATION)
        this.tsTick = now

        const state = this.getState()
        if (!state.expectedPlaying) {
            this.tsProgress = now
            return
        }

        this.playingMs += duration
        if (this.freeze)
            this.addFrozenTime(duration)
        else if (elapsed > MAX_TICK_DURATION)
            // the app itself did not run (blocked event loop, sleeping device): the player reports are
            // late for the same reason, so the missing progress is no evidence for a frozen video
            this.tsProgress = now
        else if (now - this.tsProgress >= FREEZE_AFTER)
            this.startFreeze(now, state)
    }

    private addFrozenTime(duration: number): void {
        if (!this.freeze)
            return

        this.freeze.ms += duration
        this.frozenMs += duration
        this.freezeMaxMs = Math.max(this.freezeMaxMs, this.freeze.ms)
    }

    private startFreeze(now: number, state: FreezeMonitorState): void {
        this.freeze = { no: ++this.freezeCount, ms: 0 }
        this.recovery = undefined
        this.addFrozenTime(Math.min(now - this.tsProgress, this.playingMs))

        const { videoTime, requestedRate, playerRate, bufferedAhead, readyState, networkState, windowHidden, videoSource } = state
        this.log({
            message: 'video freeze', freezeNo: this.freeze.no,
            videoTime, requestedRate, playerRate, bufferedAhead, readyState, networkState, windowHidden, videoSource,
            ...this.getTrigger(now)
        })
    }

    // a resume or seek explains a freeze better than the frequent rate changes
    private getTrigger(now: number): { trigger: string, msSinceTrigger?: number } {
        const order: Trigger[] = ['resume', 'seek', 'rate-change']
        const trigger = order.find(t => now - (this.actions[t] ?? 0) <= TRIGGER_WINDOW)

        if (!trigger)
            return { trigger: 'none' }
        return { trigger, msSinceTrigger: now - (this.actions[trigger] as number) }
    }

    private checkRecovery(previous: number, time: number): void {
        if (!this.freeze)
            return

        const now = Date.now()
        if (!this.recovery || now - this.recovery.ts > RECOVERY_WINDOW)
            this.recovery = { ts: now, time: previous }

        if (time - this.recovery.time >= RECOVERY_PROGRESS)
            this.endFreeze('none')
    }

    private endFreeze(recoveredBy: 'none' | 'session-end'): void {
        if (!this.freeze)
            return

        this.log({
            message: 'video freeze end', freezeNo: this.freeze.no, freezeMs: this.freeze.ms,
            recoveredBy, recovered: recoveredBy === 'none' ? 1 : 0
        })
        this.freeze = undefined
        this.recovery = undefined
    }
}
