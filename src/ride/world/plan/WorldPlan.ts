import type { OrwChunk, OrwIndex, WorldTier } from '../orw/types'
import type { PlanCommand, PlanState } from './types'
import { lapDifference } from '../lap'

export type { PlanCommand } from './types'

const AHEAD: Record<WorldTier, number> = { high: 1500, mid: 1000, low: 700 }
const BEHIND = 300
const FAR_BEHIND = 2000
const FAR_AHEAD = 6000
/** chunks with load ranges are fetched this far before their range starts */
const RANGE_PREFETCH = 100
const RANGE_FREE_MARGIN = 50
/** the view stops this far before the end of the loaded content */
export const LIMIT_MARGIN = 15

/** the start waits for the content this far ahead of the start position (m) */
export const START_AHEAD = 300

/** ground with load ranges is needed this much longer than it is ridden on (m); plants are needed for much shorter */
const GROUND_EXTRA = 600

const CONCURRENCY = 3
const MAX_ATTEMPTS = 3
const BACKOFF_MS = 500
/** after the first attempts the gaps grow: 5 s, 10 s, ... up to this limit */
const LONG_BACKOFF_MS = 5000
const MAX_BACKOFF_MS = 30000

/**
 * Chunks with load ranges are ground (terrain, road, houses), plants near the road, or pictures of plants far away.
 * In a circuit all of them have ranges. Only ground stops the view while it is missing: it is needed while the rider
 * is on it, and from far ahead (a circuit can be shorter than that: then it is needed all the way round).
 */
const isRangedGround = (c: OrwChunk, lap: number): boolean => {
    const ranges = c.load ?? []
    const middle = (c.from + c.to) / 2
    const needed = ranges.reduce((sum, [a, b]) => sum + b - a, 0)
    if (ranges.some(([a, b]) => middle >= a && middle < b) && (needed >= lap || needed - (c.to - c.from) > GROUND_EXTRA))
        return true

    // A chunk that holds both ends of a route that comes back to its start spans (almost) the whole route, but is only
    // needed at the start and at the end: its middle is in none of its ranges. It is ground as soon as it is needed
    // over a long stretch while the rider is on it; plants and pictures are needed over short stretches only.
    return needed > GROUND_EXTRA && ranges.some(([a, b]) => a < c.to && b > c.from)
}

const overlaps = (c: OrwChunk, from: number, to: number) => c.to >= from && c.from <= to

/**
 * Decides which chunks of a world have to be loaded or freed for a route distance, in which order,
 * and when the start is ready. The front end only executes the resulting commands.
 */
export class WorldPlan {
    /** near chunks that follow the load window */
    protected near: Array<OrwChunk>
    /** near chunks with their own load ranges */
    protected ranged: Array<OrwChunk>
    protected far: Array<OrwChunk>
    /** near chunks the view cannot go on without, by position */
    protected ground: Array<OrwChunk>
    /** length of the lap (circuits only) */
    protected lap: number | undefined
    protected states = new Map<string, PlanState>()
    protected coverageEnd: number
    protected now: () => number

    protected fetched = new Set<string>()
    protected startAhead: number

    constructor(index: OrwIndex, protected tier: WorldTier, opts: { now?: () => number, startAhead?: number, loop?: boolean } = {}) {
        this.startAhead = opts.startAhead ?? START_AHEAD
        const chunks = index.tiers[tier]?.chunks ?? []
        const nears = chunks.filter(c => c.kind === 'near').sort((a, b) => a.from - b.from)
        this.near = nears.filter(c => !c.load?.length)
        this.ranged = nears.filter(c => c.load?.length)
        this.far = chunks.filter(c => c.kind === 'far').sort((a, b) => a.from - b.from)
        this.coverageEnd = index.coverage.to
        this.ground = nears.filter(c => !c.load?.length || isRangedGround(c, this.coverageEnd))
        this.lap = opts.loop ? this.coverageEnd : undefined
        this.now = opts.now ?? Date.now
    }

