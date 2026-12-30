import { readIndex, checkRouteHash, pickTier, tiersOf, WorldError } from './reader'
import { decodeRideLine } from './rideline'

const enc = (o: object) => new TextEncoder().encode(JSON.stringify(o))

describe('orw reader', () => {
    const base = {
        format: 'orw', formatVersion: '0.1', id: 'w', build: 1,
        coverage: { from: 0, to: 100 }, route: { distance: 100, hash: 'abc' },
        path: { url: 'path.bin', step: 2, count: 3 },
        tiers: { mid: { chunks: [] }, low: { chunks: [] } }
    }

    test('reads UTF-8 text on platforms without TextDecoder', () => {
        const bytes = enc({ ...base, title: { en: 'Édimbourg: Arthur’s Seat – 山' } })
        const decoder = globalThis.TextDecoder
        try {
            ;(globalThis as any).TextDecoder = undefined
            expect((readIndex(bytes) as any).title.en).toBe('Édimbourg: Arthur’s Seat – 山')
        }
        finally {
            globalThis.TextDecoder = decoder
        }
    })

    test('reads a valid index from bytes and from a string', () => {
        expect(readIndex(enc(base)).id).toBe('w')
        expect(readIndex(JSON.stringify(base)).build).toBe(1)
    })

    test('refuses an unknown 0.x version', () => {
        expect(() => readIndex(enc({ ...base, formatVersion: '0.2' }))).toThrow(expect.objectContaining({ code: 'format-version' }))
    })

    test('refuses something that is not an ORW index', () => {
        expect(() => readIndex('{"a":1}')).toThrow(WorldError)
        expect(() => readIndex('nonsense')).toThrow(WorldError)
    })

    test('route hash: equal passes, different fails, unknown passes', () => {
        const index = readIndex(enc(base))
        expect(() => checkRouteHash(index, 'abc')).not.toThrow()
        expect(() => checkRouteHash(index, undefined)).not.toThrow()
        expect(() => checkRouteHash(index, 'xyz')).toThrow(expect.objectContaining({ code: 'hash-mismatch' }))
    })

    test('tier: the one asked for, else the next lower, else a higher one', () => {
        expect(pickTier(['mid', 'low'], 'mid')).toBe('mid')
        expect(pickTier(['mid', 'low'], 'high')).toBe('mid')
        expect(pickTier(['high'], 'low')).toBe('high')
        expect(() => pickTier([], 'high')).toThrow(WorldError)
        expect(tiersOf({ low: {}, high: {} })).toEqual(['high', 'low'])
    })
})

describe('ride line', () => {
    test('decodes and validates the size', () => {
        const f = new Float32Array([0, 0, 0, 0, 2, 2, 0, 1, 4, 2, 2, 5])
        const line = decodeRideLine(f.buffer, { count: 3 })
        expect(line).toMatchObject({ from: 0, to: 4, count: 3 })
        expect(() => decodeRideLine(new ArrayBuffer(10), { count: 3 })).toThrow(WorldError)
    })
})
