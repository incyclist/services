import { getBindings } from '../../api'

import sydney from '../../../__tests__/data/routes/sydney2.json'
import { Inject } from '../../base/decorators'
import { createFromJson } from '../../routes'
import { RouteApiDetail } from '../../routes/base/api/types'
import { WorldDisplayService } from './WorldDisplayService'
import { Observer } from '../../base/types'
import { RouteSettings } from '../../routes/list/cards/types'
import { RideViewRestrictionService } from '../view-restriction/service'

describe('WorldDisplayService', () => {

    const sydneyRoute  = createFromJson(sydney as unknown as RouteApiDetail)
    sydneyRoute.description.distance = 3801.452188724582
    sydneyRoute.description.isLoop   = true

    const defaultStartSettings:RouteSettings = {
        startPos:0,
        realityFactor:100,
        type:'Route'
    }

    const mockObserver: Partial<Observer> = {
        on: jest.fn(),
        off: jest.fn(),
        once: jest.fn(),
        emit: jest.fn()
    }

    let mockRideService:any
    let mockActiveRides:any
    let mockRouteList:any
    let mockGoogleMaps = {hasPersonalApiKey:true,hasDevelopmentApiKey:false}


    let startSettingsState:any
    const mockCard = { hideWorldCredits: jest.fn() }

    const setupMocks = (s:any, options:any) => {
        startSettingsState = options.startSettings??defaultStartSettings
        const userSettingsGet = options.userSettingsGet || jest.fn( (_k,d)=> d)
        Inject('UserSettings',{
            get: userSettingsGet,
            set: options.userSettingsSet || jest.fn(),
            getValue: jest.fn( (_k,d)=> d)
        })
        mockRouteList = {
            getSelected: jest.fn().mockReturnValue(options.route??sydneyRoute),
            getRideRoute: jest.fn( ()=> mockRouteList.getSelected()?.clone()),
            getStartSettings: jest.fn( ()=> startSettingsState ),
            setStartSettings: jest.fn( (v:any)=> { startSettingsState = v } ),
            getCard: jest.fn().mockReturnValue(mockCard)
        }
        Inject('RouteList', mockRouteList)
        Inject('Clock', { getElapsedMs: ()=>Date.now() })  // follows the (faked) system time

        mockActiveRides = {
            get: jest.fn().mockReturnValue(options.activeRides??[]),
            getObserver: jest.fn().mockReturnValue(mockObserver),
            init: jest.fn().mockReturnValue(mockObserver),
            stop: jest.fn()
        }
        Inject('ActiveRides', mockActiveRides)

        Inject('DeviceRide', {
            getCyclingMode: jest.fn().mockReturnValue({
                isSIM: jest.fn().mockReturnValue(options.isSIM ?? false),
                getSetting: jest.fn().mockReturnValue(undefined)
            }),
            sendUpdate: jest.fn()
        })

        Inject('AppInfo', {
            session: options.session ?? { id: 'test-session' }
        })

        Inject('Bindings', {
            appInfo: {
                getChannel: jest.fn().mockReturnValue(options.channel ?? 'desktop')
            }
        })

        Inject('UnitConverter', {
            // placeholder for unit converter
        })

        Inject('GoogleMaps', {
            hasPersonalApiKey: jest.fn().mockReturnValue(mockGoogleMaps.hasPersonalApiKey),
            hasActivePersonalApiKey: jest.fn().mockReturnValue(mockGoogleMaps.hasPersonalApiKey),
            hasDevelopmentApiKey: jest.fn().mockReturnValue(mockGoogleMaps.hasDevelopmentApiKey)

        })

        mockRideService = {
            getObserver: jest.fn().mockReturnValue(mockObserver),
            displayService: s,
            isVirtualShiftingEnabled: jest.fn().mockReturnValue(options.virtualShifting ?? false),
            getDisplayProperties: jest.fn(() => ({ dbColumns: [], position: {} })),
            reset: jest.fn(),
            isSimulated: jest.fn().mockReturnValue(false)

        }

        if (options.mockRideService) {
            s.observer = mockObserver
            s.service = mockRideService
            s.init(mockRideService)
        }

        s.emit= jest.fn()
    }

    const getPosition = (s:any) => {
        return s.position
    }

    const cleanupMocks = (s:any)=>{
        s.reset()
        // @Singleton: the restriction state must not leak into the next test
        new RideViewRestrictionService().reset()
        if (mockRideService)
            mockRideService.reset()
        jest.clearAllMocks()
    }

    describe('world ride', () => {
        let service: WorldDisplayService

        const world = {
            format: 'orw', formatVersion: '0.1', id: 'w1', build: 1, baseUrl: 'file:///w/w1/b1/',
            tiers: { mid: {}, low: {} }, attribution: ['a']
        }
        const worldRoute = () => {
            const r = createFromJson(sydney as unknown as RouteApiDetail)
            r.description.hasWorld = true
            r.details.world = { ...world } as any
            return r
        }
        const setup = (opts: { toggle?: boolean, route?: any, quality?: string, hideCredits?: boolean } = {}) => {
            service = new WorldDisplayService()
            setupMocks(service, {
                route: opts.route ?? worldRoute(),
                startSettings: opts.hideCredits ? { ...defaultStartSettings, hideWorldCredits: true } : undefined,
                userSettingsGet: jest.fn((k, d) => k === 'preferences.world.quality' ? (opts.quality ?? d) : d)
            })
                    }
        const fakeController = () => {
            const c = { onEvent: jest.fn(), setPaused: jest.fn(), onRiderUpdate: jest.fn(), dispose: jest.fn(), tier: 'mid' }
            ;(service as any).worldController = c
            return c
        }

        afterEach(() => { cleanupMocks(service) })

        test('toggle on: world view; the tier is the one of the controller', () => {
            setup()
            expect((service as any).getRideView()).toBe('world')
            expect((service as any).getWorldViewProps().world).toMatchObject({ baseUrl: world.baseUrl, tier: 'mid', formatVersion: '0.1' })
        })

        test('quality setting: auto by default, a known tier is forced, anything else is auto', () => {
            setup()
            expect((service as any).getWorldWantedTier()).toBe('auto')
            for (const [quality, expected] of [['low', 'low'], ['high', 'high'], ['mid', 'mid'], ['ultra', 'auto']]) {
                cleanupMocks(service)
                setup({ quality })
                expect((service as any).getWorldWantedTier()).toBe(expected)
            }
        })

        test('isWorldRoute: needs the toggle, hasWorld and a world block', () => {
            const on = () => true
            expect(WorldDisplayService.isWorldRoute(worldRoute(), on)).toBe(true)
            expect(WorldDisplayService.isWorldRoute(worldRoute(), () => false)).toBe(false)
            expect(WorldDisplayService.isWorldRoute(createFromJson(sydney as unknown as RouteApiDetail), on)).toBe(false)
            expect(WorldDisplayService.isWorldRoute(undefined, on)).toBe(false)
        })

        test('isWorldRoute: on mobile only with the mobile toggle (else the route is ridden as GPX there)', () => {
            const prev = getBindings().appInfo
            try {
                getBindings().appInfo = { getChannel: () => 'mobile' } as any
                expect(WorldDisplayService.isWorldRoute(worldRoute(), name => name === 'VIRTUAL_WORLDS')).toBe(false)
                expect(WorldDisplayService.isWorldRoute(worldRoute(), () => true)).toBe(true)
                getBindings().appInfo = { getChannel: () => 'desktop' } as any
                expect(WorldDisplayService.isWorldRoute(worldRoute(), () => true)).toBe(true)
            }
            finally {
                getBindings().appInfo = prev
            }
        })

        test('events of the view go to the controller', () => {
            setup()
            const c = fakeController()
            ;(service as any).onWorldViewEvent('loaded', { id: 'n0', bytes: 5, ms: 3 })
            expect(c.onEvent).toHaveBeenCalledWith({ type: 'loaded', id: 'n0', bytes: 5, ms: 3 })
        })

        test('error while starting: no fallback, the ride does not start, the overlay shows the reason', () => {
            setup()
            ;(service as any).setWorldError('no-webgl2', 'x')
            expect((service as any).getRideView()).toBe('world')
            expect((service as any).getWorldViewProps().world.error).toBeUndefined()   // reported by the start overlay only
            expect(service.isStartRideCompleted()).toBe(false)
            expect(service.getStartOverlayProps().mapStateError).toBe('Your computer cannot show 3D worlds.')
            expect(service.getStartOverlayProps().mapStateRetry).toBeUndefined()
        })

        test('start timeout offers Try again, which prepares the world again', () => {
            setup()
            ;(service as any).setWorldError('start-timeout', 'slow')
            expect(service.getStartOverlayProps()).toMatchObject({ mapStateError: expect.stringMatching(/took too long/), mapStateRetry: true })
            const before = (service as any).worldController
            const viewKey = (service as any).getWorldViewProps().world.viewKey

            service.start(true)

            expect((service as any).worldController).not.toBe(before)
            expect(service.getStartOverlayProps().mapStateError).toBeUndefined()
            expect((service as any).getWorldViewProps().world.viewKey).toBe(viewKey + 1)
            ;(service as any).clearWorldStartTimeout()
        })

        test('error while riding: the ride ends and the rider is told why', () => {
            setup()
            ;(service as any).worldReady = true
            ;(service as any).setWorldError('chunk-failed', 'gap')
            expect(service.emit).toHaveBeenCalledWith('ride-failed', 'The 3D world cannot be loaded any further. Your ride so far has been saved.')
            expect(service.getStartOverlayProps().mapStateError).toBeUndefined()
        })

        test('end of the world while riding is the end of the route', () => {
            setup()
            ;(service as any).worldReady = true
            ;(service as any).setWorldError('out-of-coverage', 'end')
            expect(service.emit).toHaveBeenCalledWith('route-completed')
            expect(service.emit).not.toHaveBeenCalledWith('ride-failed', expect.anything())
        })

        test('notice: read once', () => {
            setup()
            ;(service as any).warnWorld('Reloading the 3D world ...')
            expect((service as any).getWorldViewProps().worldNotice?.text).toBe('Reloading the 3D world ...')
            expect((service as any).getWorldViewProps().worldNotice).toBeUndefined()
        })

        test('start overlay: content row of a world shows phase and percent, then failed on an error', () => {
            setup()
            ;(service as any).worldLoad = { phase: 'preparing', percent: 40, slow: false }
            expect(service.getStartContentInfo()).toMatchObject({ kind: 'world', label: '3D World', state: 'loading',
                worldLoad: { phase: 'preparing', percent: 40, slow: false } })
            ;(service as any).setWorldError('hash-mismatch', 'x')
            expect(service.getStartContentInfo()).toMatchObject({ kind: 'world', state: 'failed' })
        })

        test('credits are shown once, 5 s after the ride has started, and not before', () => {
            jest.useFakeTimers()
            try {
                setup()
                ;(service as any).scheduleWorldAttribution()
                expect((service as any).getWorldViewProps().worldNotice).toBeUndefined()
                jest.advanceTimersByTime(5000)
                expect((service as any).getWorldViewProps().worldNotice?.text).toBe('Map data: a')
                expect((service as any).getWorldViewProps().worldNotice).toBeUndefined()   // read once
            }
            finally {
                jest.useRealTimers()
            }
        })

        test('credits come back 5 s after the rider pressed Continue, not otherwise', () => {
            jest.useFakeTimers()
            try {
                setup()
                ;(service as any).scheduleWorldAttribution()
                jest.advanceTimersByTime(5000)
                ;(service as any).getWorldViewProps()   // first notice is read

                service.resume()                         // pedalling restarted by itself
                jest.advanceTimersByTime(5000)
                expect((service as any).getWorldViewProps().worldNotice).toBeUndefined()

                service.onResumedByUser()
                jest.advanceTimersByTime(4999)
                expect((service as any).getWorldViewProps().worldNotice).toBeUndefined()
                jest.advanceTimersByTime(1)
                expect((service as any).getWorldViewProps().worldNotice?.text).toBe('Map data: a')
            }
            finally {
                jest.useRealTimers()
            }
        })

        test('the credits notice can be switched off for good', () => {
            jest.useFakeTimers()
            try {
                setup()
                ;(service as any).scheduleWorldAttribution()
                jest.advanceTimersByTime(5000)
                expect((service as any).getWorldViewProps().worldNotice).toMatchObject({ text: 'Map data: a', canHide: true })

                service.hideWorldCredits()
                expect(mockRouteList.getCard).toHaveBeenCalledWith((service as any).route.description.id)
                expect(mockCard.hideWorldCredits).toHaveBeenCalled()
                expect((mockRouteList.getStartSettings() as any).hideWorldCredits).toBe(true)
            }
            finally {
                jest.useRealTimers()
            }
        })

        test('hiding the credits while they are pending cancels them', () => {
            jest.useFakeTimers()
            try {
                setup()
                ;(service as any).scheduleWorldAttribution()
                service.hideWorldCredits()
                jest.advanceTimersByTime(10000)
                expect((service as any).getWorldViewProps().worldNotice).toBeUndefined()
            }
            finally {
                jest.useRealTimers()
            }
        })

        test('no credits notice on a route for which the rider switched it off', () => {
            jest.useFakeTimers()
            try {
                setup({ hideCredits: true })
                ;(service as any).scheduleWorldAttribution()
                jest.advanceTimersByTime(10000)
                expect((service as any).getWorldViewProps().worldNotice).toBeUndefined()
            }
            finally {
                jest.useRealTimers()
            }
        })

        test('the position of the rider is saved with the settings of a 3D route', () => {
            setup()
            ;(service as any).position = { lapDistance: 1234 }
            ;(service as any).savePosition()
            const id = (service as any).route.description.id
            expect((service as any).getUserSettings().set).toHaveBeenCalledWith(`routeSelection.world.prevSetting.${id}.startPos`, 1234)
        })

        test('pause and resume go to the controller', () => {
            setup()
            const c = fakeController()
            service.pause()
            service.resume()
            expect(c.setPaused.mock.calls).toEqual([[true], [false]])
        })

        test('rider position goes to the controller', () => {
            setup()
            const c = fakeController()
            ;(service as any).riderSpeed = 8
            ;(service as any).onPositionUpdate({ route: (service as any).route, position: { routeDistance: 2120, lapDistance: 120 } })
            expect(c.onRiderUpdate).toHaveBeenCalledWith(2120, 8, 120)
        })

        test.each([
            ['circuit', true, undefined, true],
            ['circuit, ridden only once', true, true, false],
            ['no circuit', false, undefined, false]
        ])('%s: laps in the world: %s', async (_name, isLoop, loopOverwrite, expected) => {
            const route = worldRoute()
            route.description.isLoop = isLoop
            service = new WorldDisplayService()
            setupMocks(service, { route, startSettings: { startPos: 0, realityFactor: 100, type: 'Route', loopOverwrite } })
            jest.spyOn(service as any, 'getOriginalRoute').mockReturnValue(route)
            ;(service as any).currentRoute = route
            ;(service as any).startWorld()
            expect((service as any).worldController.props.loop).toBe(expected)
        })
    })
})
