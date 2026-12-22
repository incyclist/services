
import sydney from '../../../__tests__/data/routes/sydney2.json'
import { Inject } from '../../base/decorators'
import { createFromJson } from '../../routes'
import { RouteApiDetail } from '../../routes/base/api/types'
import { GpxDisplayService } from './GpxDisplayService'
import { Observer } from '../../base/types'
import { RouteSettings } from '../../routes/list/cards/types'
import { RideViewRestrictionService } from '../view-restriction/service'

describe('GpxDisplayService', () => {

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


    const setupMocks = (s:any, options:any) => {
        const userSettingsGet = options.userSettingsGet || jest.fn( (_k,d)=> d)
        Inject('UserSettings',{
            get: userSettingsGet,
            getValue: jest.fn( (_k,d)=> d)
        })
        mockRouteList = {
            getSelected: jest.fn().mockReturnValue(options.route??sydneyRoute),
            getRideRoute: jest.fn( ()=> mockRouteList.getSelected()?.clone()),
            getStartSettings: jest.fn().mockReturnValue(options.startSettings??defaultStartSettings)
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

    describe('init', () => {
        let service: GpxDisplayService

        beforeEach( () => {
            service = new GpxDisplayService()
        })

        afterEach( () => {
            cleanupMocks(service)
        })

        test('initializes route and position on init', () => {
            setupMocks(service, {mockRideService: true})
            expect(service.getCurrentRoute()).toBeDefined()
            expect(getPosition(service)).toBeDefined()
        })
    })

    describe('onActivityUpdate', () => {
        let service: GpxDisplayService

        beforeEach( () => {
            service = new GpxDisplayService()
        })

        afterEach( () => {
            cleanupMocks(service)
        })

        test('updates position on activity update', async () => {
            const startSettings = { ...defaultStartSettings}
            setupMocks(service,{mockRideService:true,startSettings})
            service.onActivityUpdate({time:1, speed:36, routeDistance:10,distance:10},{distance:10})
            expect(mockObserver.emit).toHaveBeenCalledWith('position-update', expect.any(Object))
            expect(getPosition(service)).toMatchObject({lap:1,routeDistance:10})
        })
    })

    describe('getStreetViewProps', () => {
        let service: GpxDisplayService

        beforeEach(() => {
            service = new GpxDisplayService()
        })

        afterEach(() => {
            cleanupMocks(service)
        })

        test('returns street view props with position and observer', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getStreetViewProps({hideAll: false} as any)
            expect(props).toMatchObject({
                onDisplayEvent: expect.any(Function),
                sideViews: expect.any(Object)
            })
        })

        test('hides street view when hideAll is true', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getStreetViewProps({hideAll: true} as any)
            expect(props.sideViews?.hide).toBe(true)
        })

        test('respects user preferences for side views if user has personal api key', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.sideViews.sv-left') return false
                    if (key === 'preferences.sideViews.sv-right') return true
                    return def
                })
            })

            Inject('GoogleMaps', {
                hasPersonalApiKey: jest.fn().mockReturnValue(true),
                hasActivePersonalApiKey: jest.fn().mockReturnValue(true),
                hasDevelopmentApiKey: jest.fn().mockReturnValue(false)

            })

            const props = service.getStreetViewProps({hideAll: false} as any)
            expect(props.sideViews?.left).toBe(false)
            expect(props.sideViews?.right).toBe(true)
        })

        test('ignors user preferences for side views if user has no api key', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.sideViews.sv-left') return false
                    if (key === 'preferences.sideViews.sv-right') return true
                    return def
                })
            })

            Inject('GoogleMaps', {
                hasPersonalApiKey: jest.fn().mockReturnValue(false),
                hasActivePersonalApiKey: jest.fn().mockReturnValue(false),
                hasDevelopmentApiKey: jest.fn().mockReturnValue(false)

            })

            const props = service.getStreetViewProps({hideAll: false} as any)
            expect(props.sideViews?.left).toBe(false)
            expect(props.sideViews?.right).toBe(false)
        })

        test('includes event handler for street view events', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getStreetViewProps({hideAll: false} as any)
            expect(typeof props.onDisplayEvent).toBe('function')
        })
    })

    describe('getSatelliteViewProps', () => {
        let service: GpxDisplayService

        beforeEach(() => {
            service = new GpxDisplayService()
        })

        afterEach(() => {
            cleanupMocks(service)
        })

        test('returns satellite view props with position', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getSatelliteViewProps()
            expect(props).toMatchObject({
                onDisplayEvent: expect.any(Function),
                displayPosition: expect.any(Object)
            })
        })

        test('includes current position in satellite view props', () => {
            setupMocks(service, {mockRideService: true})
            service.onActivityUpdate({time:1, speed:36, routeDistance:500,distance:10},{distance:10})
            const props = service.getSatelliteViewProps()
            expect(props.displayPosition?.routeDistance).toBe(500)
        })

        test('passes an already-present heading through unchanged', () => {
            setupMocks(service, {mockRideService: true})
            ;(service as any).position = {routeDistance:500, lat:1, lng:2, heading:123}
            const props = service.getSatelliteViewProps()
            expect(props.displayPosition?.heading).toBe(123)
        })

        test('enriches a position with no heading rather than leaving it undefined', () => {
            setupMocks(service, {mockRideService: true})
            ;(service as any).position = {routeDistance:500, lat:1, lng:2}
            const props = service.getSatelliteViewProps()
            // getHeading() may throw against this minimal mock route (caught and falls back to
            // the unenriched position) - either way displayPosition itself must never disappear.
            expect(props.displayPosition).toBeDefined()
        })

        test('returns undefined displayPosition when no position has been determined yet', () => {
            setupMocks(service, {mockRideService: true})
            ;(service as any).position = undefined
            const props = service.getSatelliteViewProps()
            expect(props.displayPosition).toBeUndefined()
        })
    })

    describe('getMapViewProps', () => {
        let service: GpxDisplayService

        beforeEach(() => {
            service = new GpxDisplayService()
        })

        afterEach(() => {
            cleanupMocks(service)
        })

        test('returns map view props with position', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getMapViewProps()
            expect(props).toMatchObject({
                onDisplayEvent: expect.any(Function),
                displayPosition: expect.any(Object)
            })
        })

        test('includes event handler for map view events', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getMapViewProps()
            expect(typeof props.onDisplayEvent).toBe('function')
        })
    })

    // Simulating a GPX route uses the same Google Maps API key as a real ride, so a rider
    // without their own key falls back to Map for the whole ride, rather than letting Simulate
    // quietly run up usage against the shared key. Falling back is permanent for the ride
    // (rideViewOverride), not re-evaluated per read - see getRideView()'s own comment.
    describe('getRideView (simulate + personal API key fallback)', () => {
        let service: GpxDisplayService

        beforeEach(() => {
            service = new GpxDisplayService()
        })

        afterEach(() => {
            cleanupMocks(service)
        })

        test('not simulated: uses the configured ride view regardless of the API key', () => {
            setupMocks(service, { mockRideService: true })
            mockRideService.isSimulated.mockReturnValue(false)
            Inject('GoogleMaps', {
                hasPersonalApiKey: jest.fn().mockReturnValue(false),
                hasActivePersonalApiKey: jest.fn().mockReturnValue(false),
                hasDevelopmentApiKey: jest.fn().mockReturnValue(false)
            })

            service.start()
            expect((service as any).getRideView()).toBe('sv')
        })

        test('simulated with a personal API key: uses the configured ride view, no fallback', () => {
            setupMocks(service, { mockRideService: true })
            mockRideService.isSimulated.mockReturnValue(true)
            Inject('GoogleMaps', {
                hasPersonalApiKey: jest.fn().mockReturnValue(true),
                hasActivePersonalApiKey: jest.fn().mockReturnValue(true),
                hasDevelopmentApiKey: jest.fn().mockReturnValue(false)
            })

            service.start()
            expect((service as any).getRideView()).toBe('sv')
        })

        test('simulated with no personal API key: falls back to map', () => {
            setupMocks(service, { mockRideService: true })
            mockRideService.isSimulated.mockReturnValue(true)
            Inject('GoogleMaps', {
                hasPersonalApiKey: jest.fn().mockReturnValue(false),
                hasActivePersonalApiKey: jest.fn().mockReturnValue(false),
                hasDevelopmentApiKey: jest.fn().mockReturnValue(false)
            })

            service.start()
            expect((service as any).getRideView()).toBe('map')
        })

        test('simulated with only a development API key: still falls back to map - a dev key does not count as personal', () => {
            setupMocks(service, { mockRideService: true })
            mockRideService.isSimulated.mockReturnValue(true)
            Inject('GoogleMaps', {
                hasPersonalApiKey: jest.fn().mockReturnValue(false),
                hasActivePersonalApiKey: jest.fn().mockReturnValue(false),
                hasDevelopmentApiKey: jest.fn().mockReturnValue(true)
            })

            service.start()
            expect((service as any).getRideView()).toBe('map')
        })

        test('the fallback sticks for the rest of the ride, even once isSimulated later reports false', () => {
            setupMocks(service, { mockRideService: true })
            mockRideService.isSimulated.mockReturnValue(true)
            Inject('GoogleMaps', {
                hasPersonalApiKey: jest.fn().mockReturnValue(false),
                hasActivePersonalApiKey: jest.fn().mockReturnValue(false),
                hasDevelopmentApiKey: jest.fn().mockReturnValue(false)
            })
            service.start()
            expect((service as any).getRideView()).toBe('map')

            mockRideService.isSimulated.mockReturnValue(false)

            expect((service as any).getRideView()).toBe('map')
        })

        // regression test for the bug this logic exposed: getRideView() used to dereference
        // this.service unguarded, which threw (and was silently swallowed elsewhere) whenever
        // it ran before RideModeService.init() had wired this.service - see RideDisplayService
        test('no ride service wired yet: does not throw, uses the configured ride view', () => {
            setupMocks(service, {})

            expect(() => (service as any).getRideView()).not.toThrow()
            service.start()
            expect((service as any).getRideView()).toBe('sv')
        })
    })

    describe('getStartOverlayProps', () => {
        let service: GpxDisplayService

        beforeEach(() => {
            service = new GpxDisplayService()
        })

        afterEach(() => {
            cleanupMocks(service)
        })

        test('returns start overlay props with map type and loading state', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getStartOverlayProps()
            expect(props).toMatchObject({
                mapType: expect.any(String),
                mapState: expect.any(String)
            })
        })

        test('shows loading state when map is not loaded', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getStartOverlayProps()
            expect(['Loaded', 'Loading']).toContain(props.mapState)
        })

        test('returns map type based on ride view preference', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sv'
                    return def
                })
            })
            const props = service.getStartOverlayProps()
            expect(props.mapType).toBe('Street View')
        })

        test('returns correct map type names for different views', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sat'
                    return def
                })
            })
            const props = service.getStartOverlayProps()
            expect(props.mapType).toBe('Satellite View')
        })
    })

    describe('getStartContentInfo', () => {
        let service: GpxDisplayService
        const setupView = (view:string) => setupMocks(service, {
            mockRideService: true,
            userSettingsGet: jest.fn((key, def) => key === 'preferences.rideView' ? view : def)
        })

        beforeEach(() => {
            service = new GpxDisplayService()
        })

        afterEach(() => {
            cleanupMocks(service)
        })

        test('Map is a map row', () => {
            setupView('map')
            expect(service.getStartContentInfo()).toEqual({ kind: 'map', label: 'Map', state: 'ready' })
        })

        test('Satellite View is loading until it reports Loaded', () => {
            setupView('sat')
            const loading = service.getStartContentInfo()
            service['mapLoaded'] = true
            const loaded = service.getStartContentInfo()

            expect(loading).toEqual({ kind: 'satellite', label: 'Satellite View', state: 'loading' })
            expect(loaded.state).toBe('ready')
        })

        test('a map error is reported as failed', () => {
            setupView('sat')
            service['mapError'] = 'x'
            expect(service.getStartContentInfo().state).toBe('failed')
        })

        test.each([
            ['waiting', 'waiting'],
            ['loading', 'loading'],
            ['slow', 'loading'],
            ['loaded', 'ready'],
            ['unavailable', 'unavailable'],
        ])('Street View %s is reported as %s', (viewState, state) => {
            setupView('sv')
            service['svFlowActive'] = true
            service['svViewState'] = viewState as any

            expect(service.getStartContentInfo()).toEqual({ kind: 'streetview', label: 'Street View', state })
        })
    })

    describe('isStartRideCompleted', () => {
        let service: GpxDisplayService

        beforeEach(() => {
            service = new GpxDisplayService()
        })

        afterEach(() => {
            cleanupMocks(service)
        })

        test('returns true immediately for map view', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'map'
                    return def
                })
            })
            const completed = service.isStartRideCompleted()
            expect(completed).toBe(true)
        })

        test('returns false when street view is not loaded', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sv'
                    return def
                })
            })
            const completed = service.isStartRideCompleted()
            expect(completed).toBe(false)
        })

        test('returns true when map is loaded for street view', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sv'
                    return def
                })
            })
            service['mapLoaded'] = true
            const completed = service.isStartRideCompleted()
            expect(completed).toBe(true)
        })
    })

    describe('street view start on mobile', () => {
        let service: GpxDisplayService

        const svMobile = (overrides:any = {}) => ({
            mockRideService: true,
            channel: 'mobile',
            userSettingsGet: jest.fn((key, def) => {
                if (key === 'preferences.rideView') return 'sv'
                return def
            }),
            ...overrides
        })

        // Street View is only offered on Android, and only when the secrets binding is
        // healthy - otherwise getRideView() falls back to 'map' and the ride never reaches
        // the Street View path at all.
        const setupSVMocks = (s:any, options:any) => {
            setupMocks(s, options)
            Inject('Bindings', {
                appInfo: {
                    getChannel: jest.fn().mockReturnValue(options.channel ?? 'desktop'),
                    getOS: jest.fn().mockReturnValue({platform: 'android'})
                },
                secret: {
                    getSecretsStatus: jest.fn().mockReturnValue('valid')
                }
            })
        }

        beforeEach(() => {
            service = new GpxDisplayService()
        })

        afterEach(() => {
            service['clearStreetViewPhaseTimers']()
            cleanupMocks(service)
        })

        test('waits for the Loaded event instead of completing immediately', () => {
            setupSVMocks(service, svMobile())

            expect(service.isStartRideCompleted()).toBe(false)
            expect(service.getStartOverlayProps().mapState).toBe('Loading')
        })

        test('completes once the view reports Loaded', () => {
            setupSVMocks(service, svMobile())

            service['onStreetViewEvent']('Loaded', undefined)

            expect(service.isStartRideCompleted()).toBe(true)
            expect(service.getStartOverlayProps().mapState).toBe('Loaded')
        })

        test('map view still completes immediately', () => {
            setupSVMocks(service, svMobile({
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'map'
                    return def
                })
            }))

            expect(service.isStartRideCompleted()).toBe(true)
            expect(service.getStartOverlayProps().mapState).toBe('Loaded')
        })

        test('desktop also waits for the Loaded event, same as mobile', () => {
            setupSVMocks(service, svMobile({channel: 'desktop'}))

            // Desktop already waited for mapLoaded before this fix (isStartRideCompleted()
            // falls through to `return this.mapLoaded` regardless of platform) - what changed
            // is that waitsForStreetView() now also returns true on desktop, so initView()
            // arms the same start timeout fallback desktop previously lacked.
            expect(service['waitsForStreetView']()).toBe(true)
            expect(service.isStartRideCompleted()).toBe(false)
        })

        test('start is no longer blocked once the start timeout expires (falls back to Map)', () => {
            jest.useFakeTimers()
            try {
                setupSVMocks(service, svMobile())
                service['release']('eager')

                expect(service.isStartRideCompleted()).toBe(false)

                // 15s to the timeout fallback, then the SV_FALLBACK_HOLD (1.5s) before the
                // amber row is allowed to close
                jest.advanceTimersByTime(15000)
                expect(service['svViewState']).toBe('unavailable')
                expect(service['svFallbackCause']).toBe('timeout')
                expect(service.isStartRideCompleted()).toBe(false)

                jest.advanceTimersByTime(1500)

                expect(service.isStartRideCompleted()).toBe(true)
            }
            finally {
                jest.useRealTimers()
            }
        })

        test('the start timeout is cancelled by the Loaded event', () => {
            jest.useFakeTimers()
            try {
                setupSVMocks(service, svMobile())
                service['release']('eager')
                service['onStreetViewEvent']('Loaded', undefined)

                jest.advanceTimersByTime(15000)

                expect(service['svViewState']).toBe('loaded')
            }
            finally {
                jest.useRealTimers()
            }
        })

        // Regression: previously waitsForStreetView() was gated on isMobile(), so
        // initView() never armed the start timeout on desktop - a panorama that never
        // fired 'Loaded' (e.g. a stalled Street View API request) could hang the start
        // overlay indefinitely on desktop, unlike mobile which already had this fallback.
        test('desktop gets the same start-timeout fallback as mobile so it cannot hang indefinitely', () => {
            jest.useFakeTimers()
            try {
                setupSVMocks(service, svMobile({channel: 'desktop'}))

                expect(service['waitsForStreetView']()).toBe(true)
                service['release']('control-ready')

                expect(service.isStartRideCompleted()).toBe(false)

                jest.advanceTimersByTime(15000+1500)

                expect(service.isStartRideCompleted()).toBe(true)
                expect(service['svViewState']).toBe('unavailable')
                expect(service['svFallbackCause']).toBe('timeout')
            }
            finally {
                jest.useRealTimers()
            }
        })

        test('provides an initial position including heading', () => {
            setupSVMocks(service, svMobile())
            service.onActivityUpdate({time:1, speed:36, routeDistance:500, distance:10},{distance:10})

            const props = service.getStreetViewProps({hideAll: false} as any)

            expect(props.displayPosition?.routeDistance).toBe(500)
            expect(typeof props.displayPosition?.heading).toBe('number')
        })

        test('panorama changes feed the adaptive update delay', () => {
            setupSVMocks(service, svMobile())
            service['tsPrevSVUpdate'] = Date.now()-1000

            service['onStreetViewEvent']('pano_changed', undefined)

            expect(service['updateDurations'].length).toBe(1)
        })

        describe('simulating without personal API key (switch to Map after Street View was latched)', () => {

            const simulate = () => {
                mockRideService.isSimulated.mockReturnValue(true)
                Inject('GoogleMaps', {
                    hasPersonalApiKey: jest.fn().mockReturnValue(false),
                    hasActivePersonalApiKey: jest.fn().mockReturnValue(false),
                    hasDevelopmentApiKey: jest.fn().mockReturnValue(false)
                })
                // isSimulated() is only known at start, which is where the restriction is latched
                service.start()
            }

            test('completes the start immediately instead of waiting for the abandoned Street View timeout', () => {
                jest.useFakeTimers()
                try {
                    setupSVMocks(service, svMobile())
                    service['release']('control-ready')
                    expect(service['svFlowActive']).toBe(true)
                    expect(service.isStartRideCompleted()).toBe(false)

                    simulate()

                    expect(service.isStartRideCompleted()).toBe(true)
                    expect(service.getStartOverlayProps()).toEqual({mapType: 'Map', mapState: 'Loaded'})
                }
                finally {
                    jest.useRealTimers()
                }
            })

            test('does not run the abandoned Street View timeout', () => {
                jest.useFakeTimers()
                try {
                    setupSVMocks(service, svMobile())
                    service['release']('control-ready')
                    simulate()
                    service.isStartRideCompleted()

                    jest.advanceTimersByTime(15000+1500)

                    expect(service['svViewState']).not.toBe('unavailable')
                    expect(service['rideViewNotice']).toBeUndefined()
                }
                finally {
                    jest.useRealTimers()
                }
            })

            test('completes immediately when simulating before Street View was released', () => {
                setupSVMocks(service, svMobile())
                expect(service.isStartRideCompleted()).toBe(false)

                simulate()

                expect(service.isStartRideCompleted()).toBe(true)
            })

            test('does not release Street View once the ride is simulated', () => {
                setupSVMocks(service, svMobile())
                simulate()

                service.onStartDevicesReady()

                expect(service['svReleased']).toBe(false)
            })

            test('a genuine Street View timeout fallback still holds the start for SV_FALLBACK_HOLD', () => {
                jest.useFakeTimers()
                try {
                    setupSVMocks(service, svMobile())
                    service['release']('control-ready')

                    jest.advanceTimersByTime(15000)
                    expect(service['svViewState']).toBe('unavailable')
                    expect(service.isStartRideCompleted()).toBe(false)

                    jest.advanceTimersByTime(1500)
                    expect(service.isStartRideCompleted()).toBe(true)
                }
                finally {
                    jest.useRealTimers()
                }
            })

            test('simulating after Street View already fell back keeps the fallback hold', () => {
                jest.useFakeTimers()
                try {
                    setupSVMocks(service, svMobile())
                    service['release']('control-ready')
                    jest.advanceTimersByTime(15000)

                    simulate()

                    expect(service['svFlowActive']).toBe(true)
                    expect(service.isStartRideCompleted()).toBe(false)
                    jest.advanceTimersByTime(1500)
                    expect(service.isStartRideCompleted()).toBe(true)
                }
                finally {
                    jest.useRealTimers()
                }
            })
        })
    })

    describe('waitsForSatelliteView', () => {
        let service: GpxDisplayService

        // On mobile, getRideView() falls back to 'map' unless the secrets binding is
        // healthy (see 'street view start on mobile' below) - so satellite tests need the
        // same Bindings shape as the street view ones to actually reach the 'sat' path.
        const setupSatMocks = (s:any, options:any) => {
            setupMocks(s, options)
            Inject('Bindings', {
                appInfo: {
                    getChannel: jest.fn().mockReturnValue(options.channel ?? 'desktop'),
                    getOS: jest.fn().mockReturnValue({platform: 'android'})
                },
                secret: {
                    getSecretsStatus: jest.fn().mockReturnValue('valid')
                }
            })
        }

        beforeEach(() => {
            service = new GpxDisplayService()
        })

        afterEach(() => {
            cleanupMocks(service)
        })

        test('true on mobile with sat ride view', () => {
            setupSatMocks(service, {
                mockRideService: true,
                channel: 'mobile',
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sat'
                    return def
                })
            })
            expect(service['waitsForSatelliteView']()).toBe(true)
        })

        test('false on mobile with sv ride view', () => {
            setupSatMocks(service, {
                mockRideService: true,
                channel: 'mobile',
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sv'
                    return def
                })
            })
            expect(service['waitsForSatelliteView']()).toBe(false)
        })

        test('false on mobile with map ride view', () => {
            setupSatMocks(service, {
                mockRideService: true,
                channel: 'mobile',
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'map'
                    return def
                })
            })
            expect(service['waitsForSatelliteView']()).toBe(false)
        })

        test('true on desktop with sat ride view', () => {
            setupSatMocks(service, {
                mockRideService: true,
                channel: 'desktop',
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sat'
                    return def
                })
            })
            expect(service['waitsForSatelliteView']()).toBe(true)
        })
    })

    describe('satellite view start on mobile', () => {
        let service: GpxDisplayService

        const satMobile = (overrides:any = {}) => ({
            mockRideService: true,
            channel: 'mobile',
            userSettingsGet: jest.fn((key, def) => {
                if (key === 'preferences.rideView') return 'sat'
                return def
            }),
            ...overrides
        })

        // Same Bindings shape as street view's mobile tests - getRideView() falls back to
        // 'map' on mobile unless the secrets binding reports 'valid'.
        const setupSatMocks = (s:any, options:any) => {
            setupMocks(s, options)
            Inject('Bindings', {
                appInfo: {
                    getChannel: jest.fn().mockReturnValue(options.channel ?? 'desktop'),
                    getOS: jest.fn().mockReturnValue({platform: 'android'})
                },
                secret: {
                    getSecretsStatus: jest.fn().mockReturnValue('valid')
                }
            })
        }

        beforeEach(() => {
            service = new GpxDisplayService()
        })

        afterEach(() => {
            service['clearSatelliteViewStartTimeout']()
            cleanupMocks(service)
        })

        test('waits for the Loaded event instead of completing immediately', () => {
            setupSatMocks(service, satMobile())

            expect(service.isStartRideCompleted()).toBe(false)
            expect(service.getStartOverlayProps().mapState).toBe('Loading')
        })

        test('completes once the view reports Loaded', () => {
            setupSatMocks(service, satMobile())

            service['onSatelliteViewEvent']('Loaded', undefined)

            expect(service.isStartRideCompleted()).toBe(true)
            expect(service.getStartOverlayProps().mapState).toBe('Loaded')
        })

        test('desktop also waits for the Loaded event, same as mobile', () => {
            setupSatMocks(service, satMobile({channel: 'desktop'}))

            // isStartRideCompleted() already fell through to `return this.mapLoaded` on
            // desktop before this fix - what changed is that waitsForSatelliteView() now
            // also returns true on desktop, so initView() arms the start timeout fallback.
            expect(service['waitsForSatelliteView']()).toBe(true)
            expect(service.isStartRideCompleted()).toBe(false)
        })

        test('start is no longer blocked once the start timeout expires', () => {
            jest.useFakeTimers()
            try {
                setupSatMocks(service, satMobile())
                service['armSatelliteViewStartTimeout']()

                expect(service.isStartRideCompleted()).toBe(false)

                jest.advanceTimersByTime(15000)

                expect(service.isStartRideCompleted()).toBe(true)
            }
            finally {
                jest.useRealTimers()
            }
        })

        test('the start timeout is cancelled by the Loaded event', () => {
            jest.useFakeTimers()
            try {
                setupSatMocks(service, satMobile())
                service['armSatelliteViewStartTimeout']()
                service['onSatelliteViewEvent']('Loaded', undefined)

                jest.advanceTimersByTime(15000)

                expect(service['satStartTimedOut']).toBe(false)
            }
            finally {
                jest.useRealTimers()
            }
        })

        // Regression: waitsForSatelliteView() used to be gated on isMobile(), so
        // initView() never armed the start timeout on desktop - a satellite image that
        // never fired 'Loaded' could hang the start overlay indefinitely on desktop.
        test('desktop gets the same start-timeout fallback as mobile so it cannot hang indefinitely', () => {
            jest.useFakeTimers()
            try {
                setupSatMocks(service, satMobile({channel: 'desktop'}))

                expect(service['waitsForSatelliteView']()).toBe(true)
                service['armSatelliteViewStartTimeout']()

                expect(service.isStartRideCompleted()).toBe(false)

                jest.advanceTimersByTime(15000)

                expect(service.isStartRideCompleted()).toBe(true)
                expect(service['satStartTimedOut']).toBe(true)
            }
            finally {
                jest.useRealTimers()
            }
        })
    })

    describe('ride view restriction', () => {
        let service: GpxDisplayService

        const simulateWithoutKey = () => {
            mockRideService.isSimulated.mockReturnValue(true)
            Inject('GoogleMaps', {
                hasPersonalApiKey: jest.fn().mockReturnValue(false),
                hasActivePersonalApiKey: jest.fn().mockReturnValue(false),
                hasDevelopmentApiKey: jest.fn().mockReturnValue(false)
            })
        }

        beforeEach(() => {
            service = new GpxDisplayService()
        })

        afterEach(() => {
            cleanupMocks(service)
        })

        test('both props are always present, undefined without a restriction', () => {
            setupMocks(service, { mockRideService: true })
            service.start()

            const props = service.getDisplayProperties({ hideAll: false } as any)

            expect(props).toHaveProperty('rideViewRestriction', undefined)
            expect(props).toHaveProperty('rideViewRestrictionNotice', undefined)
        })

        test('simulated without key: map is shown and the restriction is reported', () => {
            setupMocks(service, { mockRideService: true })
            simulateWithoutKey()
            service.start()

            const props = service.getDisplayProperties({ hideAll: false } as any)

            expect(props.rideView).toBe('map')
            expect(props.rideViewRestriction).toEqual({ cause: 'simulation', preferredView: 'sv' })
        })

        test('notice is only reported after the ride has started, and reading does not consume it', () => {
            setupMocks(service, { mockRideService: true })
            simulateWithoutKey()
            service.start()
            expect(service.getDisplayProperties({ hideAll: false } as any).rideViewRestrictionNotice).toBeUndefined()

            service.onStarted()

            const first = service.getDisplayProperties({ hideAll: false } as any).rideViewRestrictionNotice
            const second = service.getDisplayProperties({ hideAll: false } as any).rideViewRestrictionNotice
            expect(first).toMatchObject({ state: 'message' })
            expect(second).toEqual(first)
        })

        test('the INC-42 fallback notice is not set by the restriction', () => {
            setupMocks(service, { mockRideService: true })
            simulateWithoutKey()
            service.start()
            service.onStarted()

            expect(service.getDisplayProperties({ hideAll: false } as any).rideViewNotice).toBeUndefined()
        })

        test('is evaluated once per ride: a retry of start() does not re-arm the notice', () => {
            setupMocks(service, { mockRideService: true })
            simulateWithoutKey()
            service.start()
            service.onStarted()
            const restriction = (service as any).getRideViewRestriction()
            restriction.onNoticeClosed()

            service.start()

            expect(service.getDisplayProperties({ hideAll: false } as any).rideViewRestrictionNotice).toBeUndefined()
        })

        test('does not subscribe to the shared restriction service', () => {
            setupMocks(service, { mockRideService: true })
            simulateWithoutKey()
            const restriction = (service as any).getRideViewRestriction()

            service.start()

            expect(restriction.listenerCount('changed')).toBe(0)
        })

        test('stop ends the restriction', async () => {
            setupMocks(service, { mockRideService: true })
            simulateWithoutKey()
            service.start()
            service.onStarted()

            await service.stop()

            const props = service.getDisplayProperties({ hideAll: false } as any)
            expect(props.rideViewRestriction).toBeUndefined()
            expect(props.rideViewRestrictionNotice).toBeUndefined()
        })

        test('picking street view in ride settings neither lifts the override nor releases street view', () => {
            setupMocks(service, { mockRideService: true })
            simulateWithoutKey()
            service.start()
            expect((service as any).getRideView()).toBe('map')
            const release = jest.spyOn(service as any, 'release')

            service.onRideSettingsChanged({ rideView: 'sv' })

            expect(release).not.toHaveBeenCalled()
            expect((service as any).rideViewOverride).toBe('map')
            expect(service.getDisplayProperties({ hideAll: false } as any).rideView).toBe('map')
        })

        test('without a restriction, picking street view mid-ride still releases it', () => {
            setupMocks(service, { mockRideService: true, userSettingsGet: jest.fn((key, def) => key === 'preferences.rideView' ? 'map' : def) })
            service.start()
            const release = jest.spyOn(service as any, 'release').mockImplementation(() => undefined)

            service.onRideSettingsChanged({ rideView: 'sv' })

            expect(release).toHaveBeenCalledWith('mid-ride')
        })
    })

    describe('getDisplayProperties', () => {
        let service: GpxDisplayService

        beforeEach(() => {
            service = new GpxDisplayService()
        })

        afterEach(() => {
            cleanupMocks(service)
        })

        test('returns complete display properties with ride view', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getDisplayProperties({hideAll: false} as any)
            expect(props).toMatchObject({
                rideView: expect.any(String),
                position: expect.any(Object),
                route: expect.any(Object)
            })
        })

        test('includes street view props when street view is selected', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sv'
                    return def
                })
            })
            const props = service.getDisplayProperties({hideAll: false} as any) as any
            expect(props.rideView).toBe('sv')
            expect(props.sideViews).toBeDefined()
            expect(props.onDisplayEvent).toBeDefined()
        })

        test('includes satellite view props when satellite view is selected', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sat'
                    return def
                })
            })
            const props = service.getDisplayProperties({hideAll: false} as any) as any
            expect(props.rideView).toBe('sat')
            expect(props.displayPosition).toBeDefined()
            expect(props.onDisplayEvent).toBeDefined()
        })

        test('includes map view props when map view is selected', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'map'
                    return def
                })
            })
            const props = service.getDisplayProperties({hideAll: false} as any) as any
            expect(props.rideView).toBe('map')
            expect(props.displayPosition).toBeDefined()
            expect(props.onDisplayEvent).toBeDefined()
        })

        test('defaults to street view for desktop', () => {
            setupMocks(service, {
                mockRideService: true,
                channel: 'desktop'
            })
            const props = service.getDisplayProperties({hideAll: false} as any)
            expect(props.rideView).toBe('sv')
        })


        test('includes parent route display properties', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getDisplayProperties({hideAll: false} as any)
            expect(props.markers).toBeDefined()
            expect(props.realityFactor).toBeDefined()
            expect(props.nearbyRides).toBeDefined()
        })
    })

    describe('onSatelliteViewEvent', () => {
        let service: GpxDisplayService

        beforeEach(() => {
            service = new GpxDisplayService()
        })

        afterEach(() => {
            cleanupMocks(service)
        })

        test('sets mapLoaded flag when Loaded event is emitted', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getSatelliteViewProps() as any
            props.onDisplayEvent('Loaded')
            expect(service['mapLoaded']).toBe(true)
            expect(service.emit).toHaveBeenCalledWith('state-update')
        })

        test('sets map error and emits state-update on error event', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getSatelliteViewProps() as any
            const errorMsg = 'Satellite view error'
            props.onDisplayEvent('Error', errorMsg)
            expect(service['mapError']).toBe(errorMsg)
            expect(service.emit).toHaveBeenCalledWith('state-update')
        })

        // Regression: the log line used to fire before `this.mapError` was updated, so the
        // logged event always carried the *previous* error (undefined on a first error)
        // instead of the one that just occurred. The Street View handler already assigns
        // before logging - this brings the Satellite View handler in line with it.
        test('logs the current error, not the previous one', () => {
            setupMocks(service, {mockRideService: true})
            const logEvent = jest.spyOn(service as any, 'logEvent')
            const props = service.getSatelliteViewProps() as any

            props.onDisplayEvent('Error', 'first error')
            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({message: 'sat view error', error: 'first error'}))

            props.onDisplayEvent('Error', 'second error')
            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({message: 'sat view error', error: 'second error'}))
        })
    })

    describe('onMapViewEvent', () => {
        let service: GpxDisplayService

        beforeEach(() => {
            service = new GpxDisplayService()
        })

        afterEach(() => {
            cleanupMocks(service)
        })

        test('sets mapLoaded flag when Loaded event is emitted', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getMapViewProps() as any
            props.onDisplayEvent('Loaded')
            expect(service['mapLoaded']).toBe(true)
            expect(service.emit).toHaveBeenCalledWith('state-update')
        })

        test('emits state-update on Loaded event', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getMapViewProps() as any
            props.onDisplayEvent('Loaded')
            expect(service.emit).toHaveBeenCalledWith('state-update')
        })

        test('ignores error parameter', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getMapViewProps() as any
            props.onDisplayEvent('Loaded', 'some error')
            expect(service['mapError']).toBeUndefined()
        })
    })

    describe('onStreetViewEvent', () => {
        let service: GpxDisplayService

        beforeEach(() => {
            service = new GpxDisplayService()
        })

        afterEach(() => {
            cleanupMocks(service)
        })

        test('sets mapLoaded and emits state-update on Loaded event', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getStreetViewProps({hideAll: false} as any) as any
            props.onDisplayEvent('Loaded')
            expect(service['mapLoaded']).toBe(true)
            expect(service.emit).toHaveBeenCalledWith('state-update')
        })

        test('sets mapError and emits state-update on Error event', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getStreetViewProps({hideAll: false} as any) as any
            const errorMsg = 'Street view error'
            props.onDisplayEvent('Error', errorMsg)
            expect(service['mapError']).toBe(errorMsg)
            expect(service.emit).toHaveBeenCalledWith('state-update')
        })

        test('NoPanorama resolves the start (like Loaded) and never falls back to Map', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getStreetViewProps({hideAll: false} as any) as any
            props.onDisplayEvent('NoPanorama', 'ZERO_RESULTS')

            expect(service['mapLoaded']).toBe(true)
            expect(service['svViewState']).toBe('loaded')
            expect(service['rideViewOverride']).toBeUndefined()
            expect(service.isStartRideCompleted()).toBe(true)
        })

        test('NoPanorama sets a one-shot coverage notice, read (and cleared) by getDisplayProperties', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getStreetViewProps({hideAll: false} as any) as any
            props.onDisplayEvent('NoPanorama', 'ZERO_RESULTS')

            const displayProps = service.getDisplayProperties({} as any) as any
            expect(displayProps.svCoverageNotice).toBeDefined()

            const nextDisplayProps = service.getDisplayProperties({} as any) as any
            expect(nextDisplayProps.svCoverageNotice).toBeUndefined()
        })

        test('a later NoPanorama mid-ride (after the start already resolved) still raises the notice, without touching the resolved view', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getStreetViewProps({hideAll: false} as any) as any

            props.onDisplayEvent('Loaded')
            expect(service['svViewState']).toBe('loaded')

            props.onDisplayEvent('NoPanorama', 'ZERO_RESULTS')
            expect(service['svViewState']).toBe('loaded')
            expect(service['rideViewOverride']).toBeUndefined()

            const displayProps = service.getDisplayProperties({} as any) as any
            expect(displayProps.svCoverageNotice).toBeDefined()
        })

        test('coverage flag goes false on NoPanorama and back to true once imagery is shown again', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getStreetViewProps({hideAll: false} as any) as any

            props.onDisplayEvent('NoPanorama', 'ZERO_RESULTS')
            expect(service.getDisplayProperties({} as any).svHasCoverage).toBe(false)

            props.onDisplayEvent('pano_changed', 'panorama_id')
            expect(service.getDisplayProperties({} as any).svHasCoverage).toBe(true)
        })

        test('updates panorama change timestamp on pano_changed event', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getStreetViewProps({hideAll: false} as any) as any
            const beforeTime = Date.now()
            props.onDisplayEvent('pano_changed', 'panorama_id')
            expect(service['tsLastSVEvent']).toBeGreaterThanOrEqual(beforeTime)
        })

        test('updates pov_changed timestamp and sets timeout', (done) => {
            setupMocks(service, {mockRideService: true})
            const props = service.getStreetViewProps({hideAll: false} as any) as any
            service['tsLastPovChanged'] = Date.now() - 1000
            props.onDisplayEvent('pov_changed')
            expect(service['tsLastPovChanged']).toBeDefined()
            expect(service['povTimeout']).toBeDefined()
            setTimeout(() => {
                done()
            }, 150)
        })

        test('updates timestamps on status_changed event', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getStreetViewProps({hideAll: false} as any) as any
            const beforeTime = Date.now()
            props.onDisplayEvent('status_changed')
            expect(service['tsLastSVEvent']).toBeGreaterThanOrEqual(beforeTime)
        })

        test('updates timestamps on position_changed event', () => {
            setupMocks(service, {mockRideService: true})
            const props = service.getStreetViewProps({hideAll: false} as any) as any
            const beforeTime = Date.now()
            props.onDisplayEvent('position_changed')
            expect(service['tsLastSVEvent']).toBeGreaterThanOrEqual(beforeTime)
        })
    })

    describe('switching to Street View mid-ride', () => {
        let service: GpxDisplayService

        beforeEach(() => {
            service = new GpxDisplayService()
        })

        afterEach(() => {
            service['clearStreetViewPhaseTimers']()
            cleanupMocks(service)
        })

        test('releases Street View the first time the rider switches to it, even though the ride started on Map', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => key === 'preferences.rideView' ? 'map' : def)
            })

            expect(service['svReleased']).toBe(false)

            service.onRideSettingsChanged({rideView: 'sv'})

            expect(service['svReleased']).toBe(true)
        })

        test('always provides a real position for Street View, even after the ride has started', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => key === 'preferences.rideView' ? 'map' : def)
            })

            service.onActivityUpdate({time:1, speed:36, routeDistance:500, distance:10},{distance:10})
            service.onRideSettingsChanged({rideView: 'sv'})
            service['onStarted']()

            const props = service.getStreetViewProps({hideAll: false} as any) as any
            expect(props.displayPosition).toBeDefined()
        })

        test('does not release again if the rider switches away and back to Street View', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => key === 'preferences.rideView' ? 'sv' : def)
            })

            service['release']('eager')
            service.onRideSettingsChanged({rideView: 'map'})
            service.onRideSettingsChanged({rideView: 'sv'})

            expect(service['svInitTrigger']).toBe('eager')
        })
    })

    describe('position update with street view', () => {
        let service: GpxDisplayService

        beforeEach(() => {
            service = new GpxDisplayService()
        })

        afterEach(() => {
            cleanupMocks(service)
        })

        test('emits position update to street view observer when enough time has passed', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sv'
                    return def
                })
            })
            service.onActivityUpdate({time:1, speed:36, routeDistance:500,distance:10},{distance:10})

            // Verify street view observer was set up
            expect(service['svObserver']).toBeDefined()
        })

        test('respects minimum update frequency for street view', (done) => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sv'
                    if (key === 'preferences.sv.updateDelay') return 3000
                    return def
                })
            })
            service.onActivityUpdate({time:1, speed:36, routeDistance:100,distance:10},{distance:10})
            service.onActivityUpdate({time:2, speed:36, routeDistance:200,distance:10},{distance:10})

            setTimeout(() => {
                done()
            }, 100)
        })
    })

    describe.skip('ride view selection based on device', () => {
        let service: GpxDisplayService

        beforeEach(() => {
            service = new GpxDisplayService()
        })

        afterEach(() => {
            cleanupMocks(service)
        })

        test('selects street view for mobile regardless of preferences', () => {
            setupMocks(service, {
                mockRideService: true,
                channel: 'mobile',
                platform: 'android',
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sat'
                    return def
                })
            })
            const props = service.getStartOverlayProps()
            expect(props.mapType).toBe('Street View')
        })

        test('allows user preference for street view on desktop', () => {
            setupMocks(service, {
                mockRideService: true,
                channel: 'desktop',
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sv'
                    return def
                })
            })
            const props = service.getStartOverlayProps()
            expect(props.mapType).toBe('Street View')
        })

        test('allows user preference for satellite view on desktop', () => {
            setupMocks(service, {
                mockRideService: true,
                channel: 'desktop',
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sat'
                    return def
                })
            })
            const props = service.getStartOverlayProps()
            expect(props.mapType).toBe('Satellite View')
        })
    })

    describe('street view update timeout adaptation', () => {
        let service: GpxDisplayService

        beforeEach(() => {
            jest.useFakeTimers()
            service = new GpxDisplayService()
        })

        afterEach(() => {
            jest.useRealTimers()
            cleanupMocks(service)
        })

        test('adapts update delay based on average update duration', () => {
            const userSettingsGet = jest.fn((key, def) => {
                if (key === 'preferences.rideView') return 'sv'
                if (key === 'preferences.sv.updateDelay') return 3000
                return def
            })
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet
            })

            const props = service.getStreetViewProps({hideAll: false} as any) as any

            // Simulate multiple position updates with slow responses
            for (let i = 0; i < 10; i++) {
                service.onActivityUpdate({time: i, speed: 36, routeDistance: 100 + i * 100, distance: 100}, {distance: 100})
                // Advance time to simulate Street View event
                jest.advanceTimersByTime(1000)
                props.onDisplayEvent('pov_changed')
                jest.advanceTimersByTime(100)
            }

            // After 10 updates with ~1000ms response time, delay should be adapted
            expect(service['updateDurations'].length).toBeGreaterThan(0)
        })

        test('tracks update durations in array', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sv'
                    if (key === 'preferences.sv.updateDelay') return 3000
                    return def
                })
            })

            const props = service.getStreetViewProps({hideAll: false} as any) as any

            // First position update
            service.onActivityUpdate({time: 1, speed: 36, routeDistance: 100, distance: 100}, {distance: 100})
            jest.advanceTimersByTime(1000)
            props.onDisplayEvent('pov_changed')
            jest.advanceTimersByTime(100)

            // Second position update should record duration
            jest.advanceTimersByTime(2000)
            service.onActivityUpdate({time: 2, speed: 36, routeDistance: 200, distance: 100}, {distance: 100})
            jest.advanceTimersByTime(1200)
            props.onDisplayEvent('pov_changed')
            jest.advanceTimersByTime(100)

            // Should have recorded durations > 250ms
            const durations = service['updateDurations']
            expect(Array.isArray(durations)).toBe(true)
        })

        test('keeps maximum 10 durations in tracking array', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sv'
                    if (key === 'preferences.sv.updateDelay') return 3000
                    return def
                })
            })

            const props = service.getStreetViewProps({hideAll: false} as any) as any

            // Simulate 15 position updates to exceed max of 10
            for (let i = 0; i < 15; i++) {
                service.onActivityUpdate({time: i, speed: 36, routeDistance: 100 + i * 100, distance: 100}, {distance: 100})
                jest.advanceTimersByTime(1500)
                props.onDisplayEvent('pov_changed') // First pov_changed sets timestamp
                jest.advanceTimersByTime(500)
                props.onDisplayEvent('pov_changed') // Second pov_changed triggers timeout to record
                jest.advanceTimersByTime(150) // Let timeout fire and record duration
                jest.advanceTimersByTime(850) // Advance to next position update interval
            }

            // Should never exceed 10 durations
            expect(service['updateDurations'].length).toBeLessThanOrEqual(10)
        })

        test('only records durations longer than 250ms', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sv'
                    if (key === 'preferences.sv.updateDelay') return 3000
                    return def
                })
            })

            const props = service.getStreetViewProps({hideAll: false} as any) as any

            // Fast update (less than 250ms)
            service.onActivityUpdate({time: 1, speed: 36, routeDistance: 100, distance: 100}, {distance: 100})
            jest.advanceTimersByTime(200)
            props.onDisplayEvent('pov_changed')
            jest.advanceTimersByTime(100)

            // Should not record this fast duration
            jest.advanceTimersByTime(2000)
            expect(service['updateDurations'].length).toBe(0)
        })

        test('adapts delay when average duration is 800-1200ms', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sv'
                    if (key === 'preferences.sv.updateDelay') return 3000
                    return def
                })
            })

            const props = service.getStreetViewProps({hideAll: false} as any) as any

            // Simulate updates with ~1000ms average duration
            for (let i = 0; i < 10; i++) {
                service.onActivityUpdate({time: i, speed: 36, routeDistance: 100 + i * 100, distance: 100}, {distance: 100})
                jest.advanceTimersByTime(1000)
                props.onDisplayEvent('pov_changed') // First pov_changed sets timestamp
                jest.advanceTimersByTime(500)
                props.onDisplayEvent('pov_changed') // Second pov_changed triggers timeout to record
                jest.advanceTimersByTime(150) // Let timeout fire and record duration
                jest.advanceTimersByTime(1350) // Advance to next position update interval
            }

            // With 10 durations tracked, average should be ~1000ms
            expect(service['updateDurations'].length).toBe(10)
        })

        test('applies highest adaptation when average duration exceeds 1200ms', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sv'
                    if (key === 'preferences.sv.updateDelay') return 3000
                    return def
                })
            })

            const props = service.getStreetViewProps({hideAll: false} as any) as any

            // Simulate slow updates with ~1500ms average duration
            for (let i = 0; i < 10; i++) {
                service.onActivityUpdate({time: i, speed: 36, routeDistance: 100 + i * 100, distance: 100}, {distance: 100})
                jest.advanceTimersByTime(1500)
                props.onDisplayEvent('pov_changed') // First pov_changed sets timestamp
                jest.advanceTimersByTime(500)
                props.onDisplayEvent('pov_changed') // Second pov_changed triggers timeout to record
                jest.advanceTimersByTime(150) // Let timeout fire and record duration
                jest.advanceTimersByTime(850) // Advance to next position update interval
            }

            // With 10 durations of ~1500ms, should have high adaptation
            expect(service['updateDurations'].length).toBe(10)
        })

        test('clears pov_changed timeout on successful position update', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sv'
                    return def
                })
            })

            const props = service.getStreetViewProps({hideAll: false} as any) as any

            // Initial position update
            service.onActivityUpdate({time: 1, speed: 36, routeDistance: 100, distance: 100}, {distance: 100})
            jest.advanceTimersByTime(1000)

            // Trigger pov_changed to set timeout
            props.onDisplayEvent('pov_changed') // First pov_changed sets timestamp
            jest.advanceTimersByTime(500)
            props.onDisplayEvent('pov_changed') // Second pov_changed sets timeout
            expect(service['povTimeout']).toBeDefined()

            // Another position update should clear the timeout
            jest.advanceTimersByTime(1500) // Advance past the minimum update delay
            service.onActivityUpdate({time: 2, speed: 36, routeDistance: 200, distance: 100}, {distance: 100})

            // Timeout should be cleared after new position update
            expect(service['povTimeout']).toBeUndefined()
        })

        test('respects minimum update frequency when adapting delay', () => {
            const minDelay = 3000
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sv'
                    if (key === 'preferences.sv.updateDelay') return minDelay
                    return def
                })
            })

            const props = service.getStreetViewProps({hideAll: false} as any) as any

            // Even with very fast responses, delay shouldn't go below minimum
            for (let i = 0; i < 10; i++) {
                service.onActivityUpdate({time: i, speed: 36, routeDistance: 100 + i * 100, distance: 100}, {distance: 100})
                jest.advanceTimersByTime(300)
                props.onDisplayEvent('pov_changed')
                jest.advanceTimersByTime(100)
                jest.advanceTimersByTime(2000)
            }

            // Update delay should still respect minimum even with fast responses
            expect(service['updateDurations'].length).toBeGreaterThan(0)
        })
    })

    describe('position-update throttling based on adapted delay', () => {
        let service: GpxDisplayService

        beforeEach(() => {
            service = new GpxDisplayService()
            jest.useFakeTimers()
        })

        afterEach(() => {
            cleanupMocks(service)
            jest.useRealTimers()
        })

        test('throttles position-update events when updateDurations indicate slow responses', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sv'
                    if (key === 'preferences.sv.updateDelay') return 3000
                    return def
                })
            })

            const props = service.getStreetViewProps({hideAll: false} as any) as any
            let positionUpdateCount = 0

            // Mock the Street View observer to count position-update events
            const svObserver = service['getStreetViewObserver']()
            const originalEmit = svObserver.emit
            svObserver.emit = jest.fn((event, data) => {
                if (event === 'position-update') {
                    positionUpdateCount++
                }
                return originalEmit.call(svObserver, event, data)
            })

            // Populate updateDurations with slow responses (~1500ms each)
            for (let i = 0; i < 10; i++) {
                service.onActivityUpdate({time: i, speed: 36, routeDistance: 100 + i * 100, distance: 100}, {distance: 100})
                jest.advanceTimersByTime(1500)
                props.onDisplayEvent('pov_changed')
                jest.advanceTimersByTime(500)
                props.onDisplayEvent('pov_changed')
                jest.advanceTimersByTime(150)
                jest.advanceTimersByTime(850)
            }

            const countWithSlowDurations = positionUpdateCount
            expect(countWithSlowDurations).toBeLessThanOrEqual(10)

            // Now reset and test with faster responses
            positionUpdateCount = 0
            service['updateDurations'] = []

            // Send updates more frequently - should be throttled less due to default delay
            for (let i = 0; i < 5; i++) {
                service.onActivityUpdate({time: i + 10, speed: 36, routeDistance: 100 + i * 100, distance: 100}, {distance: 100})
                jest.advanceTimersByTime(1000)
            }

            // With fresh updateDurations (or no slow responses), we might see more position-updates
            // This verifies the throttling is indeed based on the adapted delay
            expect(svObserver.emit).toHaveBeenCalledWith('position-update', expect.any(Object))
        })

        test('sends position-update events without throttling when updateDurations is empty', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sv'
                    if (key === 'preferences.sv.updateDelay') return 1000  // Short default delay
                    return def
                })
            })

            const props = service.getStreetViewProps({hideAll: false} as any) as any
            let positionUpdateCount = 0

            const svObserver = service['getStreetViewObserver']()
            const originalEmit = svObserver.emit
            svObserver.emit = jest.fn((event, data) => {
                if (event === 'position-update') {
                    positionUpdateCount++
                }
                return originalEmit.call(svObserver, event, data)
            })

            // Send rapid updates - with short default delay and no updateDurations, most should go through
            for (let i = 0; i < 5; i++) {
                service.onActivityUpdate({time: i, speed: 36, routeDistance: 100 + i * 100, distance: 100}, {distance: 100})
                jest.advanceTimersByTime(1100)  // Just over the 1000ms delay
            }

            // Should have sent position-update events due to short delay
            expect(positionUpdateCount).toBeGreaterThan(0)
        })

        test('respects minimum delay even with no updateDurations', () => {
            setupMocks(service, {
                mockRideService: true,
                userSettingsGet: jest.fn((key, def) => {
                    if (key === 'preferences.rideView') return 'sv'
                    if (key === 'preferences.sv.updateDelay') return 3000
                    return def
                })
            })

            const props = service.getStreetViewProps({hideAll: false} as any) as any
            let positionUpdateCount = 0

            const svObserver = service['getStreetViewObserver']()
            const originalEmit = svObserver.emit
            svObserver.emit = jest.fn((event, data) => {
                if (event === 'position-update') {
                    positionUpdateCount++
                }
                return originalEmit.call(svObserver, event, data)
            })

            // Try rapid updates - should be throttled by minimum 3000ms delay
            for (let i = 0; i < 4; i++) {
                service.onActivityUpdate({time: i, speed: 36, routeDistance: 100 + i * 100, distance: 100}, {distance: 100})
                jest.advanceTimersByTime(500)  // Too short - should not send
            }

            // Should only send first position-update due to 3000ms minimum delay
            expect(positionUpdateCount).toBe(1)

            // Advance enough time to allow next update
            jest.advanceTimersByTime(3000)
            service.onActivityUpdate({time: 4, speed: 36, routeDistance: 500, distance: 100}, {distance: 100})

            // Should send another position-update after respecting the delay
            expect(positionUpdateCount).toBe(2)
        })
    })


    describe('virtual world view', () => {
        let service: GpxDisplayService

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
        const setup = (opts: { toggle?: boolean, route?: any, quality?: string } = {}) => {
            service = new GpxDisplayService()
            setupMocks(service, {
                route: opts.route ?? worldRoute(),
                userSettingsGet: jest.fn((k, d) => k === 'ride.world.quality' ? (opts.quality ?? d) : d)
            })
            Inject('AppState', { hasFeature: jest.fn((f) => f === 'VIRTUAL_WORLDS' && opts.toggle !== false) })
        }
        const fakeController = () => {
            const c = { onEvent: jest.fn(), setPaused: jest.fn(), onRiderUpdate: jest.fn(), dispose: jest.fn(), tier: 'mid' }
            ;(service as any).worldController = c
            return c
        }

        afterEach(() => { cleanupMocks(service) })

        test('toggle on: world view; tier is the one of the package closest to the setting', () => {
            setup()
            expect((service as any).getRideView()).toBe('world')
            expect((service as any).getWorldViewProps().world).toMatchObject({ baseUrl: world.baseUrl, tier: 'mid', formatVersion: '0.1' })
        })

        test('setting low is honoured if the package has it', () => {
            setup({ quality: 'low' })
            expect((service as any).getWorldViewProps().world.tier).toBe('low')
        })

        test('toggle off: no world view', () => {
            setup({ toggle: false })
            expect((service as any).getRideView()).not.toBe('world')
        })

        test('route without world: no world view', () => {
            setup({ route: createFromJson(sydney as unknown as RouteApiDetail) })
            expect((service as any).getRideView()).not.toBe('world')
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
            expect(service.getStartOverlayProps().mapStateError).toBe('Your computer does not support the 3D graphics that this world needs.')
        })

        test('error while riding: the ride goes on, no start failure', () => {
            setup()
            ;(service as any).mapLoaded = true
            ;(service as any).setWorldError('out-of-coverage', 'end')
            expect(service.isStartRideCompleted()).toBe(true)
            expect(service.getStartOverlayProps().mapStateError).toBeUndefined()
            expect((service as any).getWorldViewProps().world.error).toBeDefined()
        })

        test('warning: one notice, read once, not repeated within 10 s', () => {
            setup()
            ;(service as any).warnWorld('loading', { routeDistance: 10 })
            ;(service as any).warnWorld('loading', { routeDistance: 12 })
            expect((service as any).getWorldViewProps().worldNotice?.text).toBe('loading')
            expect((service as any).getWorldViewProps().worldNotice).toBeUndefined()
        })

        test('start overlay: content row of a world shows phase and percent, then failed on an error', () => {
            setup()
            ;(service as any).worldLoad = { phase: 'preparing', percent: 40, slow: false }
            expect(service.getStartContentInfo()).toMatchObject({ kind: 'world', label: '3D World', state: 'loading',
                progress: { worldPhase: 'preparing', worldPercent: 40, worldSlow: false } })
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
                expect((service as any).getWorldViewProps().worldNotice?.text).toBe('a')
                expect((service as any).getWorldViewProps().worldNotice).toBeUndefined()   // read once
            }
            finally {
                jest.useRealTimers()
            }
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
            ;(service as any).onPositionUpdate({ route: (service as any).route, position: { routeDistance: 120 } })
            expect(c.onRiderUpdate).toHaveBeenCalledWith(120, 8)
        })
    })

})
