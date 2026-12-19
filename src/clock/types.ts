export type ClockSource = 'monotonic' | 'timer'

export interface IClockService {
    /** milliseconds since the service was created (app launch), not affected by changes of the system clock */
    getElapsedMs(): number
}
