import { LocalRateLimit } from './LocalRateLimit'

describe('LocalRateLimit', () => {
    const MINUTE = 60000
    let limit: LocalRateLimit
    let log: jest.Mock

    beforeEach(() => {
        jest.useFakeTimers()
        log = jest.fn()
        limit = new LocalRateLimit(log)
    })
    afterEach(() => { jest.useRealTimers() })

    const stall = (rate: number, afterMs = 30000) => {
        jest.advanceTimersByTime(afterMs)
        limit.onStalled(rate)
    }
    const play = (minutes: number) => {
        for (let i = 0; i < minutes * 60; i++) {
            jest.advanceTimersByTime(1000)
            limit.onPlaying()
        }
    }

    test('a single stall does not limit the rate', () => {
        stall(1.5)
        play(6)
        stall(1.5)
        expect(limit.get()).toBeUndefined()
        expect(log).not.toHaveBeenCalled()
    })

    test('a repeated stall limits the rate to less than the video got stuck with', () => {
        stall(1.6)
        stall(1.5)
        expect(limit.get()).toBeCloseTo(1.35)
        expect(log).toHaveBeenCalledWith({ message: 'video rate limit lowered', limit: 1.35, rate: 1.5 })
    })

    test('every further stall lowers the limit, but not below normal speed', () => {
        stall(1.5)
        stall(1.5)
        stall(1.35)
        expect(limit.get()).toBeCloseTo(1.215)
        for (let i = 0; i < 5; i++)
            stall(1.1)
        expect(limit.get()).toBe(1)
    })

    test('a stall at a rate above the limit does not raise it', () => {
        stall(1.5)
        stall(1.5)
        stall(3)
        expect(limit.get()).toBeCloseTo(1.215)
    })

    test('stalls at normal speed or below are ignored', () => {
        stall(1)
        stall(0.8)
        stall(0)
        expect(limit.get()).toBeUndefined()
    })

    test('is raised slowly while the video keeps playing', () => {
        stall(1.5)
        stall(1.5)
        play(1.9)
        expect(limit.get()).toBeCloseTo(1.35)
        play(0.2)
        expect(limit.get()).toBeCloseTo(1.4175)
        play(10)
        expect(limit.get()).toBeCloseTo(1.35 * 1.05 ** 6)
    })

    test('once limited, a stall lowers the limit again, however long ago the last one was', () => {
        stall(1.5)
        stall(1.5)
        play(10)
        const before = limit.get()
        stall(before)
        expect(limit.get()).toBeCloseTo(before * 0.9)
    })

    test('a long break does not raise the limit by more than one step', () => {
        stall(1.5)
        stall(1.5)
        jest.advanceTimersByTime(60 * MINUTE)
        limit.onPlaying()
        limit.onPlaying()
        expect(limit.get()).toBeCloseTo(1.4175)
    })
})
