import { WorldController } from './WorldController'
import type { WorldCommand } from './contract'

const chunk = (i: number) => ({ id: `n${i}`, kind: 'near', from: i * 500, to: (i + 1) * 500, offset: [0, 0, 0], url: `chunks/high/near/n${i}.glb`, bytes: 1 })
const index = (hash = 'h') => ({
    format: 'orw', formatVersion: '0.1', id: 'w', build: 1, coverage: { from: 0, to: 12000 }, route: { distance: 12000, hash },
    path: { url: 'path.bin', step: 2, count: 2 },
    tiers: { high: { chunks: [...Array.from({ length: 24 }, (_, i) => chunk(i)), { id: 'f0', kind: 'far', from: 0, to: 12000, offset: [0, 0, 0], url: 'f0.glb', bytes: 1 }] } }
})
const enc = (o: object) => new TextEncoder().encode(JSON.stringify(o)).buffer
const pathBin = () => new Float32Array([0, 0, 0, 0, 12000, 1, 1, 0]).buffer

describe('WorldController', () => {
    let cmds: Array<WorldCommand>
    let onReady: jest.Mock, onError: jest.Mock, onWarning: jest.Mock, logEvent: jest.Mock

    const create = (start = 0, idx: any = index()) => {
        cmds = []
        onReady = jest.fn(); onError = jest.fn(); onWarning = jest.fn(); logEvent = jest.fn()
        return new WorldController({
            world: { id: 'w', build: 1, baseUrl: 'file:///w/', tiers: { high: {} }, attribution: [] } as any,
            routeHash: 'h', wantedTier: 'high', start, emit: c => cmds.push(c), onReady, onError, onWarning, logEvent,
            readFile: async (url: string) => url.endsWith('world.json') ? enc(idx) : pathBin()
        })
    }
    const answer = (c: WorldController) => {
        let loads = cmds.filter(x => x.type === 'load') as any[]
        let guard = 0
        while (loads.length && guard++ < 100) {
            cmds = []
            loads.forEach(l => c.onEvent({ type: 'loaded', id: l.id, bytes: 1, ms: 1 }))
            loads = cmds.filter(x => x.type === 'load') as any[]
        }
    }

    test('init is sent once the view is mounted; start position decides the first loads', async () => {
        const c = create(9000)
        await c.prepare()
        expect(cmds).toEqual([])
        c.onEvent({ type: 'mounted' })
        const init: any = cmds[0]
        expect(init).toMatchObject({ type: 'init', protocol: 1, tier: 'high', routeDistance: 9000 })
        expect(init.rideLine).toBeInstanceOf(Float32Array)
        const first: any = cmds.find(x => x.type === 'load')
        expect(['n17', 'n18']).toContain(first.id)   // around 9000
    })

    test('visible only after the start position is loaded (9 km)', async () => {
        const c = create(9000)
        await c.prepare()
        c.onEvent({ type: 'mounted' })
        expect(onReady).not.toHaveBeenCalled()
        answer(c)
        expect(onReady).toHaveBeenCalledTimes(1)
        expect(cmds.some(x => x.type === 'visible')).toBe(true)
        expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'world ready' }))
    })

    test('mounted before the ride line is read: no error, the view starts when the package is ready', async () => {
        const c = create(0)
        const p = c.prepare()
        c.onEvent({ type: 'mounted' })
        await p
        expect(logEvent).not.toHaveBeenCalledWith(expect.objectContaining({ message: 'world error' }))
        expect(cmds[0]).toMatchObject({ type: 'init' })
    })

    test('hash mismatch is reported as error', async () => {
        const c = create(0, index('other'))
        await c.prepare()
        expect(onError).toHaveBeenCalledWith('hash-mismatch', expect.any(String))
    })

    test('unknown format version is reported as error', async () => {
        const c = create(0, { ...index(), formatVersion: '0.9' })
        await c.prepare()
        expect(onError).toHaveBeenCalledWith('format-version', expect.any(String))
    })

    test('pause is passed to the view', async () => {
        const c = create()
        await c.prepare()
        c.onEvent({ type: 'mounted' })
        c.setPaused(true)
        expect(cmds.at(-1)).toEqual({ type: 'pause', paused: true })
    })

    test('beyond the end of the world: one error only', async () => {
        const c = create()
        await c.prepare()
        c.onEvent({ type: 'mounted' })
        c.onRiderUpdate(12100, 8)
        c.onRiderUpdate(12110, 8)
        c.onRiderUpdate(12120, 8)
        expect(onError).toHaveBeenCalledTimes(1)
        expect(onError).toHaveBeenCalledWith('out-of-coverage', expect.any(String))
    })

    test('start: a chunk that keeps failing is an error of the start', async () => {
        const c = create()
        await c.prepare()
        c.onEvent({ type: 'mounted' })
        for (let i = 0; i < 3; i++)
            c.onEvent({ type: 'failed', id: 'n0', error: 'x' })
        expect(onError).toHaveBeenCalledWith('chunk-failed', expect.stringContaining('n0'))
    })

    describe('tier', () => {
        const GPU = {
            discrete: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)',
            integrated: 'ANGLE (AMD, AMD Radeon(TM) Graphics (renoir, LLVM 15.0.7, DRM 3.49), OpenGL 4.6)',
            old: 'ANGLE (Intel, Intel(R) HD Graphics 4000 Direct3D11 vs_5_0 ps_5_0, D3D11)',
            software: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)'
        }
        const withTiers = (tiers: string[], wantedTier: any, gpu: string) => {
            cmds = []
            onReady = jest.fn(); onError = jest.fn(); onWarning = jest.fn(); logEvent = jest.fn()
            const idx: any = index()
            idx.tiers = Object.fromEntries(tiers.map(t => [t, idx.tiers.high]))
            const c = new WorldController({
                world: { id: 'w', build: 1, baseUrl: 'file:///w/', tiers: {}, attribution: [] } as any,
                routeHash: 'h', wantedTier, start: 0, emit: x => cmds.push(x), onReady, onError, onWarning, logEvent,
                readFile: async (url: string) => url.endsWith('world.json') ? enc(idx) : pathBin()
            })
            return { c, mount: async () => { await c.prepare(); c.onEvent({ type: 'mounted', gpu }) } }
        }
        const initTier = () => (cmds.find(x => x.type === 'init') as any)?.tier

        test.each([
            ['discrete', 'high'], ['integrated', 'mid'], ['old', 'low']
        ])('auto: %s GPU starts on %s', async (kind, tier) => {
            const { mount } = withTiers(['high', 'mid', 'low'], 'auto', (GPU as any)[kind])
            await mount()
            expect(initTier()).toBe(tier)
            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'world ride started', tier, gpuRenderer: (GPU as any)[kind] }))
        })

        test('auto: the package has no low tier: the closest one is used', async () => {
            const { mount } = withTiers(['high', 'mid'], 'auto', GPU.old)
            await mount()
            expect(initTier()).toBe('mid')
        })

        test('a forced tier ignores the adapter', async () => {
            const { mount } = withTiers(['high', 'mid', 'low'], 'low', GPU.discrete)
            await mount()
            expect(initTier()).toBe('low')
        })

        test('software rendering: no world on auto, but a forced tier is honoured', async () => {
            const auto = withTiers(['high', 'mid', 'low'], 'auto', GPU.software)
            await auto.mount()
            expect(onError).toHaveBeenCalledWith('no-webgl2', expect.any(String))
            expect(initTier()).toBeUndefined()

            const forced = withTiers(['high', 'mid', 'low'], 'mid', GPU.software)
            await forced.mount()
            expect(onError).not.toHaveBeenCalled()
            expect(initTier()).toBe('mid')
        })
    })

    describe('while riding', () => {
        const ride = async (props: object = {}) => {
            jest.useFakeTimers()
            const c = create()
            ;(c as any).props.onReload = (props as any).onReload
            await c.prepare()
            c.onEvent({ type: 'mounted' })
            answer(c)
            expect(onReady).toHaveBeenCalled()
            return c
        }
        afterEach(() => { jest.useRealTimers() })

        test('stats log: frames, pixel ratio and step downs, so that the share of late frames and the resolution can be read', async () => {
            const c = await ride()
            const stats = { type: 'stats', fpsAvg: 20, frameP95Ms: 100, memMB: 60, drawCalls: 50, triangles: 1000, pixelRatio: 0.6, fpsLimit: 30, canvas: '10x10 buffer 6x6', antialias: false, hitches: 30, stalls: 5, worstFrameMs: 250, hitchesWithChunk: 0 } as const
            c.onEvent({ ...stats, frames: 100, stepDowns: 2 })
            jest.advanceTimersByTime(61000)
            c.onEvent({ ...stats, frames: 120, stepDowns: 4 })

            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({
                message: 'world stats', frames: 220, hitches: 60, stepDowns: 4, pixelRatio: 0.6, fpsLimit: 30, antialias: false, canvas: '10x10 buffer 6x6'
            }))
            c.dispose()
            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'world ride finished', stepDowns: 4, frames: 220 }))
        })

        test('a part that cannot be loaded: one notice, the retries go on, the ride goes on', async () => {
            const c = await ride()
            for (let i = 0; i < 5; i++)
                c.onEvent({ type: 'failed', id: 'n20', error: 'x' })
            expect(onWarning).toHaveBeenCalledTimes(1)
            expect(onWarning).toHaveBeenCalledWith('Part of the 3D world could not be loaded – retrying.')
            expect(onError).not.toHaveBeenCalled()
            c.dispose()
        })

        test('waiting is not announced; the ride ends when the view waits 60 s at a missing part', async () => {
            const c = await ride()
            c.onEvent({ type: 'waiting', routeDistance: 10000 })
            for (let i = 0; i < 3; i++)
                c.onEvent({ type: 'failed', id: 'n20', error: 'x' })
            onWarning.mockClear()
            jest.advanceTimersByTime(59000)
            expect(onError).not.toHaveBeenCalled()
            jest.advanceTimersByTime(1500)
            expect(onError).toHaveBeenCalledWith('chunk-failed', expect.any(String))
            expect(onWarning).not.toHaveBeenCalled()
            c.dispose()
        })

        test('pausing at a missing part does not end the ride; the count starts again after the pause', async () => {
            const c = await ride()
            c.onEvent({ type: 'waiting', routeDistance: 10000 })
            for (let i = 0; i < 3; i++)
                c.onEvent({ type: 'failed', id: 'n20', error: 'x' })
            c.setPaused(true)
            jest.advanceTimersByTime(120000)
            expect(onError).not.toHaveBeenCalled()
            c.setPaused(false)
            jest.advanceTimersByTime(59000)
            expect(onError).not.toHaveBeenCalled()
            jest.advanceTimersByTime(1500)
            expect(onError).toHaveBeenCalledWith('chunk-failed', expect.any(String))
            c.dispose()
        })

        test('the view waits only briefly: no ending when the part arrives', async () => {
            const c = await ride()
            c.onEvent({ type: 'waiting', routeDistance: 10000 })
            for (let i = 0; i < 3; i++)
                c.onEvent({ type: 'failed', id: 'n20', error: 'x' })
            c.onEvent({ type: 'resumed', routeDistance: 10000, waitingMs: 3000 })
            jest.advanceTimersByTime(120000)
            expect(onError).not.toHaveBeenCalled()
            c.dispose()
        })

        test('context lost: the view is re-created once, the second time ends the ride', async () => {
            const onReload = jest.fn()
            const c = await ride({ onReload })
            cmds = []
            c.onEvent({ type: 'error', code: 'context-lost', message: 'lost' } as any)
            expect(onWarning).toHaveBeenCalledWith('Reloading the 3D world ...')
            expect(onReload).toHaveBeenCalledTimes(1)
            expect(onError).not.toHaveBeenCalled()

            c.onEvent({ type: 'mounted' })
            expect(cmds[0]).toMatchObject({ type: 'init' })

            c.onEvent({ type: 'error', code: 'context-lost', message: 'again' } as any)
            expect(onReload).toHaveBeenCalledTimes(1)
            expect(onError).toHaveBeenCalledWith('context-lost', 'again')
            c.dispose()
        })

        test('other renderer errors end the ride', async () => {
            const c = await ride({ onReload: jest.fn() })
            c.onEvent({ type: 'error', code: 'renderer-error', message: 'x' } as any)
            expect(onError).toHaveBeenCalledWith('renderer-error', 'x')
            c.dispose()
        })
    })

    test('progress: loading while files arrive, preparing when all are here, never backwards, slow after 20 s', async () => {
        jest.useFakeTimers()
        try {
            let t = 0
            const progress: Array<any> = []
            cmds = []
            const c = new WorldController({
                world: { id: 'w', build: 1, baseUrl: 'file:///w/', tiers: { high: {} }, attribution: [] } as any,
                routeHash: 'h', wantedTier: 'high', start: 0, emit: x => cmds.push(x), onReady: jest.fn(), onError: jest.fn(), onWarning: jest.fn(),
                logEvent: jest.fn(), onProgress: p => progress.push(p), now: () => t,
                readFile: async (url: string) => url.endsWith('world.json') ? enc(index()) : pathBin()
            })
            await c.prepare()
            c.onEvent({ type: 'mounted' })
            const loads = () => cmds.filter(x => x.type === 'load') as any[]
            const first = loads()
            first.forEach(l => c.onEvent({ type: 'fetched', id: l.id, bytes: 1 }))
            expect(progress.at(-1)?.phase).toBe('loading')

            // everything is fetched, nothing prepared yet
            ;['n0', 'f0'].forEach(id => c.onEvent({ type: 'fetched', id, bytes: 1 }))
            expect(progress.at(-1)).toMatchObject({ phase: 'preparing', slow: false })

            t = 21000
            jest.advanceTimersByTime(21000)
            expect(progress.at(-1)).toMatchObject({ phase: 'preparing', slow: true })
            const pcts = progress.filter(p => p.phase === 'preparing').map(p => p.percent)
            expect([...pcts].sort((a, b) => a - b)).toEqual(pcts)
            c.dispose()
        }
        finally {
            jest.useRealTimers()
        }
    })

    describe('circuit', () => {
        const LAP = 1132
        const ring = () => ({
            ...index(), build: 7, coverage: { from: 0, to: LAP }, route: { distance: LAP, hash: 'h' }, path: { url: 'path.bin', step: 2, count: 3 },
            tiers: { high: { chunks: [0, 1].map(i => ({ ...chunk(i), from: i * 566, to: (i + 1) * 566, load: [[0, LAP + 2]] })) } }
        })
        const closed = [0, 0, 0, 5, 566, 100, 0, 7, LAP, 0, 0, 5]
        const open = [0, 0, 0, 5, 566, 100, 0, 7, LAP, 20, 0, 5]
        let readFile: jest.Mock

        const createRing = async (opts: { start?: number, line?: Array<number>, loop?: boolean, baseUrl?: string } = {}) => {
            cmds = []
            onReady = jest.fn(); onError = jest.fn(); onWarning = jest.fn(); logEvent = jest.fn()
            readFile = jest.fn(async (url: string) => url.includes('world.json') ? enc(ring()) : new Float32Array(opts.line ?? closed).buffer)
            const c = new WorldController({
                world: { id: 'w', build: 1, baseUrl: opts.baseUrl ?? 'https://h/w/', tiers: { high: {} }, attribution: [] } as any,
                routeHash: 'h', wantedTier: 'high', start: opts.start ?? 0, loop: opts.loop ?? true, emit: x => cmds.push(x), onReady, onError, onWarning, logEvent, readFile
            })
            await c.prepare()
            c.onEvent({ type: 'mounted' })
            return c
        }

        test('the view is told that it is a circuit, and the build of the package (not the one of the route details)', async () => {
            await createRing()
            expect(cmds[0]).toMatchObject({ type: 'init', loop: true, build: 7 })
            expect(readFile.mock.calls).toEqual([['https://h/w/world.json', { noCache: true }], ['https://h/w/path.bin?b=7']])
        })

        test('the ride starts, and nothing limits the view once the lap is loaded', async () => {
            const c = await createRing()
            answer(c)
            expect(onReady).toHaveBeenCalledTimes(1)
            expect(cmds.filter(x => x.type === 'limit').at(-1)).toEqual({ type: 'limit', routeDistance: undefined })
        })

        test('laps: the view gets the distance within the lap, the ride does not end, the join is no jump', async () => {
            const c = await createRing()
            answer(c)
            c.onEvent({ type: 'playback', routeDistance: 1125, speed: 8 })
            cmds = []
            c.onRiderUpdate(1130, 8, 1130)
            c.onEvent({ type: 'playback', routeDistance: 1131, speed: 8 })
            c.onRiderUpdate(1133, 8, 1)
            c.onEvent({ type: 'playback', routeDistance: 2, speed: 8 })
            c.onRiderUpdate(1141, 8, 9)
            expect(new Set(cmds.map(x => x.type))).toEqual(new Set(['speed']))      // no seek, load, free, init or visible
            c.onRiderUpdate(5 * LAP + 9, 8)                                         // lap 6, only the total distance is known
            expect(cmds.some(x => x.type === 'seek')).toBe(false)
            expect(onError).not.toHaveBeenCalled()
            expect(onReady).toHaveBeenCalledTimes(1)
        })

        test('ridden only once, or the line is not closed: the end of the world ends the ride', async () => {
            for (const opts of [{ loop: false }, { line: open }]) {
                const c = await createRing(opts)
                answer(c)
                expect((cmds[0] as any).loop).toBeUndefined()
                c.onRiderUpdate(LAP + 20, 8)
                expect(onError).toHaveBeenCalledWith('out-of-coverage', expect.any(String))
            }
        })
    })
})
