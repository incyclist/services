import { RemoteRateLimit } from './RemoteRateLimit'
import { DeliveryMeasurement } from './VideoDeliveryMeter'

const LOADING = 2
const IDLE = 1

describe('RemoteRateLimit', () => {
    let delivered: number | undefined
    let current: DeliveryMeasurement | undefined
    let limit: RemoteRateLimit

    const after = (seconds: number) => jest.advanceTimersByTime(seconds * 1000)
    const play = (seconds: number, buffer: number | undefined, networkState: number | undefined = LOADING) => {
        for (let i = 0; i < seconds; i++) {
            after(1)
            limit.onProgress(buffer, networkState)
        }
    }
    const playUnknown = (seconds: number, buffer: number) => {
        for (let i = 0; i < seconds; i++) {
            after(1)
            limit.onProgress(buffer)
        }
    }
    const measured = (rate: number, props: Partial<DeliveryMeasurement> = {}) => ({ rate, age: 500, resolution: 0.5, ...props })

    beforeEach(() => {
        jest.useFakeTimers()
        delivered = undefined
        current = undefined
        limit = new RemoteRateLimit({ getRecentRate: () => delivered, getCurrent: () => current } as any)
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

    test.each([[1.2, 1.08], [0.9, 0.81], [0.3, 0.5], [10, 4]])('stays below the delivered speed of %s', (speed, expected) => {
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

    test('does not limit before the player had to wait, even if the connection seems to be slow', () => {
        current = measured(0.3)
        play(60, 1)
        expect(limit.isActive()).toBe(false)
    })

    test('uses the current speed on a stop, if it is known precisely', () => {
        delivered = 1.5
        current = measured(1)
        limit.onWaiting()
        expect(limit.getLimit(0)).toBeCloseTo(0.9)
    })

    test.each([
        ['outdated', { age: 6000 }],
        ['too coarse', { resolution: 36 }]
    ])('uses the speed between the stops, if the current one is %s', (_, props) => {
        delivered = 1.5
        current = measured(1, props)
        limit.onWaiting()
        expect(limit.getLimit(0)).toBeCloseTo(1.35)
    })

    test('follows the current speed up and down', () => {
        limit.onWaiting()
        current = measured(2)
        play(1, 3)
        expect(limit.getLimit(0)).toBeCloseTo(1.8)
        current = measured(0.8)
        play(1, 3)
        expect(limit.getLimit(0)).toBeCloseTo(0.72)
    })

    test('is not lowered by a measurement that is too coarse', () => {
        limit.onWaiting()
        current = measured(0.6, { resolution: 36 })
        play(1, 10)
        expect(limit.getLimit(0)).toBe(1)
    })

    test.each([['reported by the player', IDLE], ['assumed from its size', undefined]])('is raised with a full buffer (%s), until it ends', (_, networkState) => {
        limit.onWaiting()
        current = measured(0.6)
        const run = (seconds: number) => networkState ? play(seconds, 25, networkState) : playUnknown(seconds, 25)
        run(5)
        expect(limit.getLimit(0)).toBeCloseTo(1.5)
        run(30)
        expect(limit.isActive()).toBe(false)
    })

    test('is not raised with a small buffer', () => {
        limit.onWaiting()
        play(120, 10)
        expect(limit.getLimit(0)).toBe(1)
    })

    describe('player that has to wait although it reports a large buffer', () => {
        // position, and end of the buffer as reported by the player
        const report = (time: number, end: number, networkState = LOADING) => limit.onProgress(end - time, networkState, time)
        const waiting = (time: number, end: number) => limit.onWaiting(time, end - time)

        beforeEach(() => {
            delivered = 0.7
            waiting(200, 700)
        })

        test('is limited to the delivered speed', () => {
            expect(limit.getLimit(500)).toBeCloseTo(0.63)
            report(201, 700)
            expect(limit.getLimit(499)).toBeCloseTo(0.63)
        })

        test('is trusted again when its buffer grows', () => {
            report(201, 700)
            report(202, 701)
            expect(limit.getLimit(35)).toBeCloseTo(0.63 + 0.5)
        })

        test('is still not trusted after a new lap', () => {
            report(1, 600)
            expect(limit.getLimit(599)).toBeCloseTo(0.63)
            report(2, 601)
            expect(limit.getLimit(35)).toBeCloseTo(0.63 + 0.5)
        })

        test('is trusted, if it is a player without network state (mobile)', () => {
            limit.onProgress(499, undefined, 201)
            expect(limit.getLimit(35)).toBeGreaterThan(1)
        })

        test('carefully gets more, if it does not have to wait anymore', () => {
            for (let i = 1; i <= 36; i++) {
                after(1)
                report(200 + i, 700)
            }
            expect(limit.getLimit(464)).toBeCloseTo(0.73)
        })

        test('gets more when the download pauses, as enough is loaded', () => {
            after(1)
            report(201, 700, IDLE)
            expect(limit.getLimit(499)).toBeCloseTo(0.73)
        })
    })

    test('waiting with a small buffer does not question the buffer', () => {
        delivered = 1
        limit.onWaiting(100, 2)
        expect(limit.getLimit(35)).toBeCloseTo(1.4)
    })

    describe('player which might report an empty buffer although it has data', () => {
        test('gets more in small steps, 30s after the last stop', () => {
            limit.onWaiting()
            playUnknown(30, 0)
            expect(limit.getLimit(0)).toBe(1)
            playUnknown(6, 0)
            expect(limit.getLimit(0)).toBeCloseTo(1.1)
        })

        test('gets nothing extra while the speed is known', () => {
            limit.onWaiting()
            current = measured(1, { resolution: 6 })
            playUnknown(60, 0)
            expect(limit.getLimit(0)).toBeCloseTo(0.9)
        })

        test('has to play longer without a stop, if that was too much', () => {
            limit.onWaiting()
            playUnknown(35, 0)
            limit.onWaiting()
            playUnknown(60, 0)
            expect(limit.getLimit(0)).toBe(1)
            playUnknown(1, 0)
            expect(limit.getLimit(0)).toBeCloseTo(1.05)
        })

        test('does not have to play longer, if the stop was caused by a seek', () => {
            limit.onWaiting()
            playUnknown(35, 0)
            limit.onSeek()
            limit.onWaiting()
            playUnknown(31, 0)
            expect(limit.getLimit(0)).toBeCloseTo(1.05)
        })
    })
})
