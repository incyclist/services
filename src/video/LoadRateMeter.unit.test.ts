import { LoadRateMeter } from './LoadRateMeter'

describe('LoadRateMeter', () => {
    let meter: LoadRateMeter

    beforeEach(() => {
        jest.useFakeTimers()
        meter = new LoadRateMeter()
    })

    afterEach(() => { jest.useRealTimers() })

    const load = (seconds: number, perSecond: number, from = 0, position?: (i: number) => number) => {
        for (let i = 1; i <= seconds; i++) {
            jest.advanceTimersByTime(1000)
            const pos = position?.(i)
            meter.update(from + i * perSecond - (pos ?? 0), pos)
        }
    }

    test('measures the seconds of video loaded per second', () => {
        meter.update(0)
        load(5, 0.7)

        expect(meter.getRate()).toBeCloseTo(0.7)
    })

    test('takes the playback position into account', () => {
        meter.update(5, 0)
        load(5, 1.5, 5, i => i)

        expect(meter.getRate()).toBeCloseTo(1.5)
    })

    test('has no rate before it has measured long enough', () => {
        meter.update(0)
        load(3, 0.5)

        expect(meter.getRate()).toBeUndefined()
    })

    test('counts the time without any report as time in which nothing arrived', () => {
        meter.update(2)
        jest.advanceTimersByTime(5000)

        expect(meter.getRate()).toBe(0)
    })

    test('has no rate while enough is buffered, as the player stops loading then', () => {
        meter.update(30)
        jest.advanceTimersByTime(5000)
        meter.update(30)
        jest.advanceTimersByTime(5000)

        expect(meter.getRate()).toBeUndefined()
    })

    test('starts again after a seek', () => {
        meter.update(0, 0)
        load(5, 0.5, 0, () => 0)
        meter.update(1, 300)

        expect(meter.getRate()).toBeUndefined()
    })
})
