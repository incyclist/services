import { VideoDeliveryMeter } from './VideoDeliveryMeter'

describe('VideoDeliveryMeter', () => {
    let log: jest.Mock
    let meter: VideoDeliveryMeter

    const waitingAfter = (seconds: number, videoTime: number) => {
        jest.advanceTimersByTime(seconds * 1000)
        meter.onWaiting(videoTime, 1.5)
    }

    beforeEach(() => {
        jest.useFakeTimers()
        log = jest.fn()
        meter = new VideoDeliveryMeter(log)
    })
    afterEach(() => { jest.useRealTimers() })

    test('measures the video played between two waits', () => {
        waitingAfter(0, 100)
        waitingAfter(10, 108)

        expect(meter.getResult()).toEqual({ deliveryRate: 0.8, deliverySeconds: 10 })
        expect(log).toHaveBeenCalledWith({ message: 'video delivery rate', deliveryRate: 0.8, measuredSeconds: 10, requestedRate: 1.5 })
    })

    test('has no result before the player waited twice', () => {
        waitingAfter(0, 100)
        expect(meter.getResult()).toEqual({})
    })

    test('counts waits which follow each other closely as one', () => {
        waitingAfter(0, 100)
        waitingAfter(1, 100.5)
        waitingAfter(9, 108)

        expect(meter.getResult()).toEqual({ deliveryRate: 0.8, deliverySeconds: 10 })
    })

    test('logs at most every 30s, with what was measured since the last log', () => {
        waitingAfter(0, 0)
        waitingAfter(10, 8)
        waitingAfter(20, 18)
        expect(log).toHaveBeenCalledTimes(1)

        waitingAfter(20, 28)
        expect(log).toHaveBeenLastCalledWith(expect.objectContaining({ deliveryRate: 0.5, measuredSeconds: 40 }))
    })

    test('ignores a long time without waiting, as a full buffer stops the download', () => {
        waitingAfter(0, 0)
        waitingAfter(120, 100)
        expect(meter.getResult()).toEqual({})
    })

    test('does not measure across a seek or pause', () => {
        waitingAfter(0, 100)
        meter.interrupt()
        waitingAfter(10, 500)
        expect(meter.getResult()).toEqual({})
    })

    describe('recent rate', () => {
        test('is unknown before the first measurement', () => {
            expect(meter.getRecentRate()).toBeUndefined()
        })

        test('averages the latest measurements over 30s', () => {
            waitingAfter(0, 0)
            waitingAfter(20, 40)        // 2.0, too old to be needed
            waitingAfter(20, 50)        // 0.5
            waitingAfter(10, 60)        // 1.0
            expect(meter.getRecentRate()).toBeCloseTo(20 / 30)
        })

        test('forgets measurements after two minutes', () => {
            waitingAfter(0, 0)
            waitingAfter(10, 8)
            expect(meter.getRecentRate()).toBeCloseTo(0.8)
            jest.advanceTimersByTime(121000)
            expect(meter.getRecentRate()).toBeUndefined()
        })

        test('is kept after a seek', () => {
            waitingAfter(0, 0)
            waitingAfter(10, 8)
            meter.interrupt()
            expect(meter.getRecentRate()).toBeCloseTo(0.8)
        })
    })

    test('ignores a video which jumped back', () => {
        waitingAfter(0, 100)
        waitingAfter(10, 5)
        expect(meter.getResult()).toEqual({})
    })
})