    /** chunks that are needed for the playhead at s */
    protected wanted(s: number): Array<OrwChunk> {
        return [
            ...this.near.filter(c => overlaps(c, s - BEHIND, s + AHEAD[this.tier])),
            ...this.ranged.filter(c => this.inRanges(c, s, RANGE_PREFETCH, 0)),
            ...this.far.filter(c => overlaps(c, s - FAR_BEHIND, s + FAR_AHEAD))
        ]
    }

    /**
     * s is inside one of the load ranges of c, widened by `before` at the start and `after` at the end.
     * The ranges themselves account for the join of a circuit, the widened part has to go round it.
     */
    protected inRanges(c: OrwChunk, s: number, before: number, after: number): boolean {
        const positions = this.lap && (before || after) ? [s, s - this.lap, s + this.lap] : [s]
        return (c.load ?? []).some(([a, b]) => positions.some(p => p >= a - before && p < b + after))
    }

    /** commands that bring the loaded chunks in line with the playhead at s */
    update(s: number): Array<PlanCommand> {
        const cmds: Array<PlanCommand> = []
        const wanted = this.wanted(s)
        const wantedIds = new Set(wanted.map(c => c.id))

        // free loaded chunks that are well outside of the window
        for (const c of [...this.near, ...this.ranged, ...this.far]) {
            if (this.isFreeable(c, s, wantedIds)) {
                this.states.delete(c.id)
                cmds.push({ type: 'free', id: c.id })
            }
        }

        // load: nearest first, limited number in flight
        let inFlight = [...this.states.values()].filter(st => st.status === 'loading').length
        const t = this.now()
        const todo = wanted
            .filter(c => {
                const st = this.states.get(c.id)
                return !st || (st.status === 'retry' && (st.retryAt ?? 0) <= t)
            })
            .sort((a, b) => this.distanceTo(a, s) - this.distanceTo(b, s))

        for (const c of todo) {
            if (inFlight >= CONCURRENCY)
                break
            const prev = this.states.get(c.id)
            this.states.set(c.id, { status: 'loading', attempts: prev?.attempts ?? 0 })
            inFlight++
            cmds.push({ type: 'load', id: c.id, url: c.url, offset: c.offset, kind: c.kind, ...(c.load ? { ranges: c.load } : {}) })
        }
        return cmds
    }

    /** the chunk is loaded, not wanted for the playhead at s, and well outside of the window */
    protected isFreeable(c: OrwChunk, s: number, wantedIds: Set<string>): boolean {
        const status = this.states.get(c.id)?.status
        if ((status !== 'loaded' && status !== 'fetched') || wantedIds.has(c.id))
            return false
        if (c.load?.length)
            return !this.inRanges(c, s, RANGE_PREFETCH + RANGE_FREE_MARGIN, RANGE_FREE_MARGIN)
        const margin = c.kind === 'near' ? BEHIND * 2 : FAR_BEHIND
        const ahead = AHEAD[this.tier] * 2 + (c.kind === 'far' ? FAR_AHEAD : 0)
        return c.to < s - margin || c.from > s + ahead
    }

    protected distanceTo(c: OrwChunk, s: number): number {
        const middle = (c.from + c.to) / 2
        return Math.abs(this.lap ? lapDifference(s, middle, this.lap) : middle - s)
    }

    /** the files of the chunk are there (before it is prepared) */
    onFetched(id: string) {
        this.fetched.add(id)
        const st = this.states.get(id)
        if (st?.status === 'loading')
            this.states.set(id, { ...st, status: 'fetched' })
    }

    onLoaded(id: string) {
        this.fetched.add(id)
        this.states.set(id, { status: 'loaded', attempts: 0 })
    }

    /**
     * A chunk is never given up: the retries go on with growing gaps.
     *
     * @returns true the first time all quick attempts are used up (the rider is told once)
     */
    onFailed(id: string): boolean {
        const attempts = (this.states.get(id)?.attempts ?? 0) + 1
        const gap = attempts < MAX_ATTEMPTS
            ? BACKOFF_MS * attempts
            : Math.min(MAX_BACKOFF_MS, LONG_BACKOFF_MS * (attempts - MAX_ATTEMPTS + 1))
        this.states.set(id, { status: 'retry', attempts, retryAt: this.now() + gap })
        return attempts === MAX_ATTEMPTS
    }

