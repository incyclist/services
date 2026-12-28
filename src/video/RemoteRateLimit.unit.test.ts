import { RemoteRateLimit } from './RemoteRateLimit'

describe('RemoteRateLimit', () => {
    let delivered: number | undefined
    let limit: RemoteRateLimit

    const after = (seconds: number) => jest.advanceTimersByTime(seconds * 1000)
    const play = (seconds: number, buffer: number | undefined, knowsReadyState = true) => {
        for (let i = 0; i < seconds; i++) {
            after(1)
            limit.onPlaying(buffer, knowsReadyState)
        }
    }

    beforeEach(() => {
        jest.useFakeTimers()
        delivered = undefined
        limit = new RemoteRateLimit({ getRecentRate: () => delivered } as any)
    })
    afterEach(() => { jest.useRealTimers() })

    test('does not limit before the player had to wait', () => {
        expect(limit.isActive()).toBe(false)
        expect(limit.getLimit(0)).toBe(4)
    })

    test('is normal speed until the delivered speed is known', () => {
        limit.onWaiting()
        expect(limit.isActive()).toBe(true)
        expect(limit.getLimit(0)).toBe(1)
    })

    test.each([[1.2, 1.08], [0.9, 0.81], [0.5, 0.7], [10, 4]])('stays below the delivered speed of %s', (speed, expected) => {
        delivered = speed
        limit.onWaiting()
        expect(limit.getLimit(0)).toBeCloseTo(expected)
    })

    test('allows more with a larger buffer', () => {
        delivered = 1
        limit.onWaiting()
        expect(limit.getLimit(5)).toBeCloseTo(0.9)
        expect(limit.getLimit(35)).toBeCloseTo(1.4)
        expect(limit.getLimit(undefined)).toBeCloseTo(0.9)
        expect(limit.getLimit(1000)).toBe(4)
    })

    test('waiting events which follow each other closely count once', () => {
        delivered = 1
        limit.onWaiting()
        after(1)
        delivered = 2
        limit.onWaiting()
        expect(limit.getLimit(0)).toBeCloseTo(0.9)
    })

    test('a stall right after waiting tells nothing new', () => {
        delivered = 1.3
        limit.onWaiting()
        after(3)
        limit.onStalled()
        expect(limit.getLimit(0)).toBeCloseTo(1.17)
    })

    test('a stall without waiting limits to normal speed', () => {
        limit.onStalled()
        expect(limit.getLimit(0)).toBe(1)
    })

    test('ends, once the buffer stayed well filled', () => {
        limit.onWaiting()
        play(10, 40)
        expect(limit.getLimit(0)).toBeCloseTo(1.5)
        play(60, 40)
        expect(limit.isActive()).toBe(false)
    })

    test('is not raised with a small buffer', () => {
        limit.onWaiting()
        play(120, 10)
        expect(limit.getLimit(0)).toBe(1)
    })

    describe('player which might report an empty buffer although it has data', () => {
        test('gets more in small steps, 30s after the last stop', () => {
            limit.onWaiting()
            play(30, 0, false)
            expect(limit.getLimit(0)).toBe(1)
            play(11, 0, false)
            expect(limit.getLimit(0)).toBeCloseTo(1.1)
        })

        test('has to play longer without a stop, if that was too much', () => {
            limit.onWaiting()
            play(35, 0, false)
            limit.onWaiting()
            play(60, 0, false)
            expect(limit.getLimit(0)).toBe(1)
            play(1, 0, false)
            expect(limit.getLimit(0)).toBeCloseTo(1.05)
        })

        test('does not have to play longer, if the stop was caused by a seek', () => {
            limit.onWaiting()
            play(35, 0, false)
            limit.onSeek()
            limit.onWaiting()
            play(31, 0, false)
            expect(limit.getLimit(0)).toBeCloseTo(1.05)
        })
    })
})
