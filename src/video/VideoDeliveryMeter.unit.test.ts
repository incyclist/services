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
        expect(log).toHaveBeenCalledWith({ message: 'video delivery rate', phase: 'waiting', deliveryRate: 0.8, measuredSeconds: 10, requestedRate: 1.5 })
    })

    test('logs the speed of the connection, if the bitrate of the video is known', () => {
        meter = new VideoDeliveryMeter(log, () => 14)
        waitingAfter(0, 100)
        waitingAfter(10, 103)

        expect(log).toHaveBeenCalledWith(expect.objectContaining({ deliveryRate: 0.3, connectionSpeed: 4.2 }))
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

    test('does not count a part that was loaded before as delivered', () => {
        // 0.5s per second are downloaded. After 15s, the buffer reaches a part of the previous lap
        for (let i = 0; i <= 30; i++) {
            jest.advanceTimersByTime(1000)
            meter.onProgress(0, 10 + i * 0.5 + (i > 15 ? 2000 : 0), 2)
            expect(meter.getCurrent()?.rate ?? 0).toBeLessThan(0.7)
        }
        expect(meter.getCurrent()?.rate).toBeCloseTo(0.5)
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

    describe('current speed', () => {
        const LOADING = 2
        const IDLE = 1

        // the end of the buffer moves on with the given speed, reported in steps (as some players do)
        let time: number, end: number
        const download = (seconds: number, speed: number, { step = 0, networkState = LOADING as number | undefined } = {}) => {
            for (let i = 0; i < seconds * 4; i++) {
                jest.advanceTimersByTime(250)
                time += 0.1
                end += speed / 4
                const reported = step ? Math.floor(end / step) * step : end
                meter.onProgress(time, Math.max(0, reported - time), networkState)
            }
        }
        beforeEach(() => { time = 0; end = 5 })

        test('is measured while the player downloads', () => {
            download(12, 0.8)
            expect(meter.getCurrent()?.rate).toBeCloseTo(0.8, 1)
        })

        test('is not known during the first seconds', () => {
            download(5, 0.8)
            expect(meter.getCurrent()).toBeUndefined()
        })

        test('follows a change within about 10s', () => {
            download(20, 0.6)
            download(11, 2)
            expect(meter.getCurrent()?.rate).toBeCloseTo(2, 1)
        })

        test('drops, if nothing arrives anymore', () => {
            download(20, 1)
            download(20, 0)
            expect(meter.getCurrent()?.rate).toBeLessThan(0.5)
        })

        test('is not known with a full buffer', () => {
            download(20, 1)
            download(1, 0, { networkState: IDLE })
            expect(meter.getCurrent()).toBeUndefined()
        })

        test('is not known after a seek or if the video starts again', () => {
            download(20, 1)
            meter.interrupt()
            expect(meter.getCurrent()).toBeUndefined()

            download(20, 1)
            time = end = 0
            download(1, 1)
            expect(meter.getCurrent()).toBeUndefined()
        })

        test('tells how precise it is', () => {
            download(60, 1, { step: 12, networkState: undefined })
            expect(meter.getCurrent()?.resolution).toBeCloseTo(12)
            expect(meter.getCurrent()?.rate).toBeCloseTo(1, 0)
        })
    })

    test('ignores a video which jumped back', () => {
        waitingAfter(0, 100)
        waitingAfter(10, 5)
        expect(meter.getResult()).toEqual({})
    })
})