    onFreed(id: string) {
        // the plan forgot the chunk when it asked for `free`
        if (this.states.get(id)?.status === 'loaded')
            this.states.delete(id)
    }

    /** ms until the next retry is due, undefined if no retry is waiting */
    nextRetryIn(): number | undefined {
        const due = [...this.states.values()].filter(s => s.status === 'retry').map(s => (s.retryAt ?? 0) - this.now())
        return due.length ? Math.max(0, Math.min(...due)) : undefined
    }

    protected isLoaded(c: OrwChunk) {
        return this.states.get(c.id)?.status === 'loaded'
    }

    /** what is needed to start at s: near chunks from -100 to +1000, those with load ranges containing s, the far tile of s */
    protected startNeeds(s: number): Array<OrwChunk> {
        return [
            ...this.near.filter(c => overlaps(c, s - 100, s + this.startAhead)),
            ...this.ranged.filter(c => this.inRanges(c, s, 0, 0)),
            ...this.far.filter(c => overlaps(c, s, s)).slice(0, 1)
        ]
    }

    /** everything that is needed to start at s is there */
    isStartReady(s: number): boolean {
        return this.startNeeds(s).every(c => this.isLoaded(c))
    }

    /**
     * Progress of what the start needs, weighted by file size: bytes that arrived, bytes that are prepared.
     * Far tiles are much bigger than near chunks, so counting files would jump.
     */
    loadProgress(s: number): { fetched: number, prepared: number, total: number } {
        const need = this.startNeeds(s)
        const w = (c: OrwChunk) => Math.max(c.bytes ?? 0, 1)
        return {
            total: need.reduce((a, c) => a + w(c), 0),
            fetched: need.filter(c => this.fetched.has(c.id)).reduce((a, c) => a + w(c), 0),
            prepared: need.filter(c => this.isLoaded(c)).reduce((a, c) => a + w(c), 0)
        }
    }

    progress(s: number): { loaded: number, total: number } {
        const need = this.startNeeds(s)
        return { loaded: need.filter(c => this.isLoaded(c)).length, total: need.length }
    }

    /**
     * End of the contiguous loaded content from s on. The view stops there (and reports `waiting`).
     * At the end of the world it is the end of the coverage. In a circuit it goes on beyond the join, and is undefined
     * if nothing is missing on the whole lap.
     */
    limit(s: number): number | undefined {
        if (this.lap) {
            const lap = this.lap
            const shifted = (c: OrwChunk): OrwChunk => ({ ...c, from: c.from + lap, to: c.to + lap, load: c.load?.map(([a, b]) => [a + lap, b + lap]) })
            const end = this.groundEnd(s, [...this.ground, ...this.ground.map(shifted)])
            return end >= s + lap ? undefined : Math.max(s, end - LIMIT_MARGIN)
        }
        const end = this.groundEnd(s, this.ground)
        return end >= this.coverageEnd ? this.coverageEnd : Math.max(s, end - LIMIT_MARGIN)
    }

    /**
     * End of the ground that is loaded without a gap from s on.
     * A chunk with load ranges only holds the part of the route that lies in both its span and its ranges: a chunk that
     * holds the start and the end of a route that comes back to its start spans the whole route, but not what is between.
     */
    protected groundEnd(s: number, ground: Array<OrwChunk>): number {
        const covered = ground
            .filter(c => this.isLoaded(c))
            .flatMap(c => c.load?.length
                ? c.load.map(([a, b]): [number, number] => [Math.max(a, c.from), Math.min(b, c.to)])
                : [[c.from, c.to] as [number, number]])
            .filter(([a, b]) => b > a)
            .sort((x, y) => x[0] - y[0])

        let end = s
        for (const [a, b] of covered) {
            if (b <= s)
                continue
            if (a > end)
                break   // gap
            end = Math.max(end, b)
        }
        return end
    }

    /** chunks that could not be loaded in the quick attempts and are still being retried */
    failedChunks(): Array<string> {
        return [...this.states.entries()].filter(([, st]) => st.status === 'retry' && st.attempts >= MAX_ATTEMPTS).map(([id]) => id)
    }
}
