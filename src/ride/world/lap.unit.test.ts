import { lapDifference, wrapLap } from './lap'

describe('laps', () => {
    test.each([[0, 0], [1131, 1131], [1132, 0], [2265, 1], [-1, 1131]])('position %d is %d within the lap', (s, expected) => {
        expect(wrapLap(s, 1132)).toBe(expected)
    })
    test.each([[1131, 1, 2], [1, 1131, -2], [100, 150, 50], [150, 100, -50], [0, 1132, 0]])('from %d to %d: %d', (from, to, expected) => {
        expect(lapDifference(from, to, 1132)).toBe(expected)
    })
})
