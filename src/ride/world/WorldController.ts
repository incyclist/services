import { WorldEvent, WorldLoad, WORLD_PROTOCOL } from './contract'
import { checkRouteHash, decodeRideLine, isClosed, OrwIndex, pickTier, readIndex, RideLine, tiersOf, WorldError, WorldTier } from './orw'
import { wrapLap } from './lap'
import { packageFileUrl, readPackageFile } from './package'
import { classifyGpu, GpuClass } from './gpu'
import { WORLD_PART_FAILED_NOTICE, WORLD_RELOADING_NOTICE } from './errors'
import { WorldPlan } from './plan/WorldPlan'
import { WorldSyncHelper } from './WorldSyncHelper'
import type { WorldControllerProps } from './types'

const EYE_HEIGHT = 1.4
const STATS_LOG_INTERVAL = 60000
const COVERAGE_TOLERANCE = 10
/** preparing the start takes this long: the overlay says that the computer needs longer */
export const SLOW_PREPARING_MS = 20000
/** the view waits this long for a part that cannot be loaded: then the ride ends */
export const GAP_FATAL_MS = 60000

/**
 * Runs the world of one ride: reads and checks the package, chooses the tier, plans the loading and keeps the
 * view in sync. The view (web-ui, mobile) only executes the commands and reports events (see contract.ts).
 */
export class WorldController {
    protected index: OrwIndex
    protected rideLine: RideLine
    protected plan: WorldPlan
    protected sync = new WorldSyncHelper()
    protected mounted = false
    protected viewStarted = false
    protected ready = false
    protected paused = false
    protected failed = false
    protected endReported = false
    protected playhead: number | undefined
    protected lastLimit: number | undefined
    protected retryTimer: ReturnType<typeof setTimeout> | undefined
    protected disposed = false
    protected waiting = false
    protected partNoticeSent = false
    protected reloaded = false
    protected gapTimer: ReturnType<typeof setTimeout> | undefined

    protected readonly tsStart: number
    protected bytesLoaded = 0
    protected chunksLoaded = 0
    protected timing = { chunkMs: 0, readMs: 0, textureMs: 0, parseMs: 0 }
    protected waitingCount = 0
    protected waitingMs = 0
    protected startDistance: number
    protected lastDistance: number
    protected acc = { n: 0, fps: 0, p95: 0, mem: 0, hitches: 0, stalls: 0, worst: 0, withChunk: 0, frames: 0 }
    protected total = { n: 0, fps: 0, p95Max: 0, mem: 0, hitches: 0, stalls: 0, worst: 0, withChunk: 0, frames: 0 }
    protected gpuClass: GpuClass | undefined
    protected gpu: string | undefined
    protected lastDraw: { drawCalls?: number, triangles?: number, pixelRatio?: number, fpsLimit?: number, canvas?: string, antialias?: boolean } = {}
    protected stepDowns = 0
    protected tsLastStatsLog: number

    constructor(protected props: WorldControllerProps) {
        this.now = props.now ?? Date.now
        this.tsStart = this.now()
        this.tsLastStatsLog = this.tsStart
        this.startDistance = props.start
        this.lastDistance = props.start
    }

    protected now: () => number

    get tier(): WorldTier {
        if (this.chosenTier)
            return this.chosenTier
        const wanted = this.wantedTier()
        try {
            return pickTier(tiersOf((this.index ?? this.props.world).tiers), wanted)
        }
        catch {
            return wanted
        }
    }
    protected chosenTier: WorldTier

    /** the asked-for tier; `auto` follows the class of the graphics adapter (not yet known: `mid`) */
    protected wantedTier(): WorldTier {
        const { wantedTier } = this.props
        if (wantedTier !== 'auto')
            return wantedTier
        return this.gpuClass && this.gpuClass !== 'software' ? this.gpuClass : 'mid'
    }

    /**
     * length of the lap: only for a circuit that is ridden in laps, once the package is read. A route already counts
     * as a loop when its ends are near each other; the world goes on only if the ride line is really closed.
     */
    protected get lap(): number | undefined {
        return this.props.loop && this.rideLine && isClosed(this.rideLine) ? this.index.coverage.to : undefined
    }

    /** position in the world: within the lap for a circuit */
    protected toWorld(routeDistance: number): number {
        return this.lap ? wrapLap(routeDistance, this.lap) : routeDistance
    }

    /** where the ride starts in the world */
    protected get startPosition(): number {
        return this.toWorld(this.startDistance)
    }

    get source(): 'download' | 'stream' {
        return this.props.world.baseUrl.startsWith('file://') ? 'download' : 'stream'
    }

