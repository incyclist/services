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

    test('a failed chunk is retried after a back-off, and given up after 3 attempts', () => {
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
        expect(plan.onFailed('n0')).toBe(true)
        expect(plan.failedChunks()).toEqual(['n0'])
        expect(plan.update(0).some(c => c.type === 'load' && c.id === 'n0')).toBe(false)
    })
})
