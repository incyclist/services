import { WorldSyncHelper } from './WorldSyncHelper'

describe('WorldSyncHelper', () => {
    let h: WorldSyncHelper
    beforeEach(() => { h = new WorldSyncHelper() })

    test('first update places the view', () => {
        expect(h.onRiderUpdate(100, 8)).toEqual({ type: 'seek', routeDistance: 100 })
    })

    test('view in sync: rider speed is used', () => {
        h.onRiderUpdate(100, 8)
        h.onPlayback(108)
        expect(h.onRiderUpdate(108, 9)).toEqual({ type: 'speed', speed: 9 })
    })

    test('view behind: it speeds up', () => {
        h.onRiderUpdate(100, 8)
        h.onPlayback(95)   // 5 m behind
        expect(h.onRiderUpdate(100, 8)).toEqual({ type: 'speed', speed: 9 })
    })

    test('view ahead: it slows down, never below 0', () => {
        h.onRiderUpdate(100, 1)
        h.onPlayback(110)
        expect(h.onRiderUpdate(100, 1)).toEqual({ type: 'speed', speed: 0 })
    })

    test('difference is capped at 20 m', () => {
        h.onRiderUpdate(100, 8)
        h.onPlayback(75)   // 25 m behind
        expect(h.onRiderUpdate(100, 8)).toEqual({ type: 'speed', speed: 12 })
    })

    test('more than 30 m off: seek', () => {
        h.onRiderUpdate(100, 8)
        h.onPlayback(60)
        expect(h.onRiderUpdate(100, 8)).toEqual({ type: 'seek', routeDistance: 100 })
    })

    test('unchanged speed is not sent again', () => {
        h.onRiderUpdate(100, 8)
        h.onPlayback(100)
        h.onRiderUpdate(100, 8)
        expect(h.onRiderUpdate(100, 8)).toBeUndefined()
    })
})