    protected log(message: string, fields: object = {}) {
        this.props.logEvent({ message, routeId: this.props.routeId, worldId: this.props.world.id, ...fields })
    }

    /** reads and checks the package. Errors are reported through `onError`. */
    async prepare(): Promise<void> {
        try {
            const { world, routeHash } = this.props
            const read = this.props.readFile ?? readPackageFile

            // a new build replaces the package in place: the index is always asked for anew, it tells the build of all other files
            this.index = readIndex(await read(world.baseUrl + 'world.json', { noCache: true }))
            checkRouteHash(this.index, routeHash)
            this.rideLine = decodeRideLine(await read(packageFileUrl(world.baseUrl, this.index.path.url, this.index.build)), this.index.path)

            this.sync.setLap(this.lap)

            if (this.mounted)
                this.startView()
        }
        catch (err: any) {
            this.fail(err instanceof WorldError ? err.code : 'load-failed', err.message)
        }
    }

    protected fail(code: string, message?: string) {
        if (this.failed || this.disposed)
            return
        this.failed = true
        this.props.onError(code, message)
    }

    /** an event of the view */
    onEvent(ev: WorldEvent): void {
        if (this.disposed)
            return
        try {
            switch (ev.type) {
                case 'mounted': return this.onMounted(ev.gpu)
                case 'fetched': return this.onFetched(ev.id)
                case 'firstFrame': return this.log('world first frame', { ms: Math.round(ev.ms) })
                case 'initialized': this.gpu = ev.gpu; return
                case 'loaded': return this.onLoaded(ev)
                case 'failed': return this.onFailed(ev.id, ev.error)
                case 'freed': return this.plan?.onFreed(ev.id)
                case 'playback': return this.onPlayback(ev.routeDistance)
                case 'waiting': return this.onWaiting(ev.routeDistance)
                case 'resumed': return this.onResumed(ev.routeDistance, ev.waitingMs)
                case 'error': return this.onViewError(ev.code, ev.message)
                case 'stats': return this.onStats(ev)
                case 'hud': return
            }
        }
        /* istanbul ignore catch */
        catch (err: any) {
            this.log('world error', { reason: 'controller', error: err.message })
        }
    }

    /**
     * the rider moved: keeps the view in sync
     *
     * @param routeDistance distance since the start of the route, all laps together (m)
     * @param speed m/s
     * @param lapDistance distance within the lap (m), if the ride tracks laps
     */
    onRiderUpdate(routeDistance: number, speed: number, lapDistance?: number): void {
        if (this.disposed || this.paused)
            return
        this.lastDistance = routeDistance

        if (this.rideLine && !this.lap && routeDistance > this.index.coverage.to + COVERAGE_TOLERANCE && !this.endReported) {
            this.endReported = true
            this.fail('out-of-coverage', 'the ride is beyond the end of the world')
        }
        if (!this.viewStarted)
            return
        const cmd = this.sync.onRiderUpdate(this.toWorld(this.lap ? lapDistance ?? routeDistance : routeDistance), speed)
        if (cmd)
            this.props.emit(cmd)
    }

    setPaused(paused: boolean) {
        this.paused = paused
        // a rider who pauses at a missing part is not waiting for it: the 60 s count starts again after the pause
        if (paused)
            this.clearGapTimer()
        else {
            this.sync.reset()
            this.armGapTimer()
        }
        if (this.viewStarted)
            this.props.emit({ type: 'pause', paused })
    }

    dispose() {
        if (this.disposed)
            return
        this.disposed = true
        if (this.retryTimer)
            clearTimeout(this.retryTimer)
        if (this.slowTimer)
            clearTimeout(this.slowTimer)
        this.clearGapTimer()

        if (this.index) {
            const n = this.total.n
            this.log('world ride finished', {
                tier: this.chosenTier, durationMs: this.now() - this.tsStart,
                distanceM: Math.round(Math.max(0, this.lastDistance - this.startDistance)),
                worldBytesLoaded: this.bytesLoaded, waitingCount: this.waitingCount, waitingMs: this.waitingMs, stepDowns: this.stepDowns, frames: this.total.frames,
                fpsAvg: n ? Math.round(this.total.fps / n) : undefined, frameP95Ms: n ? this.total.p95Max : undefined,
                memMB: n ? Math.round(this.total.mem / n) : undefined,
                hitches: this.total.hitches, stalls: this.total.stalls, worstFrameMs: this.total.worst, hitchesWithChunk: this.total.withChunk,
                gpuRenderer: this.gpu, ...this.lastDraw
            })
        }
    }

    // ---- view events ----

