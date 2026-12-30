import { getBindings } from '../../api'
import { isWorldOffered, worldsEnabled } from './enabled'

const mockAppState = jest.fn()
jest.mock('../../appstate', () => ({ useAppState: () => ({ hasFeature: mockAppState }) }))

describe('worlds in the catalog', () => {
    let prev: any
    const setApp = (channel: string, version = '26.12.5') => {
        getBindings().appInfo = { getChannel: () => channel, getUIVersion: () => version } as any
    }
    beforeEach(() => { prev = getBindings().appInfo; mockAppState.mockReturnValue(true); setApp('desktop') })
    afterEach(() => { getBindings().appInfo = prev })

    test('enabled with the toggle on, on every channel', () => {
        expect(worldsEnabled()).toBe(true)
        setApp('mobile')
        expect(worldsEnabled()).toBe(true)
        mockAppState.mockReturnValue(false)
        expect(worldsEnabled()).toBe(false)
        setApp('desktop')
        expect(worldsEnabled()).toBe(false)
    })

    test('an entry without a world is not a world', () => {
        expect(isWorldOffered({})).toBe(false)
    })

    test('offered when the app is new enough and the format is known', () => {
        expect(isWorldOffered({ hasWorld: true })).toBe(true)
        expect(isWorldOffered({ hasWorld: true, minVersion: '26.12.0', world: { formatVersion: '0.1' } })).toBe(true)
    })

    test('not offered when the app is too old, the format is unknown or the toggle is off', () => {
        expect(isWorldOffered({ hasWorld: true, minVersion: '27.1.0' })).toBe(false)
        expect(isWorldOffered({ hasWorld: true, world: { formatVersion: '9.9' } })).toBe(false)
        mockAppState.mockReturnValue(false)
        expect(isWorldOffered({ hasWorld: true })).toBe(false)
    })
})
