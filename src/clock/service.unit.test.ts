import { ClockService } from './service'

describe('ClockService', () => {

    let clock: ClockService

    const create = () => {
        clock = new ClockService()
        return clock
    }

    beforeEach(() => {
        jest.useFakeTimers().setSystemTime(new Date('2020-01-01'))
    })

    afterEach(() => {
        clock?.['reset']?.()
        jest.useRealTimers()
        jest.restoreAllMocks()
    })

    describe('getElapsedMs (monotonic clock)', () => {

        test('starts at 0 and follows the passing time', () => {
            create()
            expect(clock.getSource()).toBe('monotonic')
            expect(clock.getElapsedMs()).toBe(0)

            jest.advanceTimersByTime(1500)
            expect(clock.getElapsedMs()).toBe(1500)
        })

        test('ignores a system clock jump forward', () => {
            create()
            jest.advanceTimersByTime(1000)

            jest.setSystemTime(new Date('2020-01-03'))   // +2 days, without time passing
            expect(clock.getElapsedMs()).toBe(1000)

            jest.advanceTimersByTime(1000)
            expect(clock.getElapsedMs()).toBe(2000)
        })

        test('ignores a system clock jump backwards', () => {
            create()
            jest.advanceTimersByTime(1000)

            jest.setSystemTime(new Date('2019-12-25'))
            jest.advanceTimersByTime(1000)

            expect(clock.getElapsedMs()).toBe(2000)
        })

        test('does not log a jump when the monotonic clock did not start at 0', () => {
            // performance.now() counts from page load, the service was created some time later
            const origin = 28000
            const perfNow = jest.spyOn(globalThis.performance, 'now').mockReturnValue(origin)
            create()
            const logEvent = jest.spyOn(clock as any, 'logEvent').mockImplementation(() => {})

            jest.advanceTimersByTime(1000)
            perfNow.mockReturnValue(origin + 1000)

            expect(clock.getElapsedMs()).toBe(1000)
            expect(logEvent).not.toHaveBeenCalled()
        })

        test('logs a system clock jump', () => {
            create()
            const logEvent = jest.spyOn(clock as any, 'logEvent').mockImplementation(() => {})
            jest.advanceTimersByTime(1000)
            clock.getElapsedMs()
            expect(logEvent).not.toHaveBeenCalled()

            jest.setSystemTime(new Date('2020-01-03'))
            clock.getElapsedMs()

            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'system clock jump detected' }))
        })
    })

    describe('getElapsedMs (timer fallback)', () => {

        beforeEach(() => {
            jest.replaceProperty(globalThis, 'performance', undefined as unknown as Performance)
        })

        test('follows the passing time', () => {
            create()
            expect(clock.getSource()).toBe('timer')

            jest.advanceTimersByTime(3000)
            expect(clock.getElapsedMs()).toBe(3000)
        })

        test('adds 1s when the system clock jumps forward between ticks', () => {
            create()
            jest.advanceTimersByTime(2000)

            jest.setSystemTime(new Date('2020-01-03'))
            jest.advanceTimersByTime(1000)           // tick sees a delta of ~2 days
            expect(clock.getElapsedMs()).toBe(3000)

            jest.advanceTimersByTime(2000)
            expect(clock.getElapsedMs()).toBe(5000)
        })

        test('adds 1s when the system clock jumps backwards between ticks', () => {
            create()
            jest.advanceTimersByTime(2000)

            jest.setSystemTime(new Date('2019-12-25'))
            jest.advanceTimersByTime(1000)
            expect(clock.getElapsedMs()).toBe(3000)
        })

        test('does not count a jump seen when called between ticks', () => {
            create()
            jest.advanceTimersByTime(2000)

            jest.setSystemTime(new Date('2020-01-03'))
            expect(clock.getElapsedMs()).toBe(2000)
        })

        test('does not double count time when called between ticks', () => {
            create()
            jest.advanceTimersByTime(1500)
            expect(clock.getElapsedMs()).toBe(1500)

            jest.advanceTimersByTime(500)
            expect(clock.getElapsedMs()).toBe(2000)
        })
    })
})
