/** position within the lap: 0 <= result < lap */
export const wrapLap = (s: number, lap: number): number => ((s % lap) + lap) % lap

/** the way from `from` to `to` in a circuit, the short way round: > 0 forward, < 0 back */
export const lapDifference = (from: number, to: number, lap: number): number => {
    const d = wrapLap(to - from, lap)
    return d > lap / 2 ? d - lap : d
}
