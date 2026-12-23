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

    test('enabled with the toggle on; on mobile only with the mobile toggle as well', () => {
        expect(worldsEnabled()).toBe(true)
        mockAppState.mockReturnValue(false)
        expect(worldsEnabled()).toBe(false)
        setApp('mobile')
        mockAppState.mockImplementation((name: string) => name === 'VIRTUAL_WORLDS')
        expect(worldsEnabled()).toBe(false)
        mockAppState.mockReturnValue(true)
        expect(worldsEnabled()).toBe(true)
        mockAppState.mockImplementation((name: string) => name === 'VIRTUAL_WORLDS_MOBILE')
        expect(worldsEnabled()).toBe(false)
    })

    test('an entry without a world is not a world', () => {
        expect(isWorldOffered({})).toBe(false)
    })

    test('offered when the app is new enough and the format is known', () => {
        expect(isWorldOffered({ hasWorld: true })).toBe(true)
        expect(isWorldOffered({ hasWorld: true, minVersion: '26.12.0', world: { formatVersion: '0.1' } })).toBe(true)
    })

    test('not offered when the app is too old, the format is unknown, the toggle is off or on mobile', () => {
        expect(isWorldOffered({ hasWorld: true, minVersion: '27.1.0' })).toBe(false)
        expect(isWorldOffered({ hasWorld: true, world: { formatVersion: '9.9' } })).toBe(false)
        mockAppState.mockReturnValue(false)
        expect(isWorldOffered({ hasWorld: true })).toBe(false)
        mockAppState.mockImplementation((name: string) => name === 'VIRTUAL_WORLDS')
        setApp('mobile')
        expect(isWorldOffered({ hasWorld: true })).toBe(false)
    })
})
