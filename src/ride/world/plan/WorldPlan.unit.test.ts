import { WorldPlan } from './WorldPlan'
import type { OrwIndex, OrwChunk } from '../orw/types'

const near = (i: number): OrwChunk => ({ id: `n${i}`, kind: 'near', from: i * 500, to: (i + 1) * 500, offset: [0, 0, 0], url: `chunks/high/near/n${i}.glb`, bytes: 1 })
const far = (id: string, from: number, to: number): OrwChunk => ({ id, kind: 'far', from, to, offset: [0, 0, 0], url: `chunks/high/far/${id}.glb`, bytes: 1 })

const index = (chunks: Array<OrwChunk>, end = 5000): OrwIndex => ({
    format: 'orw', formatVersion: '0.1', id: 'w', build: 1, coverage: { from: 0, to: end }, route: { distance: end, hash: 'h' },
    path: { url: 'path.bin', step: 2, count: 3 }, tiers: { high: { chunks } }
})

describe('WorldPlan', () => {
    const chunks = [...Array.from({ length: 10 }, (_, i) => near(i)), far('f0', 0, 5000)]
    let t: number
    let plan: WorldPlan
    beforeEach(() => { t = 0; plan = new WorldPlan(index(chunks), 'high', { now: () => t }) })

    const loadAll = (s: number) => {
        const freed: Array<string> = []
        let cmds = plan.update(s)
        while (cmds.length) {
            cmds.forEach(c => c.type === 'load' ? plan.onLoaded(c.id) : freed.push(c.id))
            cmds = plan.update(s)
        }
        return freed
    }

    test('loads nearest first and not more than 3 at once', () => {
        const cmds = plan.update(1200)
        expect(cmds.map(c => c.type)).toEqual(['load', 'load', 'load'])
        expect((cmds[0] as any).id).toBe('n2')    // 1000-1500 contains 1200
    })

    test('nothing is requested twice while it loads', () => {
        plan.update(0)
        expect(plan.update(0)).toEqual([])
    })

    test('start is ready once the surroundings and the far tile are loaded', () => {
        expect(plan.isStartReady(0)).toBe(false)
        loadAll(0)
        expect(plan.isStartReady(0)).toBe(true)
    })

    test('limit: end of the contiguous loaded content, minus the margin; end of coverage when everything is there', () => {
        expect(plan.limit(100)).toBe(100)
        plan.update(100)
        plan.onLoaded('n0'); plan.onLoaded('n1')
        expect(plan.limit(100)).toBe(1000 - 15)
        loadAll(4800)
        expect(plan.limit(4800)).toBe(5000)
    })

    test('frees chunks that are far behind', () => {
        loadAll(0)
        const freed = loadAll(4000)
        expect(freed).toContain('n0')
        expect(freed).not.toContain('n9')
    })

    test('a failed chunk is retried with growing gaps and never given up', () => {
        plan.update(0)
        plan.onLoaded('n1'); plan.onLoaded('n2')   // free slots for the retry
        expect(plan.onFailed('n0')).toBe(false)
        expect(plan.update(0).some(c => c.type === 'load' && c.id === 'n0')).toBe(false)   // not yet
        expect(plan.nextRetryIn()).toBe(500)
        t = 500
        expect(plan.update(0).some(c => c.type === 'load' && c.id === 'n0')).toBe(true)
        expect(plan.onFailed('n0')).toBe(false)
        t = 2000
        plan.update(0)
        expect(plan.onFailed('n0')).toBe(true)          // reported once
        expect(plan.failedChunks()).toEqual(['n0'])
        expect(plan.nextRetryIn()).toBe(5000)
        t = 7000
        expect(plan.update(0).some(c => c.type === 'load' && c.id === 'n0')).toBe(true)
        expect(plan.onFailed('n0')).toBe(false)         // later failures do not report again
        expect(plan.nextRetryIn()).toBe(10000)
        t = 17000
        expect(plan.update(0).some(c => c.type === 'load' && c.id === 'n0')).toBe(true)
        plan.onLoaded('n0')
        expect(plan.failedChunks()).toEqual([])
    })

    describe('chunks with load ranges', () => {
        const ranged = (id: string, load: Array<[number, number]>): OrwChunk => ({ ...near(0), id, from: 0, to: 500, load })
        let p: WorldPlan
        const mk = (extra: Array<OrwChunk>) => { p = new WorldPlan(index([...chunks, ...extra]), 'high', { now: () => t }) }
        /** answers all loads for s; returns the ids requested and freed */
        const run = (s: number) => {
            const loads: Array<string> = [], frees: Array<string> = []
            let cmds = p.update(s)
            while (cmds.length) {
                cmds.forEach(c => { if (c.type === 'load') { loads.push(c.id); p.onLoaded(c.id) } else frees.push(c.id) })
                cmds = p.update(s)
            }
            return { loads, frees }
        }

        test('are loaded shortly before their range, not by the window', () => {
            mk([ranged('r', [[2000, 2200]])])
            expect(run(0).loads).not.toContain('r')
            expect(run(1950).loads).toContain('r')
        })

        test('the load command carries the ranges', () => {
            mk([ranged('r', [[0, 100]])])
            const cmd: any = p.update(0).find(c => c.type === 'load' && (c as any).id === 'r')
            expect(cmd.ranges).toEqual([[0, 100]])
        })

        test('are freed after their range, and come again for a later range (hairpin)', () => {
            mk([ranged('r', [[0, 100], [3000, 3100]])])
            run(0)
            expect(run(300).frees).toContain('r')
            expect(run(2950).loads).toContain('r')
        })

        test('start is only ready when the chunk of the start position is loaded; they do not break the limit', () => {
            mk([ranged('r', [[0, 100]])])
            expect(p.isStartReady(50)).toBe(false)
            p.update(50)
            p.onLoaded('r')
            const r = p.progress(50)
            expect(r.loaded).toBeLessThan(r.total)
            expect(p.limit(50)).toBe(50)
        })
    })

    describe('start threshold and progress', () => {
        test('the start waits for 300 m ahead by default, the setting changes it', () => {
            const a = new WorldPlan(index(chunks), 'high', { now: () => t })
            const b = new WorldPlan(index(chunks), 'high', { now: () => t, startAhead: 1200 })
            ;[a, b].forEach(p => ['n0', 'n1', 'f0'].forEach(id => p.onLoaded(id)))
            expect(a.isStartReady(0)).toBe(true)        // needs n0 (0-500) only
            expect(b.isStartReady(0)).toBe(false)       // needs up to 1200: n2 too
        })

        test('progress by file size: fetched before prepared', () => {
            const sized = [{ ...near(0), bytes: 100 }, { ...near(1), bytes: 100 }, { ...far('f0', 0, 5000), bytes: 800 }]
            const p = new WorldPlan(index(sized), 'high', { now: () => t, startAhead: 700 })
            expect(p.loadProgress(0)).toEqual({ total: 1000, fetched: 0, prepared: 0 })
            p.onFetched('f0')
            p.onFetched('n0')
            expect(p.loadProgress(0)).toEqual({ total: 1000, fetched: 900, prepared: 0 })
            p.onLoaded('f0')
            expect(p.loadProgress(0).prepared).toBe(800)
        })
    })

    test('chunks that are fetched but not yet prepared do not hold up the fetching of the next ones', () => {
        const first = plan.update(0)
        expect(first).toHaveLength(3)
        expect(plan.update(0)).toEqual([])
        first.forEach(c => plan.onFetched((c as any).id))
        expect(plan.update(0).filter(c => c.type === 'load').length).toBeGreaterThan(0)
    })

    describe('circuit (all near chunks carry load ranges)', () => {
        const LAP = 6000
        const chunk = (id: string, from: number, to: number, load: Array<[number, number]>): OrwChunk => ({ ...near(0), id, from, to, load })
        const all: Array<OrwChunk> = [
            chunk('g0', 0, 2000, [[0, 2300], [4500, 6002]]),
            chunk('g1', 2000, 4000, [[500, 4300]]),
            chunk('g2', 4000, 6000, [[0, 300], [2500, 6002]]),
            chunk('plants', 0, 60, [[0, 110], [5760, 6002]]),
            chunk('pictures', 3000, 3060, [[0, 2760], [3110, 6002]]),
            chunk('later', 5900, 6000, [[0, 60], [5660, 6002]]),
            chunk('behindJoin', 200, 260, [[0, 310]]),
            far('f0', 0, LAP)
        ]
        const mk = (loop = true) => new WorldPlan(index(all, LAP), 'high', { now: () => t, loop })
        const run = (p: WorldPlan, s: number) => {
            const loads: Array<string> = [], frees: Array<string> = []
            let cmds = p.update(s)
            while (cmds.length) {
                cmds.forEach(c => { if (c.type === 'load') { loads.push(c.id); p.onLoaded(c.id) } else frees.push(c.id) })
                cmds = p.update(s)
            }
            return { loads, frees }
        }

        test('only ground stops the view: missing plants do not', () => {
            const p = mk()
            expect(p.limit(100)).toBe(100)
            p.onLoaded('g0')
            expect(p.limit(100)).toBe(2000 - 15)
        })

        test('the limit goes on beyond the join', () => {
            const p = mk()
            p.onLoaded('g2')
            expect(p.limit(5000)).toBe(6000 - 15)
            p.onLoaded('g0')
            expect(p.limit(5000)).toBe(8000 - 15)
        })

        test('everything is there: no limit', () => {
            const p = mk()
            all.forEach(c => p.onLoaded(c.id))
            expect(p.limit(0)).toBeUndefined()
            expect(p.limit(5999)).toBeUndefined()
        })

        test('ridden only once: the limit is the end of the world', () => {
            const p = mk(false)
            all.forEach(c => p.onLoaded(c.id))
            expect(p.limit(5000)).toBe(LAP)
        })

        test('what is needed right behind the join is loaded before it', () => {
            const p = mk()
            run(p, 5000)
            expect(run(p, 5950).loads).toContain('behindJoin')
        })

        test('crossing the join frees and loads nothing that is needed on both sides', () => {
            const p = mk()
            run(p, 5000)
            run(p, 5990)
            const { loads, frees } = run(p, 1)
            expect(loads).toEqual([])
            expect(frees).toEqual([])
            expect(p.isStartReady(1)).toBe(true)
        })
    })
    describe('route that comes back to its start (one chunk holds both ends)', () => {
        const END = 5302
        const chunk = (id: string, from: number, to: number, load: Array<[number, number]>): OrwChunk => ({ ...near(0), id, from, to, load })
        const all: Array<OrwChunk> = [
            chunk('junction', 0, END, [[0, 936], [4304, 5304]]),
            chunk('g1', 589, 1652, [[0, 1546], [4892, 5304]]),
            chunk('g2', 1178, 2344, [[180, 2236]]),
            chunk('plants0', 0, 120, [[0, 158], [5212, 5304]]),
            chunk('plants1', 120, 240, [[30, 278]]),
            chunk('pictures', 0, 120, [[144, 440], [4290, 5226]]),
            far('f0', 0, END)
        ]
        const mk = () => new WorldPlan(index(all, END), 'high', { now: () => 0 })

        test('the view can start: the chunk that holds both ends covers only its two ends', () => {
            const p = mk()
            expect(p.limit(0)).toBe(0)
            p.onLoaded('junction')
            p.onLoaded('g1')
            p.onLoaded('g2')
            expect(p.limit(0)).toBe(2236 - 15)
        })

        test('plants and pictures do not stop the view', () => {
            const p = mk()
            p.onLoaded('junction')
            expect(p.limit(0)).toBe(936 - 15)
            p.onLoaded('g1')
            p.onLoaded('g2')
            expect(p.limit(10)).toBe(2236 - 15)
        })
    })
})