    protected onMounted(gpu?: string) {
        this.mounted = true
        if (gpu)
            this.gpu = gpu
        this.gpuClass = classifyGpu(this.gpu)
        // software rendering is too slow for any tier; whoever forces a tier by setting wants to see it anyway
        if (this.gpuClass === 'software' && this.props.wantedTier === 'auto')
            return this.fail('no-webgl2', `software rendering: ${this.gpu}`)
        // the ride line is read after the index: `prepare` starts the view when it is done
        if (this.index && this.rideLine)
            this.startView()
    }

    /** (re)starts the view: new plan, init, first loads */
    protected startView() {
        if (this.retryTimer)
            clearTimeout(this.retryTimer)
        if (!this.chosenTier) {
            this.chosenTier = pickTier(tiersOf(this.index.tiers), this.wantedTier())
            this.log('world ride started', {
                worldBuild: this.index.build, formatVersion: this.index.formatVersion, tier: this.chosenTier,
                source: this.source, qualitySetting: this.props.qualitySetting, gpuClass: this.gpuClass, gpuRenderer: this.gpu
            })
        }
        this.plan = new WorldPlan(this.index, this.chosenTier, { now: this.now, startAhead: this.props.startAhead, loop: !!this.lap })
        this.viewStarted = true
        this.visibleSent = false
        this.sync.reset()
        const s = this.playhead ?? this.startPosition
        this.lastLimit = s

        this.props.emit({
            type: 'init', protocol: WORLD_PROTOCOL, worldId: this.index.id, tier: this.chosenTier, rideLine: this.rideLine.data,
            eyeHeight: EYE_HEIGHT, environment: this.index.environment, attribution: this.index.attribution ?? this.props.world.attribution,
            routeDistance: s, build: this.index.build, ...(this.lap ? { loop: true } : {})
        })
        this.props.emit({ type: 'limit', routeDistance: s })
        this.pump()
    }

    protected onFetched(id: string) {
        this.plan?.onFetched(id)
        this.reportProgress()
    }

    protected lastLoad: WorldLoad | undefined
    protected tsPreparing: number | undefined
    protected slowTimer: ReturnType<typeof setTimeout> | undefined

    /** phase and percent for the start overlay: loading until all files of the start are here, then preparing */
    protected reportProgress() {
        if (!this.plan || this.ready || !this.props.onProgress)
            return
        const { fetched, prepared, total } = this.plan.loadProgress(this.startPosition)
        const allFetched = total > 0 && fetched >= total
        const phase: WorldLoad['phase'] = allFetched ? 'preparing' : 'loading'
        if (allFetched && this.tsPreparing === undefined) {
            this.tsPreparing = this.now()
            this.slowTimer = setTimeout(() => this.reportProgress(), SLOW_PREPARING_MS + 50)
        }

        let percent = Math.floor(100 * (phase === 'loading' ? fetched : prepared) / Math.max(total, 1))
        percent = Math.min(99, percent)    // 100 is `ready`
        const prev = this.lastLoad
        if (prev?.phase === phase)
            percent = Math.max(percent, prev.percent)
        const slow = this.tsPreparing !== undefined && this.now() - this.tsPreparing >= SLOW_PREPARING_MS

        if (prev?.phase === phase && prev.percent === percent && prev.slow === slow)
            return
        this.lastLoad = { phase, percent, slow }
        this.props.onProgress(this.lastLoad)
    }

    protected onLoaded(ev: { id: string, bytes: number, ms?: number, readMs?: number, textureMs?: number, parseMs?: number }) {
        this.bytesLoaded += ev.bytes ?? 0
        this.chunksLoaded++
        // sums over all chunks; up to 3 chunks load at the same time, so they exceed the wall clock time
        this.timing.chunkMs += ev.ms ?? 0
        this.timing.readMs += ev.readMs ?? 0
        this.timing.textureMs += ev.textureMs ?? 0
        this.timing.parseMs += ev.parseMs ?? 0
        this.plan?.onLoaded(ev.id)
        this.pump()
        this.reportProgress()
    }

    protected onFailed(id: string, error: string) {
        const exhausted = this.plan?.onFailed(id)
        if (exhausted) {
            this.log('world warning', { reason: 'chunk-failed', chunk: id, error })
            if (!this.ready)
                this.fail('chunk-failed', `${id}: ${error}`)
            else if (!this.partNoticeSent) {
                this.partNoticeSent = true
                this.props.onWarning(WORLD_PART_FAILED_NOTICE)
            }
            this.armGapTimer()
        }
        this.pump()
    }

    /** the rider stands at a part that cannot be loaded: after `GAP_FATAL_MS` there is no way on */
    protected armGapTimer() {
        if (this.gapTimer || this.paused || !this.waiting || !this.ready || !this.plan?.failedChunks().length)
            return
        this.gapTimer = setTimeout(() => {
            this.gapTimer = undefined
            this.fail('chunk-failed', `part still missing after ${GAP_FATAL_MS / 1000} s`)
        }, GAP_FATAL_MS)
    }

