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
})
