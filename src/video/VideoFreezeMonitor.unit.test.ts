import { VideoFreezeMonitor } from './VideoFreezeMonitor'
import { FreezeMonitorState } from './types'

describe('VideoFreezeMonitor', () => {
    let log: jest.Mock
    let state: FreezeMonitorState
    let monitor: VideoFreezeMonitor
    let time: number

    const events = (message: string) => log.mock.calls.map(c => c[0]).filter(e => e.message === message)

    // the player reports 4 times per second
    const play = (seconds: number, rate = 1) => {
        for (let i = 0; i < seconds * 4; i++) {
            jest.advanceTimersByTime(250)
            time += 0.25 * rate
            monitor.onProgress(time)
        }
    }

    beforeEach(() => {
        jest.useFakeTimers()
        time = 0
        log = jest.fn()
        state = { expectedPlaying: true, videoSource: 'local' }
        monitor = new VideoFreezeMonitor(log, () => state)
        monitor.start()
        monitor.onProgress(time)
    })

    afterEach(() => {
        monitor.finish()
        jest.useRealTimers()
    })

    test('playback without freeze', () => {
        play(10)
        monitor.finish()
        expect(events('video freeze')).toHaveLength(0)
        expect(events('video session summary')[0]).toMatchObject({ playingMs: 10000, frozenMs: 0, freezeCount: 0, freezesUnrecovered: 0, videoSource: 'local' })
    })

    test('the summary carries the rate control figures of the sync', () => {
        state.measuredRateMax = 1.2345
        state.forwardsSuppressed = 3
        play(10)
        monitor.finish()
        expect(events('video session summary')[0]).toMatchObject({ measuredRateMax: 1.23, forwardsSuppressed: 3 })
    })

    test('freeze is detected also without any player or rider updates', () => {
        play(5)
        monitor.onRateRequest(3)
        jest.advanceTimersByTime(10000)
        expect(events('video freeze')).toEqual([expect.objectContaining({ freezeNo: 1, trigger: 'rate-change' })])
    })

    test('the freeze tells if the window was hidden', () => {
        state.windowHidden = true
        play(5)
        jest.advanceTimersByTime(10000)
        expect(events('video freeze')).toEqual([expect.objectContaining({ windowHidden: true })])
    })

    describe('when the app itself was stalled', () => {

        // the timer and the player reports are delivered by the same event loop: if it is blocked,
        // everything arrives late together, which says nothing about the video
        const stall = (ms: number) => {
            jest.setSystemTime(Date.now() + ms)
            time += ms / 1000
        }

        test('late reports of a video that kept playing are no freeze', () => {
            play(5)
            stall(3200)
            monitor.onProgress(time)
            play(5)
            monitor.finish()

            expect(events('video freeze')).toHaveLength(0)
            expect(events('video freeze end')).toHaveLength(0)
            expect(events('video session summary')[0]).toMatchObject({ freezeCount: 0, frozenMs: 0 })
        })

        test('a freeze after the stall is still detected', () => {
            play(5)
            stall(3200)
            monitor.onProgress(time)
            jest.advanceTimersByTime(10000)

            expect(events('video freeze')).toHaveLength(1)
        })
    })

    test('the position jumps of seeks do not end a freeze', () => {
        play(5)
        jest.advanceTimersByTime(4000)

        monitor.onForward(time + 4)
        monitor.onProgress(time + 3.98)     // never confirmed, and a frame early
        jest.advanceTimersByTime(3000)
        monitor.onForward(time + 8)
        monitor.onProgress(time + 8)
        jest.advanceTimersByTime(3000)

        expect(events('video freeze')).toHaveLength(1)
        expect(events('video freeze end')).toHaveLength(0)
    })

    test('a small blip does not end a freeze', () => {
        play(5)
        jest.advanceTimersByTime(10000)
        monitor.onProgress(time + 0.2)
        expect(events('video freeze end')).toHaveLength(0)
    })

    test('freeze ends once the video plays again', () => {
        play(5)
        jest.advanceTimersByTime(10000)
        play(3)
        monitor.finish()
        expect(events('video freeze end')).toEqual([expect.objectContaining({ recovered: 1, recoveredBy: 'none' })])
        const summary = events('video session summary')[0]
        expect(summary.frozenMs).toBeGreaterThanOrEqual(10000)
        expect(summary.frozenMs).toBeLessThanOrEqual(12000)
        expect(summary.freezesUnrecovered).toBe(0)
    })

    test('an open freeze survives pause and resume and is reported as unrecovered', () => {
        play(5)
        jest.advanceTimersByTime(5000)
        monitor.suspend()
        jest.advanceTimersByTime(60000)
        monitor.start()
        jest.advanceTimersByTime(5000)
        monitor.finish()
        expect(events('video freeze')).toHaveLength(1)
        expect(events('video freeze end')[0]).toMatchObject({ recovered: 0, recoveredBy: 'session-end', freezeMs: 10000 })
        expect(events('video session summary')[0]).toMatchObject({ playingMs: 15000, freezesUnrecovered: 1 })
    })

    test('no freeze while the video is not expected to play', () => {
        play(5)
        state.expectedPlaying = false
        jest.advanceTimersByTime(20000)
        expect(events('video freeze')).toHaveLength(0)
    })

    test('a completed seek is no progress', () => {
        play(5)
        jest.advanceTimersByTime(5000)
        monitor.onSeek()
        monitor.onProgress(time + 100)
        expect(events('video freeze end')).toHaveLength(0)
    })

    test('summary is logged only once', () => {
        play(5)
        monitor.finish()
        monitor.finish()
        expect(events('video session summary')).toHaveLength(1)
    })

    test('no summary for a video that never played', () => {
        monitor.finish()
        expect(events('video session summary')).toHaveLength(0)
    })
})