    protected clearGapTimer() {
        if (this.gapTimer) {
            clearTimeout(this.gapTimer)
            this.gapTimer = undefined
        }
    }

    /** the view reports an error: the graphics context can be recovered once, everything else ends the world */
    protected onViewError(code: string, message?: string) {
        if (code !== 'context-lost' || !this.ready || this.reloaded || !this.props.onReload)
            return this.fail(code, message)

        this.reloaded = true
        this.log('world warning', { reason: code, error: message })
        this.props.onWarning(WORLD_RELOADING_NOTICE)
        this.mounted = false
        this.viewStarted = false
        this.waiting = false
        this.clearGapTimer()
        this.props.onReload()
    }

    protected onPlayback(routeDistance: number) {
        this.playhead = routeDistance
        this.sync.onPlayback(routeDistance)
        this.pump()
    }

    /** not an error: the view shows its waiting chip, there is no notice */
    protected onWaiting(routeDistance: number) {
        this.waitingCount++
        this.waiting = true
        this.armGapTimer()
        this.log('world waiting started', { routeDistance: Math.round(routeDistance) })
    }

    protected onResumed(routeDistance: number, waitingMs: number) {
        this.waitingMs += waitingMs ?? 0
        this.waiting = false
        this.clearGapTimer()
        this.log('world waiting', { routeDistance: Math.round(routeDistance), waitingMs })
    }

    protected onStats(s: Extract<WorldEvent, { type: 'stats' }>) {
        for (const a of [this.acc, this.total]) {
            a.n++; a.fps += s.fpsAvg; a.mem += s.memMB
            a.hitches += s.hitches ?? 0; a.stalls += s.stalls ?? 0; a.withChunk += s.hitchesWithChunk ?? 0
            a.worst = Math.max(a.worst, s.worstFrameMs ?? 0)
            a.frames += s.frames ?? 0
        }
        this.stepDowns = s.stepDowns ?? this.stepDowns
        this.lastDraw = { drawCalls: s.drawCalls, triangles: s.triangles, pixelRatio: s.pixelRatio, fpsLimit: s.fpsLimit, canvas: s.canvas, antialias: s.antialias }
        this.acc.p95 = Math.max(this.acc.p95, s.frameP95Ms)
        this.total.p95Max = Math.max(this.total.p95Max, s.frameP95Ms)

        if (this.now() - this.tsLastStatsLog >= STATS_LOG_INTERVAL) {
            this.tsLastStatsLog = this.now()
            const { n, fps, p95, mem, hitches, stalls, worst, withChunk, frames } = this.acc
            this.log('world stats', {
                tier: this.chosenTier, gpuRenderer: this.gpu, fpsAvg: Math.round(fps / n), frameP95Ms: p95, memMB: Math.round(mem / n),
                frames, hitches, stalls, worstFrameMs: worst, hitchesWithChunk: withChunk, stepDowns: this.stepDowns,
                ...this.lastDraw
            })
            this.acc = { n: 0, fps: 0, p95: 0, mem: 0, hitches: 0, stalls: 0, worst: 0, withChunk: 0, frames: 0 }
        }
    }

    // ---- plan ----

    /** brings the view in line with the playhead: chunks to load/free, limit, ready */
    protected pump() {
        if (!this.plan || !this.viewStarted || this.disposed)
            return
        const s = this.playhead ?? this.startPosition

        this.plan.update(s).forEach(cmd => this.props.emit(cmd))

        const limit = this.plan.limit(s)
        if (limit !== this.lastLimit) {
            this.lastLimit = limit
            this.props.emit({ type: 'limit', routeDistance: limit })
        }

        if (!this.ready && this.plan.isStartReady(this.startPosition)) {
            this.ready = true
            if (this.slowTimer)
                clearTimeout(this.slowTimer)
            this.log('world ready', { tier: this.chosenTier, source: this.source, timeToReadyMs: this.now() - this.tsStart, worldBytesLoaded: this.bytesLoaded,
                chunksLoaded: this.chunksLoaded, ...this.timing, gpu: this.gpu })
        }
        if (this.ready && !this.visibleSent) {
            this.visibleSent = true
            this.props.emit({ type: 'visible', visible: true })
            this.props.onReady()
        }

        const retry = this.plan.nextRetryIn()
        if (retry !== undefined && !this.retryTimer) {
            this.retryTimer = setTimeout(() => { this.retryTimer = undefined; this.pump() }, retry + 1)
        }
    }
    protected visibleSent = false
}
