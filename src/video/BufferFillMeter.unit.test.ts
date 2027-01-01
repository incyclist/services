import { BufferFillMeter } from './BufferFillMeter'

describe('BufferFillMeter', () => {
    let meter: BufferFillMeter
    let onResult: jest.Mock

    beforeEach(() => {
        jest.useFakeTimers()
        onResult = jest.fn()
        meter = new BufferFillMeter(onResult)
    })
    afterEach(() => { jest.useRealTimers() })

    /** plays with 1x, while the buffer is filled with the given rate, until it contains maxBuffer seconds */
    const play = (props: { seconds: number, rate: number, maxBuffer?: number, start?: number, buffered?: number, step?: number, idleWhenFull?: boolean, interval?: number, speed?: number }) => {
        const { seconds, rate, maxBuffer = 50, start = 0, buffered = 0.5, step = 0, idleWhenFull = false, interval = 250, speed = 1 } = props
        let end = start + buffered
        for (let ms = 0; ms <= seconds * 1000 && !onResult.mock.calls.length; ms += interval) {
            const time = start + speed * ms / 1000
            const reported = step ? Math.max(time, Math.floor(end / step) * step) : end
            const isFull = end - time >= maxBuffer
            let networkState: number | undefined
            if (idleWhenFull)
                networkState = isFull ? 1 : 2
            meter.onProgress(time, reported - time, networkState)
            jest.advanceTimersByTime(interval)
            end = Math.min(end + rate * interval / 1000, time + speed * interval / 1000 + maxBuffer)
        }
    }
    const result = () => onResult.mock.calls[0]?.[0]

    test('real ride on an Android tablet', () => {
        // ms, position, buffer
        const reports = [[3172, 0, 4.1], [3982, 0.5, 10.6], [5183, 1.08, 19.2], [6251, 1.68, 26.8], [7264, 2.34, 33.2], [8775, 3.44, 44.4],
            [9875, 4.27, 50], [10999, 5.1, 50.7], [12124, 5.97, 50.6], [13488, 7.22, 50.1], [14398, 8.09, 50.7], [15646, 9.01, 50.5]]
        reports.forEach(([ms, time, buffered], i) => {
            jest.advanceTimersByTime(i ? ms - reports[i - 1][0] : 0)
            meter.onProgress(time, buffered)
        })
        expect(onResult).toHaveBeenCalledTimes(1)
        expect(result().rate).toBeCloseTo(7.67, 1)
        expect(result().isMinimum).toBe(false)
        expect(result().seconds).toBeCloseTo(4.8, 1)
    })

    test('the player tells that the buffer is full', () => {
        play({ seconds: 30, rate: 6, maxBuffer: 30, idleWhenFull: true })
        expect(result().rate).toBeCloseTo(6, 0)
    })

    test('the player does not tell that the buffer is full', () => {
        play({ seconds: 30, rate: 6, maxBuffer: 30 })
        expect(result().rate).toBeGreaterThan(5)
        expect(result().rate).toBeLessThan(6.5)
    })

    test('the buffer is filled while the video is paused', () => {
        play({ seconds: 30, rate: 6, maxBuffer: 30, speed: 0 })
        expect(result().rate).toBeCloseTo(6, 0)
    })

    test('a slow connection is measured for 15s', () => {
        play({ seconds: 30, rate: 1.3 })
        expect(result().rate).toBeCloseTo(1.3, 1)
        expect(result().seconds).toBeGreaterThan(14)
    })

    test('the player reports its buffer in large steps', () => {
        play({ seconds: 40, rate: 2, step: 5 })
        expect(result().rate).toBeCloseTo(2, 0)
    })

    test('the rate is a minimum, if the buffer was full before the first report', () => {
        play({ seconds: 30, rate: 10, buffered: 50 })
        expect(result()).toMatchObject({ isMinimum: true, bufferedAhead: 50 })
        expect(result().rate).toBeCloseTo(1, 1)
    })

    test('the rate is a minimum, if the player only loads a few seconds ahead', () => {
        play({ seconds: 30, rate: 10, maxBuffer: 2.6 })
        expect(result()).toMatchObject({ isMinimum: true })
    })

    test('the rate is no minimum, if the player has to wait for data', () => {
        play({ seconds: 30, rate: 1, buffered: 0.2 })
        expect(result()).toMatchObject({ isMinimum: false })
    })

    test('has no rate, if the buffer was full and the video is paused', () => {
        play({ seconds: 30, rate: 10, buffered: 50, speed: 0 })
        expect(result()).toEqual({ bufferedAhead: 50 })
    })

    test('a connection that is slower than the video is measured, although there is some buffer', () => {
        play({ seconds: 30, rate: 0.7, buffered: 25 })
        expect(result().rate).toBeCloseTo(0.7, 1)
        expect(result().isMinimum).toBe(false)
    })

    test('has no rate, if the player tells at once that the buffer is full', () => {
        meter.onProgress(0, 12, 1)
        expect(result()).toEqual({ bufferedAhead: 12 })
    })

    test('starts again after a change of the position', () => {
        play({ seconds: 2, rate: 6, maxBuffer: 30 })
        play({ seconds: 30, rate: 3, maxBuffer: 30, start: 500 })
        expect(result().rate).toBeCloseTo(3, 0)
    })

    test('starts again after a time without reports', () => {
        play({ seconds: 2, rate: 3, maxBuffer: 50 })
        jest.advanceTimersByTime(20000)
        play({ seconds: 30, rate: 3, maxBuffer: 50, start: 2, buffered: 10 })
        expect(result().rate).toBeCloseTo(3, 0)
    })

    test('ignores reports without a buffer', () => {
        meter.onProgress(0, undefined)
        meter.onProgress(0, 0)
        jest.advanceTimersByTime(20000)
        meter.onProgress(1, 0)
        expect(onResult).not.toHaveBeenCalled()
    })

    test('reports the result only once', () => {
        play({ seconds: 20, rate: 1.3 })
        jest.advanceTimersByTime(1000)
        meter.onProgress(25, 10, 1)
        expect(onResult).toHaveBeenCalledTimes(1)
    })
})
