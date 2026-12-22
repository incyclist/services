import type { WorldDescription } from "../../routes/base/api/types"
import { WorldCommand, WorldEvent, WorldLoad, WORLD_PROTOCOL } from "./contract"
import { checkRouteHash, decodeRideLine, OrwIndex, pickTier, readIndex, RideLine, tiersOf, WorldError, WorldTier } from "./orw"
import { readPackageFile } from "./package"
import { WorldPlan } from "./plan/WorldPlan"
import { WorldSyncHelper } from "./WorldSyncHelper"

const EYE_HEIGHT = 1.4
const STATS_LOG_INTERVAL = 60000
const COVERAGE_TOLERANCE = 10
/** preparing the start takes this long: the overlay says that the computer needs longer */
export const SLOW_PREPARING_MS = 20000

export type WorldControllerProps = {
    world: WorldDescription
    routeId?: string
    routeHash?: string
    wantedTier: WorldTier
    qualitySetting?: string
    /** route distance the ride starts at */
    start: number
    emit: (cmd: WorldCommand) => void
    /** the start is ready: the scenery is shown */
    onReady: () => void
    onError: (code: string, message?: string) => void
    onWarning: (text: string, data?: any) => void
    /** progress of the start (changes of the whole percent only) */
    onProgress?: (load: WorldLoad) => void
    /** how far ahead of the start position the content must be there (m) */
    startAhead?: number
    logEvent: (event: object) => void
    readFile?: (url: string) => Promise<ArrayBuffer>
    now?: () => number
}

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

    protected readonly tsStart: number
    protected bytesLoaded = 0
    protected chunksLoaded = 0
    protected timing = { chunkMs: 0, readMs: 0, textureMs: 0, parseMs: 0 }
    protected waitingCount = 0
    protected waitingMs = 0
    protected startDistance: number
    protected lastDistance: number
    protected acc = { n: 0, fps: 0, p95: 0, mem: 0, hitches: 0, stalls: 0, worst: 0, withChunk: 0 }
    protected total = { n: 0, fps: 0, p95Max: 0, mem: 0, hitches: 0, stalls: 0, worst: 0, withChunk: 0 }
    protected pixelRatioChanges = 0
    protected gpu: string | undefined
    protected lastDraw: { drawCalls?: number, triangles?: number } = {}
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
        if (this.index)
            return this.chosenTier
        try {
            return pickTier(tiersOf(this.props.world.tiers), this.props.wantedTier)
        }
        catch {
            return this.props.wantedTier
        }
    }
    protected chosenTier: WorldTier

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

            this.index = readIndex(await read(world.baseUrl + 'world.json'))
            checkRouteHash(this.index, routeHash)
            this.chosenTier = pickTier(tiersOf(this.index.tiers), this.props.wantedTier)
            this.rideLine = decodeRideLine(await read(world.baseUrl + this.index.path.url), this.index.path)

            this.log('world ride started', {
                worldBuild: world.build, formatVersion: this.index.formatVersion, tier: this.chosenTier,
                source: this.source, qualitySetting: this.props.qualitySetting
            })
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
                case 'mounted': return this.onMounted()
                case 'fetched': return this.onFetched(ev.id)
                case 'firstFrame': return this.log('world first frame', { ms: Math.round(ev.ms) })
                case 'initialized': this.gpu = ev.gpu; return
                case 'loaded': return this.onLoaded(ev)
                case 'failed': return this.onFailed(ev.id, ev.error)
                case 'freed': return this.plan?.onFreed(ev.id)
                case 'playback': return this.onPlayback(ev.routeDistance)
                case 'waiting': return this.onWaiting(ev.routeDistance)
                case 'resumed': return this.onResumed(ev.routeDistance, ev.waitingMs)
                case 'error': return this.fail(ev.code, ev.message)
                case 'stats': return this.onStats(ev)
                case 'pixelRatio': return this.onPixelRatio(ev.ratio)
                case 'hud': return
            }
        }
        /* istanbul ignore catch */
        catch (err: any) {
            this.log('world error', { reason: 'controller', error: err.message })
        }
    }

    /** the rider moved: keeps the view in sync */
    onRiderUpdate(routeDistance: number, speed: number): void {
        if (this.disposed || this.paused)
            return
        this.lastDistance = routeDistance

        if (this.index && routeDistance > this.index.coverage.to + COVERAGE_TOLERANCE && !this.endReported) {
            this.endReported = true
            this.fail('out-of-coverage', 'the ride is beyond the end of the world')
        }
        if (!this.viewStarted)
            return
        const cmd = this.sync.onRiderUpdate(routeDistance, speed)
        if (cmd)
            this.props.emit(cmd)
    }

    setPaused(paused: boolean) {
        this.paused = paused
        if (!paused)
            this.sync.reset()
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

        if (this.index) {
            const n = this.total.n
            this.log('world ride finished', {
                tier: this.chosenTier, durationMs: this.now() - this.tsStart,
                distanceM: Math.round(Math.max(0, this.lastDistance - this.startDistance)),
                worldBytesLoaded: this.bytesLoaded, waitingCount: this.waitingCount, waitingMs: this.waitingMs, stepDowns: 0,
                fpsAvg: n ? Math.round(this.total.fps / n) : undefined, frameP95Ms: n ? this.total.p95Max : undefined,
                memMB: n ? Math.round(this.total.mem / n) : undefined,
                hitches: this.total.hitches, stalls: this.total.stalls, worstFrameMs: this.total.worst, hitchesWithChunk: this.total.withChunk,
                pixelRatioChanges: this.pixelRatioChanges, ...this.lastDraw
            })
        }
    }

    // ---- view events ----

    protected onMounted() {
        this.mounted = true
        // the ride line is read after the index: `prepare` starts the view when it is done
        if (this.index && this.rideLine)
            this.startView()
    }

    /** (re)starts the view: new plan, init, first loads */
    protected startView() {
        if (this.retryTimer)
            clearTimeout(this.retryTimer)
        this.plan = new WorldPlan(this.index, this.chosenTier, { now: this.now, startAhead: this.props.startAhead })
        this.viewStarted = true
        this.visibleSent = false
        this.lastLimit = undefined
        this.sync.reset()
        const s = this.playhead ?? this.startDistance

        this.props.emit({
            type: 'init', protocol: WORLD_PROTOCOL, worldId: this.index.id, tier: this.chosenTier, rideLine: this.rideLine.data,
            eyeHeight: EYE_HEIGHT, environment: this.index.environment, attribution: this.index.attribution ?? this.props.world.attribution,
            routeDistance: s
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
        const { fetched, prepared, total } = this.plan.loadProgress(this.startDistance)
        const allFetched = total > 0 && fetched >= total
        const phase: WorldLoad['phase'] = allFetched ? 'preparing' : 'loading'
        if (allFetched && this.tsPreparing === undefined) {
            this.tsPreparing = this.now()
            this.slowTimer = setTimeout(() => this.reportProgress(), SLOW_PREPARING_MS + 50)
        }

        let percent = Math.floor(100 * (phase === 'loading' ? fetched : prepared) / Math.max(total, 1))
        percent = Math.min(99, percent)    // 100 is `ready`
        const prev = this.lastLoad
        if (prev && prev.phase === phase)
            percent = Math.max(percent, prev.percent)
        const slow = this.tsPreparing !== undefined && this.now() - this.tsPreparing >= SLOW_PREPARING_MS

        if (prev && prev.phase === phase && prev.percent === percent && prev.slow === slow)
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
        const gaveUp = this.plan?.onFailed(id)
        if (gaveUp)
            this.fail('chunk-failed', `${id}: ${error}`)
        this.pump()
    }

    protected onPlayback(routeDistance: number) {
        this.playhead = routeDistance
        this.sync.onPlayback(routeDistance)
        this.pump()
    }

    protected onWaiting(routeDistance: number) {
        this.waitingCount++
        this.props.onWarning('The 3D world is still loading, the view waits for scenery', { routeDistance })
    }

    protected onResumed(routeDistance: number, waitingMs: number) {
        this.waitingMs += waitingMs ?? 0
        this.log('world waiting', { routeDistance: Math.round(routeDistance), waitingMs })
    }

    protected onPixelRatio(ratio: number) {
        this.pixelRatioChanges++
        this.log('world pixel ratio', { tier: this.chosenTier, ratio })
    }

    protected onStats(s: { fpsAvg: number, frameP95Ms: number, memMB: number, drawCalls?: number, triangles?: number, hitches?: number, stalls?: number, worstFrameMs?: number, hitchesWithChunk?: number, pixelRatio?: number }) {
        for (const a of [this.acc, this.total]) {
            a.n++; a.fps += s.fpsAvg; a.mem += s.memMB
            a.hitches += s.hitches ?? 0; a.stalls += s.stalls ?? 0; a.withChunk += s.hitchesWithChunk ?? 0
            a.worst = Math.max(a.worst, s.worstFrameMs ?? 0)
        }
        this.lastDraw = { drawCalls: s.drawCalls, triangles: s.triangles }
        this.acc.p95 = Math.max(this.acc.p95, s.frameP95Ms)
        this.total.p95Max = Math.max(this.total.p95Max, s.frameP95Ms)

        if (this.now() - this.tsLastStatsLog >= STATS_LOG_INTERVAL) {
            this.tsLastStatsLog = this.now()
            const { n, fps, p95, mem, hitches, stalls, worst, withChunk } = this.acc
            this.log('world stats', {
                tier: this.chosenTier, fpsAvg: Math.round(fps / n), frameP95Ms: p95, memMB: Math.round(mem / n),
                hitches, stalls, worstFrameMs: worst, hitchesWithChunk: withChunk, pixelRatio: s.pixelRatio,
                ...this.lastDraw
            })
            this.acc = { n: 0, fps: 0, p95: 0, mem: 0, hitches: 0, stalls: 0, worst: 0, withChunk: 0 }
        }
    }

    // ---- plan ----

    /** brings the view in line with the playhead: chunks to load/free, limit, ready */
    protected pump() {
        if (!this.plan || !this.viewStarted || this.disposed)
            return
        const s = this.playhead ?? this.startDistance

        this.plan.update(s).forEach(cmd => this.props.emit(cmd))

        const limit = this.plan.limit(s)
        if (limit !== this.lastLimit) {
            this.lastLimit = limit
            this.props.emit({ type: 'limit', routeDistance: limit })
        }

        if (!this.ready && this.plan.isStartReady(this.startDistance)) {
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
