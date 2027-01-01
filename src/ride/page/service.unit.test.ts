import { Inject } from "../../base/decorators"
import { Observer } from "../../base/types/observer"
import { Workout } from "../../workouts/base/model"
import { RidePageService, getRidePageService } from "./service"

let MockRideDisplay
let MockWorkoutRide
let MockActivityRide
let MockAppState
let MockBindings
let MockOnlineStatusMonitoring
let MockUserSettings
let MockDeviceConfiguration
let MockRouteVideoAvailability
let MockRouteVideoPageActions
let MockRouteList

// The row shape as returned by ActivityRideService.getPrevRidesListDisplay(), before
// RidePageService maps it to PrevRidesRowProps.
const makePrevRideRow = (overrides: Record<string, unknown> = {}) => ({
    position: 1,
    title: '8/1/2026',
    tsStart: 1000,
    timeGap: '+0:08',
    distanceGap: '12m',
    speed: 24.5,
    power: 180,
    heartrate: 140,
    avatar: { shirt: 'red', helmet: 'blue' },
    lat: 51.1,
    lng: 6.2,
    ...overrides
})

// The row shape as emitted by ActiveRidesService's observer 'update' event
// (ActiveRideListDisplayItem), before RidePageService maps it to NearbyRiderRowProps.
const makeActiveRideRow = (overrides: Record<string, unknown> = {}) => ({
    isUser: false,
    isPaused: false,
    name: 'Jane',
    distance: { value: 1.2, unit: 'km' },
    diffDistance: { value: 45, unit: 'm' },
    power: 180,
    mpower: 175,
    speed: { value: 32.5, unit: 'km/h' },
    avatar: { shirt: 'red', helmet: 'blue', gender: 'F' },
    lat: 51.1,
    lng: 6.2,
    ...overrides
})

const makeCurrentWorkout = () => new Workout({
    type: 'workout', name: 'Test Workout',
    steps: [
        { type: 'step', duration: 60, steady: true, power: { type: 'watt', min: 200, max: 200 } },
        { type: 'step', duration: 120, steady: true, power: { type: 'watt', min: 150, max: 150 } },
        { type: 'step', duration: 90, steady: true, power: { type: 'watt', min: 100, max: 100 } }
    ]
})

const setupMocks = (rideType: string = 'GPX') => {
    MockRideDisplay = {
        init: jest.fn(),
        start: jest.fn(),
        stop: jest.fn().mockResolvedValue(undefined),
        pause: jest.fn(),
        resume: jest.fn(),
        onBackground: jest.fn(),
        onForeground: jest.fn(),
        backward: jest.fn(),
        forward: jest.fn(),
        getWorkoutPosition: jest.fn().mockReturnValue(undefined),
        restoreWorkoutPosition: jest.fn().mockReturnValue(true),
        isLastWorkoutStep: jest.fn().mockReturnValue(false),
        stopWorkout: jest.fn(),
        retryStart: jest.fn(),
        startWithMissingSensors: jest.fn(),
        startWithMapFallback: jest.fn(),
        cancelStart: jest.fn().mockResolvedValue(undefined),
        getObserver: jest.fn(),
        getRideType: jest.fn().mockReturnValue(rideType),
        getState: jest.fn().mockReturnValue('Idle'),
        getStartOverlayProps: jest.fn().mockReturnValue({ mode: rideType, rideState: 'Idle', devices: [], readyToStart: false }),
        getDisplayProperties: jest.fn().mockReturnValue({ state: 'Idle' }),
        adjustDevicePower: jest.fn(),
        getRideModeService: jest.fn().mockReturnValue(undefined),
        onRideViewNoticeAction: jest.fn(),
        onRideViewNoticeClosed: jest.fn(),
        setRideViewReminder: jest.fn(),
        getRideViewRestrictionDialogProps: jest.fn().mockReturnValue({ title: 'dialog', body: '', options: [], reminder: { label: 'r', checked: true } }),
        discardSimulatedRide: jest.fn().mockResolvedValue(true)
    }
    MockWorkoutRide = {
        getObserver: jest.fn(),
        getDashboardDisplayProperties: jest.fn().mockReturnValue({}),
        getCurrentLimits: jest.fn(),
        powerUp: jest.fn(),
        powerDown: jest.fn(),
        getLoadButtonMode: jest.fn().mockReturnValue('power'),
        inUse: jest.fn().mockReturnValue(false)
    }
    MockActivityRide = {
        getActivity: jest.fn().mockReturnValue({ logs: [], time: 0 }),
        getCurrentValues: jest.fn().mockReturnValue({ cadence: 0 }),
        getPrevRidesListDisplay: jest.fn().mockReturnValue([]),
        getSaveState: jest.fn().mockReturnValue('unsaved')
    }
    MockAppState = {
        hasFeature: jest.fn().mockReturnValue(true),
        getState: jest.fn(),
        setState: jest.fn(),
        getPersistedState: jest.fn(),
        setPersistedState: jest.fn()
    }
    MockBindings = {
        ui: { openPage: jest.fn() },
        appInfo: { getChannel: jest.fn().mockReturnValue('desktop') },
        secret: undefined
    }
    MockOnlineStatusMonitoring = {
        onlineStatus: true
    }
    MockUserSettings = {
        get: jest.fn((_key: string, defValue: unknown) => defValue),
        set: jest.fn()
    }
    MockDeviceConfiguration = {
        on: jest.fn(),
        off: jest.fn()
    }
    // Defaults mirror an unsupported platform (no fileAccess binding): 'unknown' state gates
    // nothing, and every action is a safe no-op - individual tests override per case.
    MockRouteVideoAvailability = {
        isSupported: jest.fn().mockReturnValue(false),
        getStatus: jest.fn().mockReturnValue({ state: 'unknown', isICloud: false, fileCount: 0, notDownloadedCount: 0, confirmedThisSession: false }),
        getStartOverlayReason: jest.fn().mockReturnValue(undefined),
        onRideStarted: jest.fn(),
        setActiveRidePaths: jest.fn(),
        onRideLeft: jest.fn().mockResolvedValue(undefined),
        onForeground: jest.fn().mockResolvedValue(undefined),
        getRideRemovalNotice: jest.fn().mockReturnValue(undefined)
    }
    MockRouteVideoPageActions = {
        onVideoKeepInstead: jest.fn()
    }
    MockRouteList = {
        getSelected: jest.fn().mockReturnValue(undefined),
        getCard: jest.fn()
    }

    Inject('RideDisplay', MockRideDisplay)
    Inject('WorkoutRide', MockWorkoutRide)
    Inject('ActivityRide', MockActivityRide)
    Inject('AppState', MockAppState)
    Inject('Bindings', MockBindings)
    Inject('OnlineStatusMonitoring', MockOnlineStatusMonitoring)
    Inject('UserSettings', MockUserSettings)
    Inject('DeviceConfiguration', MockDeviceConfiguration)
    Inject('RouteVideoAvailability', MockRouteVideoAvailability)
    Inject('RouteVideoPageActions', MockRouteVideoPageActions)
    Inject('RouteList', MockRouteList)
    // the clock follows the (faked) system time
    Inject('Clock', { getElapsedMs: () => Date.now() })
}

const resetMocks = () => {
    Inject('RideDisplay', null)
    Inject('WorkoutRide', null)
    Inject('ActivityRide', null)
    Inject('AppState', null)
    Inject('Bindings', null)
    Inject('OnlineStatusMonitoring', null)
    Inject('UserSettings', null)
    Inject('DeviceConfiguration', null)
    Inject('RouteVideoAvailability', null)
    Inject('RouteVideoPageActions', null)
    Inject('RouteList', null)
    Inject('Clock', null)
}

// flush the microtask queue so that already-settled promises' .then() handlers get to run
const flushPromises = () => new Promise<void>(resolve => setImmediate(resolve))

describe('RidePageService', () => {

    let s: RidePageService

    beforeEach(() => {
        setupMocks()
        s = new RidePageService()
        s.logError = jest.fn()
    })

    afterEach(() => {
        resetMocks()
        s.reset()
        jest.useRealTimers()
    })

    describe('getRidePageService', () => {
        test('returns the same singleton instance across repeated calls', () => {
            const a = getRidePageService()
            const b = getRidePageService()
            expect(a).toBe(b)
        })
    })

    describe('openPage (Video/GPX)', () => {

        it('does not start the ride before init() has resolved (race condition regression)', async () => {

            let resolveInit: () => void
            const initPromise = new Promise<Observer>(resolve => {
                resolveInit = () => resolve(new Observer())
            })
            MockRideDisplay.init.mockReturnValue(initPromise)

            s.openPage()

            // init() was triggered, but start() must not have run yet - it depends on state
            // that init() (via closePrevRide()) is still in the process of setting up
            expect(MockRideDisplay.init).toHaveBeenCalled()
            expect(MockRideDisplay.start).not.toHaveBeenCalled()

            // let a few microtask turns pass while init() is still pending - start() must
            // continue to not have been called
            await flushPromises()
            await flushPromises()
            expect(MockRideDisplay.start).not.toHaveBeenCalled()

            // now resolve init() (simulating closePrevRide() finishing) and confirm start() runs
            resolveInit()
            await flushPromises()

            expect(MockRideDisplay.start).toHaveBeenCalledTimes(1)
        })

        it('registers ride event handlers against the observer created by init(), not a stale one', async () => {

            const staleObserver = new Observer()
            const staleHandler = jest.fn()
            staleObserver.on('state-update', staleHandler)
            MockRideDisplay.getObserver.mockReturnValue(staleObserver)

            let resolveInit: () => void
            const freshObserver = new Observer()
            const initPromise = new Promise<Observer>(resolve => {
                resolveInit = () => resolve(freshObserver)
            })
            MockRideDisplay.init.mockReturnValue(initPromise)

            s.openPage()

            // simulate init() swapping in the freshly created observer, the way
            // RideDisplayService.init() replaces this.observer after closePrevRide() resolves
            MockRideDisplay.getObserver.mockReturnValue(freshObserver)
            resolveInit()
            await flushPromises()

            // the handler bound as part of openPage() must fire on the fresh observer
            freshObserver.emit('state-update', 'Paused')
            expect(s.getPageDisplayProps().menuProps).toEqual({ showResume: true, loadControl: { visible: true, label: 'Load', buttons: { inc1: '+5W', dec1: '-5W', inc5: '+50W', dec5: '-50W' } }, showRideSettings: true , swipeLock: { locked: false } })

            // and must NOT have been (mistakenly) bound to the stale/previous observer
            expect(staleHandler).not.toHaveBeenCalled()
        })

        it('starts the ride synchronously (no init race) once the page has already been initialized via initPage()', () => {

            (s as any).isInitialized = true

            s.openPage()

            expect(MockRideDisplay.init).not.toHaveBeenCalled()
            expect(MockRideDisplay.start).toHaveBeenCalledTimes(1)
        })

        it('still returns the page observer synchronously even while init() is pending', () => {
            MockRideDisplay.init.mockReturnValue(new Promise(() => { /* never resolves in this test */ }))

            const observer = s.openPage()

            expect(observer).toBeTruthy()
            expect(MockRideDisplay.start).not.toHaveBeenCalled()
        })

        it('logs an error and does not throw if init() rejects', async () => {
            let rejectInit: (err: Error) => void
            const initPromise = new Promise<Observer>((_resolve, reject) => {
                rejectInit = reject
            })
            MockRideDisplay.init.mockReturnValue(initPromise)

            s.openPage()
            rejectInit(new Error('closePrevRide failed'))
            await flushPromises()

            expect(MockRideDisplay.start).not.toHaveBeenCalled()
            expect(s.logError).toHaveBeenCalled()
        })

    })

    describe('openPage (Workout)', () => {

        beforeEach(() => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
        })

        test('registers observer handlers and starts the ride, without re-initializing RideDisplay', () => {
            const rideObserver = new Observer()
            MockRideDisplay.getObserver.mockReturnValue(rideObserver)

            const result = s.openPage(true)

            // RideDisplayService is already initialized by RidePage.tsx's
            // getRidePageService().initPage() call before a Workout page can ever mount - calling
            // init() again here would race with start() and tear the ride back down mid-connect
            // (closePrevRide() sees the already-set observer and calls stopRide()).
            expect(MockRideDisplay.init).not.toHaveBeenCalled()
            expect(MockRideDisplay.start).toHaveBeenCalledWith(true)
            expect(result).toBeDefined()
        })

        test('never calls init() across repeated openPage calls', () => {
            MockRideDisplay.getObserver.mockReturnValue(new Observer())
            s.openPage()
            s.openPage()
            expect(MockRideDisplay.init).not.toHaveBeenCalled()
        })

        test('subscribes to the workout observer immediately if already available', () => {
            const workoutObserver = new Observer()
            MockRideDisplay.getObserver.mockReturnValue(new Observer())
            MockWorkoutRide.getObserver.mockReturnValue(workoutObserver)

            s.openPage()

            const updateSpy = jest.fn()
            s.getPageObserver().on('page-update', updateSpy)
            workoutObserver.emit('update')
            expect(updateSpy).toHaveBeenCalled()
        })

        test('defers workout-observer subscription until it becomes available on a ride state-update', () => {
            const rideObserver = new Observer()
            const workoutObserver = new Observer()
            MockRideDisplay.getObserver.mockReturnValue(rideObserver)
            MockWorkoutRide.getObserver.mockReturnValue(undefined)

            s.openPage()

            const updateSpy = jest.fn()
            s.getPageObserver().on('page-update', updateSpy)

            // workout observer becomes available only once the ride has started
            MockWorkoutRide.getObserver.mockReturnValue(workoutObserver)
            rideObserver.emit('state-update', 'Active')
            updateSpy.mockClear()

            workoutObserver.emit('step-changed')
            expect(updateSpy).toHaveBeenCalled()
        })
    })

    // Characterization tests, extended to cover both Ride and Workout against the single merged
    // class (FIXES_BACKLOG #24).
    //
    // NOTE: 'closePage does NOT unregister event handlers' below documents a known bug (closePage()
    // now always unregisters) - that one assertion is expected to have flipped, not remain a
    // permanent regression guard.
    describe('closePage', () => {
        test('stops the ride, clears menuProps, and resets init/observer state', () => {
            s.openPage()
            s.onPause()
            expect(s.getPageDisplayProps().menuProps).not.toBeNull()

            s.closePage()

            expect(MockRideDisplay.stop).toHaveBeenCalled()
            expect(s.getPageDisplayProps().menuProps).toBeNull()
        })

        // FIXES_BACKLOG #24, bug 1/2 (fixed): closePage() always unregisters handlers now, unlike
        // the pre-fix RidePageService.closePage() - was previously left registered, so a stale
        // RideDisplayService-observer listener from a closed page could still mutate state on the
        // next ride.
        test('unregisters event handlers, so a stale ride observer can no longer mutate state after close', () => {
            const rideObserver = new Observer()
            MockRideDisplay.getObserver.mockReturnValue(rideObserver);
            (s as any).isInitialized = true // skip the async init dance so handlers register synchronously
            s.openPage()

            s.closePage()

            rideObserver.emit('state-update', 'Paused')
            expect(s.getPageDisplayProps().menuProps).toBeNull()
        })

        test('logs and swallows errors', () => {
            MockRideDisplay.stop.mockImplementation(() => { throw new Error('boom') })
            expect(() => s.closePage()).not.toThrow()
            expect(s.logError).toHaveBeenCalled()
        })

        test('Workout: stops the ride and unregisters both ride and workout observer handlers', () => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
            const rideObserver = new Observer()
            const workoutObserver = new Observer()
            MockRideDisplay.getObserver.mockReturnValue(rideObserver)
            MockWorkoutRide.getObserver.mockReturnValue(workoutObserver)
            s.openPage()

            s.closePage()

            expect(MockRideDisplay.stop).toHaveBeenCalled()

            const updateSpy = jest.fn()
            s.getPageObserver()?.on('page-update', updateSpy)
            rideObserver.emit('state-update', 'Active')
            workoutObserver.emit('update')
            expect(updateSpy).not.toHaveBeenCalled()
        })
    })

    // §4.5.1 - the route-ends-first mid-ride transition (RideDisplayService.onRouteCompleted()
    // flips the ride type to 'Workout' and emits 'view-changed'). RidePageService bridges that to
    // 'ride-type-update' on the page observer (the event all three mobile ride pages already
    // subscribe to) and guards the resulting page-component swap so it doesn't tear the still-
    // running ride down.
    describe('view transition (route-ends-first, §4.5.1)', () => {

        test("'view-changed' on the ride observer re-emits 'ride-type-update' with the new ride type, and arms viewTransition", () => {
            const rideObserver = new Observer();
            MockRideDisplay.getObserver.mockReturnValue(rideObserver);
            (s as any).isInitialized = true // skip the async init dance so handlers register synchronously
            s.openPage()

            const typeUpdateSpy = jest.fn()
            s.getPageObserver().on('ride-type-update', typeUpdateSpy)

            // the domain side has already flipped by the time 'view-changed' fires
            MockRideDisplay.getRideType.mockReturnValue('Workout')
            rideObserver.emit('view-changed')

            expect(typeUpdateSpy).toHaveBeenCalledWith('Workout')
            expect((s as any).viewTransition).toBe(true)
        })

        test('closePage() during a viewTransition does not stop the ride, and clears the flag', () => {
            const rideObserver = new Observer();
            MockRideDisplay.getObserver.mockReturnValue(rideObserver);
            (s as any).isInitialized = true
            s.openPage()

            MockRideDisplay.getRideType.mockReturnValue('Workout')
            rideObserver.emit('view-changed')
            expect((s as any).viewTransition).toBe(true)

            s.closePage()

            expect(MockRideDisplay.stop).not.toHaveBeenCalled()
            // closePage() swallows the whole close while the flag is set - it stays set for the
            // matching openPage() below, not cleared here.
            expect((s as any).viewTransition).toBe(true)
        })

        test('the matching openPage() returns early: no init()/start(), flag cleared, page repainted', () => {
            const rideObserver = new Observer();
            MockRideDisplay.getObserver.mockReturnValue(rideObserver);
            (s as any).isInitialized = true
            s.openPage()

            MockRideDisplay.getRideType.mockReturnValue('Workout')
            rideObserver.emit('view-changed')
            s.closePage() // outgoing page's unmount effect - suppressed

            MockRideDisplay.init.mockClear()
            MockRideDisplay.start.mockClear()

            const updateSpy = jest.fn()
            s.getPageObserver().on('page-update', updateSpy)

            const result = s.openPage()

            expect(MockRideDisplay.init).not.toHaveBeenCalled()
            expect(MockRideDisplay.start).not.toHaveBeenCalled()
            expect((s as any).viewTransition).toBe(false)
            expect(updateSpy).toHaveBeenCalled()
            expect(result).toBe(s.getPageObserver())
        })

        test('re-subscribes to the workout observer on the transitioned-to openPage(), so workout updates keep repainting the page', () => {
            const rideObserver = new Observer()
            const workoutObserver = new Observer();
            MockRideDisplay.getObserver.mockReturnValue(rideObserver);
            (s as any).isInitialized = true
            s.openPage()

            MockRideDisplay.getRideType.mockReturnValue('Workout')
            MockWorkoutRide.getObserver.mockReturnValue(workoutObserver)
            rideObserver.emit('view-changed')
            s.closePage()
            s.openPage()

            const updateSpy = jest.fn()
            s.getPageObserver().on('page-update', updateSpy)
            workoutObserver.emit('update')

            expect(updateSpy).toHaveBeenCalled()
        })

        // Defensive backstop (repo owner, 2026-08-10): start() must never run twice. The
        // viewTransition early-return above is what's supposed to make this unreachable in
        // practice - this test exercises the backstop directly, simulating a page mounting over an
        // already-live ride WITHOUT going through onViewChanged() first (viewTransition left false).
        test.each(['Started', 'Active', 'Paused'] as const)(
            'registerAndStart() logs and skips start() if the ride is already %s outside a transition',
            (state) => {
                MockRideDisplay.getState.mockReturnValue(state);
                (s as any).isInitialized = true // synchronous registerAndStart(), no async init dance

                s.openPage()

                expect(MockRideDisplay.start).not.toHaveBeenCalled()
                expect(s.logError).toHaveBeenCalledWith(expect.any(Error), 'openPage')
            }
        )

        test('does not log the backstop for a normal Idle-ride openPage()', () => {
            MockRideDisplay.getState.mockReturnValue('Idle');
            (s as any).isInitialized = true

            s.openPage()

            expect(MockRideDisplay.start).toHaveBeenCalled()
            expect(s.logError).not.toHaveBeenCalled()
        })
    })

    describe('pausePage / resumePage', () => {
        beforeEach(() => { jest.useFakeTimers() })

        test('pausePage() starts a background grace timer that auto-pauses a Video/GPX ride as "user"', () => {
            s.pausePage()
            jest.advanceTimersByTime(300000)
            expect(MockRideDisplay.pause).toHaveBeenCalledWith('user')
        })

        test('pausePage() starts a background grace timer that auto-pauses a Workout ride as "device"', () => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
            s.pausePage()
            jest.advanceTimersByTime(300000)
            expect(MockRideDisplay.pause).toHaveBeenCalledWith('device')
        })

        test('the ride is told when the app goes to the background and comes back', async () => {
            await s.pausePage()
            expect(MockRideDisplay.onBackground).toHaveBeenCalledTimes(1)
            expect(MockRideDisplay.onForeground).not.toHaveBeenCalled()

            await s.resumePage()
            expect(MockRideDisplay.onForeground).toHaveBeenCalledTimes(1)
        })

        test('resumePage() cancels the grace timer before it fires', () => {
            s.pausePage()
            s.resumePage()
            jest.advanceTimersByTime(300000)
            expect(MockRideDisplay.pause).not.toHaveBeenCalled()
        })

        test('pausePage() resets isInitialized, forcing the next openPage() through the init dance again', async () => {
            (s as any).isInitialized = true

            await s.pausePage()

            expect((s as any).isInitialized).toBe(false)
        })

        test('a second pausePage() call does not orphan the first timer (iOS fires both inactive and background)', () => {
            s.pausePage()
            s.pausePage()
            s.resumePage()
            jest.advanceTimersByTime(300000)

            expect(MockRideDisplay.pause).not.toHaveBeenCalled()
        })

        test('once the grace timer fires, a later resumePage() does not throw and leaves no pending timer', () => {
            s.pausePage()
            jest.advanceTimersByTime(300000)
            expect(MockRideDisplay.pause).toHaveBeenCalled()

            expect(() => s.resumePage()).not.toThrow()
            expect((s as any).backgroundTimer).toBeUndefined()
        })
    })

    describe('getRideObserver', () => {
        test('returns null before any ride observer exists', () => {
            MockRideDisplay.getObserver.mockReturnValue(undefined)
            expect(s.getRideObserver()).toBeNull()
        })

        test('returns the ride observer once available', () => {
            const rideObserver = new Observer()
            MockRideDisplay.getObserver.mockReturnValue(rideObserver)
            expect(s.getRideObserver()).toBe(rideObserver)
        })
    })

    describe('getRideType', () => {
        test('delegates to RideDisplay.getRideType()', () => {
            MockRideDisplay.getRideType.mockReturnValue('Video')
            expect(s.getRideType()).toBe('Video')
        })
    })

    describe('getPageDisplayProps - Video/GPX', () => {
        test('Video ride type -> video-specific props', () => {
            MockRideDisplay.getRideType.mockReturnValue('Video')
            MockRideDisplay.getState.mockReturnValue('Active')
            MockRideDisplay.getDisplayProperties.mockReturnValue({ state: 'Active', video: { id: 'v1' }, route: { id: 'r1' } })

            const props: any = s.getPageDisplayProps()

            expect(props.rideType).toBe('Video')
            expect(props.rideState).toBe('Active')
            expect(props.video).toEqual({ id: 'v1' })
            expect(props.startOverlayProps).toBeNull() // not starting/idle/error
        })

        test('GPX ride type -> gpx-specific props', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockRideDisplay.getState.mockReturnValue('Idle')
            MockRideDisplay.getDisplayProperties.mockReturnValue({ state: 'Idle', rideView: 'map' })

            const props: any = s.getPageDisplayProps()

            expect(props.rideType).toBe('GPX')
            expect(props.rideView).toBe('map')
            expect(props.startOverlayProps).toEqual({ mode: 'GPX', rideState: 'Idle', devices: [], readyToStart: false, gestureLegend: 'swipes' })
        })

        test.each(['Video', 'GPX'])('%s ride: the autosave notice of the ride is passed on', (rideType) => {
            MockRideDisplay.getRideType.mockReturnValue(rideType)
            MockRideDisplay.getState.mockReturnValue('Active')
            MockRideDisplay.getDisplayProperties.mockReturnValue({ state: 'Active', autosaveNotice: { ts: 1234 } })

            const props: any = s.getPageDisplayProps()

            expect(props.autosaveNotice).toEqual({ ts: 1234 })
        })

        test('Video ride: the notice about a slow connection is passed on', () => {
            MockRideDisplay.getRideType.mockReturnValue('Video')
            MockRideDisplay.getState.mockReturnValue('Active')
            MockRideDisplay.getDisplayProperties.mockReturnValue({ state: 'Active', slowConnectionNotice: { ts: 1234 } })

            const props: any = s.getPageDisplayProps()

            expect(props.slowConnectionNotice).toEqual({ ts: 1234 })
        })

        test('unknown/unsupported ride type -> error fallback props', () => {
            MockRideDisplay.getRideType.mockReturnValue('Free-Ride')

            const props = s.getPageDisplayProps()

            expect(props.rideState).toBe('Error')
            expect(props.rideType).toBeNull()
        })

        test('getRideDisplay() throwing -> error fallback props, no throw', () => {
            MockRideDisplay.getRideType.mockImplementation(() => { throw new Error('boom') })
            expect(() => s.getPageDisplayProps()).not.toThrow()
            expect(s.getPageDisplayProps().rideState).toBe('Error')
        })
    })

    describe('getPageDisplayProps - Workout', () => {

        beforeEach(() => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
        })

        // getPageDisplayProps() only ever reaches getWorkoutRideDisplayProps() when
        // getRideDisplay().getRideType() is already 'Workout' (see the switch there) - this
        // guard is defensive protection against a direct call (or a rideType race) rather than
        // something reachable through the public getPageDisplayProps() switch, so it's exercised
        // directly here rather than via getPageDisplayProps().
        test('wrong ride type -> falls back to error props and logs', () => {
            MockRideDisplay.getRideType.mockReturnValue('Video')

            const props = (s as any).getWorkoutRideDisplayProps()

            expect(props.rideState).toBe('Error')
            expect(s.logError).toHaveBeenCalled()
        })

        test('the autosave notice of the ride is passed on', () => {
            MockRideDisplay.getDisplayProperties.mockReturnValue({ workout: makeCurrentWorkout(), state: 'Active', autosaveNotice: { ts: 1234 } })
            MockRideDisplay.getState.mockReturnValue('Active')
            MockWorkoutRide.getDashboardDisplayProperties.mockReturnValue({ title: 'Test Workout', ftp: 250, mode: null })
            MockWorkoutRide.getCurrentLimits.mockReturnValue(undefined)
            MockActivityRide.getActivity.mockReturnValue({ logs: [], time: 70 })

            const props: any = s.getPageDisplayProps()

            expect(props.autosaveNotice).toEqual({ ts: 1234 })
        })

        test('composes base + workout + graph + steps + dashboard from the live services', () => {
            const current = makeCurrentWorkout()
            MockRideDisplay.getDisplayProperties.mockReturnValue({ workout: current, state: 'Active' })
            MockRideDisplay.getState.mockReturnValue('Active')
            MockWorkoutRide.getDashboardDisplayProperties.mockReturnValue({
                title: 'Test Workout', ftp: 250, mode: null, canShowBackward: true, canShowForward: true
            })
            MockWorkoutRide.getCurrentLimits.mockReturnValue({
                time: 70, duration: 120, remaining: 50, targetPower: 150, minPower: 150, maxPower: 150,
                step: { type: 'step', duration: 120, steady: true, power: { type: 'watt', min: 150, max: 150 } }
            })
            MockActivityRide.getActivity.mockReturnValue({ logs: [], time: 70 })

            const props = s.getPageDisplayProps()

            expect(props.title).toBe('Test Workout')
            expect(props.rideState).toBe('Active')
            expect(props.rideType).toBe('Workout')
            expect(props.startOverlayProps).toBeNull()

            expect(props.dashboard).toEqual({ text: '150W for 2min - Test Workout', mode: null })

            expect(props.steps.previous).toEqual({ label: '200W', targetPower: 200, duration: 60, remaining: null, isCurrent: false })
            expect(props.steps.current).toEqual({ label: '150W', targetPower: 150, duration: 120, remaining: 50, isCurrent: true })
            expect(props.steps.upcoming).toEqual([
                { label: '100W', targetPower: 100, duration: 90, remaining: null, isCurrent: false }
            ])
            expect(props.steps.hasMore).toBe(false)

            expect(props.graph.ftp).toBe(250)
            expect(props.graph.ftpLine).toBe(250)
            expect(props.graph.domain.x).toEqual([0, 270])
            expect(props.graph.domain.y[0]).toBe(0)
            expect(props.graph.domain.y[1]).toBeCloseTo(220)
            expect(props.graph.bars).toEqual([
                { x0: 0, x: 60, y: 200, y0: 0, zone: 3 },
                { x0: 60, x: 180, y: 150, y0: 0, zone: 2 },
                { x0: 180, x: 270, y: 100, y0: 0, zone: 1 }
            ])
        })

        // Regression (FIXES_BACKLOG #13): WorkoutRide.getStepTitle() is now platform-aware - on
        // mobile it never includes the workout name to begin with (desktop/web still gets it
        // prefixed, see WorkoutRide.unit.test.ts), so the page service no longer needs to
        // transform `title` at all; both the `title` prop and the dashboard line just consume it
        // as-is.
        test('passes the mobile-formatted title and dashboard text through unchanged', () => {
            const current = makeCurrentWorkout()
            MockRideDisplay.getDisplayProperties.mockReturnValue({ workout: current, state: 'Active' })
            MockRideDisplay.getState.mockReturnValue('Active')
            MockWorkoutRide.getDashboardDisplayProperties.mockReturnValue({
                workout: { name: 'VO2 Max Intervals' },
                title: 'Sprint(2/5)',
                ftp: 250, mode: null, canShowBackward: true, canShowForward: true
            })
            MockWorkoutRide.getCurrentLimits.mockReturnValue({
                time: 70, duration: 120, remaining: 50, targetPower: 150, minPower: 150, maxPower: 150,
                step: { type: 'step', duration: 120, steady: true, power: { type: 'watt', min: 150, max: 150 } }
            })
            MockActivityRide.getActivity.mockReturnValue({ logs: [], time: 70 })

            const props = s.getPageDisplayProps()

            expect(props.title).toBe('Sprint(2/5)')
            expect(props.dashboard).toEqual({ text: '150W for 2min - Sprint(2/5)', mode: null })
        })

        test('passes the "free" title through unchanged', () => {
            const current = makeCurrentWorkout()
            MockRideDisplay.getDisplayProperties.mockReturnValue({ workout: current, state: 'Active' })
            MockRideDisplay.getState.mockReturnValue('Active')
            MockWorkoutRide.getDashboardDisplayProperties.mockReturnValue({
                workout: { name: 'VO2 Max Intervals' },
                title: 'free',
                ftp: 250, mode: null, canShowBackward: true, canShowForward: true
            })
            MockWorkoutRide.getCurrentLimits.mockReturnValue({
                time: 70, duration: 120, remaining: 50, targetPower: 150, minPower: 150, maxPower: 150,
                step: { type: 'step', duration: 120, steady: true, power: { type: 'watt', min: 150, max: 150 } }
            })
            MockActivityRide.getActivity.mockReturnValue({ logs: [], time: 70 })

            const props = s.getPageDisplayProps()

            expect(props.title).toBe('free')
            expect(props.dashboard).toEqual({ text: '150W for 2min - free', mode: null })
        })

        // Regression (FIXES_BACKLOG #13 follow-up, confirmed on a real ride, .zwo IntervalsT block):
        // when the current segment AND step both have no text, WorkoutRide.getStepTitle() (mobile
        // channel) returns just the bare repeat suffix, e.g. "(1/3)" - buildDashboardLine() already
        // shows "<target> for <duration>" separately, so a bare suffix like this must attach
        // directly with no " - " separator (it isn't a standalone title).
        test('attaches a bare repeat suffix directly, with no separator', () => {
            const current = makeCurrentWorkout()
            MockRideDisplay.getDisplayProperties.mockReturnValue({ workout: current, state: 'Active' })
            MockRideDisplay.getState.mockReturnValue('Active')
            MockWorkoutRide.getDashboardDisplayProperties.mockReturnValue({
                workout: { name: 'Threshold Starter – 2x8min' },
                title: '(1/3)',
                ftp: 200, mode: null, canShowBackward: true, canShowForward: true
            })
            MockWorkoutRide.getCurrentLimits.mockReturnValue({
                time: 25, duration: 30, remaining: 5, targetPower: 180, minPower: 180, maxPower: 180,
                step: { type: 'step', duration: 30, steady: true, power: { type: 'watt', min: 180, max: 180 } }
            })
            MockActivityRide.getActivity.mockReturnValue({ logs: [], time: 25 })

            const props = s.getPageDisplayProps()

            expect(props.title).toBe('(1/3)')
            expect(props.dashboard).toEqual({ text: '180W for 30s(1/3)', mode: null })
        })

        // Regression: outside any segment, WorkoutRide.getStepTitle() (mobile channel) falls back
        // to the verbal description itself ("<target> for <duration>", no repeat context to show
        // instead) - since that's the exact same phrase buildDashboardLine() already computes, it
        // must not be appended a second time.
        test('does not duplicate the verbal description when title equals the already-computed target/duration text', () => {
            const current = makeCurrentWorkout()
            MockRideDisplay.getDisplayProperties.mockReturnValue({ workout: current, state: 'Active' })
            MockRideDisplay.getState.mockReturnValue('Active')
            MockWorkoutRide.getDashboardDisplayProperties.mockReturnValue({
                workout: { name: 'Threshold Starter – 2x8min' },
                title: '180W for 30s',
                ftp: 200, mode: null, canShowBackward: true, canShowForward: true
            })
            MockWorkoutRide.getCurrentLimits.mockReturnValue({
                time: 25, duration: 30, remaining: 5, targetPower: 180, minPower: 180, maxPower: 180,
                step: { type: 'step', duration: 30, steady: true, power: { type: 'watt', min: 180, max: 180 } }
            })
            MockActivityRide.getActivity.mockReturnValue({ logs: [], time: 25 })

            const props = s.getPageDisplayProps()

            expect(props.title).toBe('180W for 30s')
            expect(props.dashboard).toEqual({ text: '180W for 30s', mode: null })
        })

        // Regression: a ramp step's live limits collapse min===max to the instantaneous ERG
        // target (Step.calc() interpolates a single Watt value for cycling-mode control) - the
        // current-step label and dashboard text must still describe the full ramp range from the
        // raw step definition (`limits.step`), not that flattened instantaneous value.
        test('ramp step -> current label and dashboard text show the Ramp range, not the flat instantaneous target', () => {
            const current = new Workout({
                type: 'workout', name: 'Ramp Workout',
                steps: [
                    { type: 'step', duration: 600, steady: false, cooldown: false, power: { type: 'watt', min: 100, max: 140 } }
                ]
            })
            MockRideDisplay.getDisplayProperties.mockReturnValue({ workout: current, state: 'Active' })
            MockRideDisplay.getState.mockReturnValue('Active')
            MockWorkoutRide.getDashboardDisplayProperties.mockReturnValue({
                title: 'Ramp Workout', ftp: 250, mode: null, canShowBackward: false, canShowForward: true
            })
            // Step.calc() interpolates min===max===120 (the instantaneous ERG target) at the
            // halfway point of the ramp - only `step` still carries the original 100/140 range.
            MockWorkoutRide.getCurrentLimits.mockReturnValue({
                time: 300, duration: 600, remaining: 300, targetPower: 120, minPower: 120, maxPower: 120,
                step: { type: 'step', duration: 600, steady: false, cooldown: false, power: { type: 'watt', min: 100, max: 140 } }
            })
            MockActivityRide.getActivity.mockReturnValue({ logs: [], time: 300 })

            const props = s.getPageDisplayProps()

            expect(props.steps.current).toEqual({ label: 'Ramp 100-140W', targetPower: 120, duration: 600, remaining: 300, isCurrent: true })
            expect(props.dashboard).toEqual({ text: 'Ramp 100-140W for 10min - Ramp Workout', mode: null })
        })

        test('no current workout -> empty graph/steps, still returns base props', () => {
            MockRideDisplay.getDisplayProperties.mockReturnValue({ workout: undefined, state: 'Active' })

            const props = s.getPageDisplayProps()

            expect(props.graph).toEqual({ bars: [], ftp: 0, ftpLine: 0, domain: { x: [0, 0], y: [0, 0] } })
            expect(props.steps).toEqual({ previous: null, current: null, upcoming: [], hasMore: false })
        })

        // Regression (Android Vitals OOM): a malformed step duration (e.g. from a bad workout
        // import) propagates NaN through Segment.duration/bar.x. graph.domain.x must stay finite -
        // a NaN domain bound reaches the mobile graph's <Path> "d" strings, which can fatally
        // OutOfMemoryError react-native-svg's native path parser on Android.
        test('malformed step duration (NaN) does not leak into graph.domain.x', () => {
            const current = new Workout({
                type: 'workout', name: 'Corrupt Workout',
                steps: [
                    { type: 'step', duration: NaN, steady: true, power: { type: 'watt', min: 200, max: 200 } }
                ]
            })
            MockRideDisplay.getDisplayProperties.mockReturnValue({ workout: current, state: 'Active' })
            MockRideDisplay.getState.mockReturnValue('Active')
            MockWorkoutRide.getDashboardDisplayProperties.mockReturnValue({
                title: 'Corrupt Workout', ftp: 250, mode: null, canShowBackward: true, canShowForward: true
            })
            MockWorkoutRide.getCurrentLimits.mockReturnValue({
                time: 0, duration: 0, remaining: 0, targetPower: 200, minPower: 200, maxPower: 200,
                step: { type: 'step', duration: NaN, steady: true, power: { type: 'watt', min: 200, max: 200 } }
            })
            MockActivityRide.getActivity.mockReturnValue({ logs: [], time: 0 })

            const props = s.getPageDisplayProps()

            expect(Number.isFinite(props.graph.domain.x[1])).toBe(true)
        })

        test('steps are built from the FLATTENED (repeat-expanded) sequence, not one blob per segment', () => {
            // warmup (0-30, 150W) -> [40s work @200W / 20s rest @100W] x3 (30-210) -> cooldown (210-240, 120W)
            const current = new Workout({
                type: 'workout', name: 'Intervals',
                steps: [{ type: 'step', duration: 30, steady: true, power: { type: 'watt', min: 150, max: 150 } }]
            })
            current.addSegment({
                type: 'segment', repeat: 3, steps: [
                    { type: 'step', duration: 40, steady: true, work: true, power: { type: 'watt', min: 200, max: 200 } },
                    { type: 'step', duration: 20, steady: true, work: false, power: { type: 'watt', min: 100, max: 100 } }
                ]
            })
            current.addStep({ type: 'step', duration: 30, steady: true, power: { type: 'watt', min: 120, max: 120 } })

            MockRideDisplay.getDisplayProperties.mockReturnValue({ workout: current, state: 'Active' })
            MockRideDisplay.getState.mockReturnValue('Active')
            MockWorkoutRide.getDashboardDisplayProperties.mockReturnValue({ title: 'Intervals', ftp: 250, mode: null })
            // elapsed time 105s -> inside the 2nd repetition's "work" step (90-130)
            MockWorkoutRide.getCurrentLimits.mockReturnValue({
                time: 105, duration: 40, remaining: 35, targetPower: 200, minPower: 200, maxPower: 200,
                step: { type: 'step', duration: 40, steady: true, work: true, power: { type: 'watt', min: 200, max: 200 } }
            })
            MockActivityRide.getActivity.mockReturnValue({ logs: [], time: 105 })

            const props = s.getPageDisplayProps()

            // previous = 1st repetition's "rest" step (60-100), not the whole segment
            expect(props.steps.previous).toEqual({ label: '100W', targetPower: 100, duration: 20, remaining: null, isCurrent: false })
            expect(props.steps.current).toEqual({ label: '200W', targetPower: 200, duration: 40, remaining: 35, isCurrent: true })
            // next 3 flattened entries: 2nd rep's rest, 3rd rep's work, 3rd rep's rest - individually, not the segment as a whole
            expect(props.steps.upcoming).toEqual([
                { label: '100W', targetPower: 100, duration: 20, remaining: null, isCurrent: false },
                { label: '200W', targetPower: 200, duration: 40, remaining: null, isCurrent: false },
                { label: '100W', targetPower: 100, duration: 20, remaining: null, isCurrent: false }
            ])
            // the cooldown step still follows beyond the 3 shown -> more to come
            expect(props.steps.hasMore).toBe(true)
        })
    })

    describe('getPageDisplayProps - loadIncrement', () => {

        beforeEach(() => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
        })

        test('reads preferences.workouts.loadIncrement via UserSettings, default 1', () => {
            MockUserSettings.get.mockImplementation((_key: string, defValue: unknown) => defValue)

            expect(s.getPageDisplayProps().loadIncrement).toBe(1)
            expect(MockUserSettings.get).toHaveBeenCalledWith('preferences.workouts.loadIncrement', 1)
        })

        test('reflects a stored value', () => {
            MockUserSettings.get.mockImplementation((key: string, defValue: unknown) => key === 'preferences.workouts.loadIncrement' ? 7 : defValue)

            expect(s.getPageDisplayProps().loadIncrement).toBe(7)
        })
    })

    // FIXES_BACKLOG #37: useWorkoutRideGestures.ts's swipe handler needs a way to know, at swipe
    // time, whether a load-adjust gesture currently means power/FTP, gear, or nothing at all - this
    // is a thin passthrough to WorkoutRide.getLoadButtonMode() (the single source of truth), so
    // mobile only ever talks to the page service, never the domain service directly.
    describe('getLoadButtonMode', () => {
        test.each(['power', 'gear', 'hidden'] as const)('forwards WorkoutRide.getLoadButtonMode() verbatim (%s)', (mode) => {
            MockWorkoutRide.getLoadButtonMode.mockReturnValue(mode)
            expect(s.getLoadButtonMode()).toBe(mode)
        })

        test('returns "power" (fail safe) when the underlying call throws', () => {
            MockWorkoutRide.getLoadButtonMode.mockImplementation(() => { throw new Error('boom') })
            expect(s.getLoadButtonMode()).toBe('power')
            expect(s.logError).toHaveBeenCalled()
        })
    })

    describe('getPageDisplayProps - loadButtonMode', () => {

        beforeEach(() => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
        })

        // buildBaseDisplayProps() gets loadButtonMode from RidePageService.getLoadButtonMode()
        // directly (WorkoutRide.getLoadButtonMode(), the single, state-independent source of
        // truth) rather than through getDashboardDisplayProperties() - that method returns {}
        // whenever the workout is idle/completed, which would wrongly go missing on a plain
        // (no-workout) GPX/Video ride instead of reflecting the actual cycling mode.
        test.each(['power', 'gear', 'hidden'] as const)('surfaces WorkoutRide.getLoadButtonMode() verbatim (%s)', (mode) => {
            MockWorkoutRide.getLoadButtonMode.mockReturnValue(mode)
            const props = s.getPageDisplayProps()
            expect((props as any).loadButtonMode).toBe(mode)
        })

        test('falls back to "power" when WorkoutRide.getLoadButtonMode() throws',()=>{
            MockWorkoutRide.getLoadButtonMode.mockImplementation(() => { throw new Error('boom') })
            const props = s.getPageDisplayProps()
            expect((props as any).loadButtonMode).toBe('power')
        })
    })

    describe('getPageDisplayProps - gestureHint', () => {

        beforeEach(() => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
            // start overlay cleared, no pedaling yet, hint flag unset - the "visible" baseline
            MockRideDisplay.getState.mockReturnValue('Active')
            MockActivityRide.getActivity.mockReturnValue({ logs: [], time: 0 })
            MockActivityRide.getCurrentValues.mockReturnValue({ cadence: 0 })
            MockUserSettings.get.mockImplementation((_key: string, defValue: unknown) => defValue)
        })

        test('visible when start overlay cleared, elapsed time is 0, cadence is 0, and the flag is unset', () => {
            expect(s.getPageDisplayProps().gestureHint).toEqual({ visible: true })
        })

        test('hidden while the start overlay is still showing', () => {
            MockRideDisplay.getState.mockReturnValue('Starting')
            expect(s.getPageDisplayProps().gestureHint).toBeNull()
        })

        test('hidden once elapsed ride time is non-zero', () => {
            MockActivityRide.getActivity.mockReturnValue({ logs: [], time: 5 })
            expect(s.getPageDisplayProps().gestureHint).toBeNull()
        })

        test('hidden once cadence is non-zero', () => {
            MockActivityRide.getCurrentValues.mockReturnValue({ cadence: 40 })
            expect(s.getPageDisplayProps().gestureHint).toBeNull()
        })

        test('hidden when the persisted hint flag is already set', () => {
            MockUserSettings.get.mockImplementation((key: string, defValue: unknown) => key === 'hints.workoutRideGestures' ? true : defValue)
            expect(s.getPageDisplayProps().gestureHint).toBeNull()
        })
    })

    describe('on a TV', () => {
        const actionsOf = () => s.getPageDisplayProps().menuProps?.actions
        let settings: Record<string, unknown>

        beforeEach(() => {
            settings = { 'preferences.ride.swipesLocked': true }
            MockBindings.appInfo.getChannel.mockReturnValue('tv')
            MockRideDisplay.getRideType.mockReturnValue('Video')
            MockRideDisplay.getState.mockReturnValue('Active')
            MockRideDisplay.stopWorkout = jest.fn()
            MockWorkoutRide.inUse.mockReturnValue(true)
            MockUserSettings.get.mockImplementation((key: string, defValue: unknown) => settings[key] ?? defValue)
            MockUserSettings.set.mockImplementation((key: string, value: unknown) => { settings[key] = value })
            s.openPage()
            s.onMenuOpen()
        })

        test('no swipe lock, even if it was set before', () => {
            const props = s.getPageDisplayProps()
            expect(props.swipeLock).toBeUndefined()
            expect(props.menuProps?.swipeLock).toBeUndefined()

            s.onToggleSwipeLock('gesture')
            expect(MockUserSettings.set).not.toHaveBeenCalled()
        })

        test('no swipe legend while the ride is starting', () => {
            MockRideDisplay.getState.mockReturnValue('Starting')
            MockRideDisplay.getStartOverlayProps.mockReturnValue({ mode: 'Video' })
            expect(s.getPageDisplayProps().startOverlayProps).toEqual({ mode: 'Video' })
        })

        test('the gesture hint explains the keys of the remote', () => {
            const { gestureHint } = s.getPageDisplayProps()
            expect(gestureHint?.visible).toBe(true)
            expect(gestureHint?.remoteControls?.legend[1].label).toBe('Load ±1%')
        })

        test('the menu offers what is a button on the ride screen elsewhere', () => {
            expect(actionsOf()?.map(a => a.id)).toEqual(['toggle-corner-widget', 'stop-workout'])
        })

        test('toggling the corner widget changes the label', () => {
            expect(actionsOf()?.[0].label).toBe('Show Elevation')
            s.onMenuAction('toggle-corner-widget')
            expect(actionsOf()?.[0].label).toBe('Show Steps')
        })

        test('toggling the previous rides changes the label', () => {
            MockActivityRide.getPrevRidesListDisplay.mockReturnValue([{ title: 'current', position: 1 }])
            const label = () => actionsOf()?.find(a => a.id === 'toggle-prev-rides')?.label

            expect(label()).toBe('Hide Previous Rides')
            s.onMenuAction('toggle-prev-rides')
            expect(label()).toBe('Show Previous Rides')
            s.onMenuAction('toggle-prev-rides')
            expect(label()).toBe('Hide Previous Rides')
        })

        test('an open menu does not build the previous rides a second time', () => {
            MockActivityRide.getPrevRidesListDisplay.mockClear()
            s.getPageDisplayProps()
            expect(MockActivityRide.getPrevRidesListDisplay).toHaveBeenCalledTimes(1)
        })

        test('stop-workout stops the workout', () => {
            s.onMenuAction('stop-workout')
            expect(MockRideDisplay.stopWorkout).toHaveBeenCalled()
        })

        test('a workout without a route ends with the ride: no actions', () => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
            expect(actionsOf()).toEqual([])
        })

        test('on a phone, none of this is provided', () => {
            MockBindings.appInfo.getChannel.mockReturnValue('mobile')
            const props = s.getPageDisplayProps()
            expect(props.menuProps?.actions).toBeUndefined()
            expect(props.gestureHint).toEqual({ visible: true })
            expect(props.swipeLock).toEqual({ locked: true })
        })
    })

    describe('onGestureHintDismissed', () => {

        beforeEach(() => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
            MockRideDisplay.getState.mockReturnValue('Active')
            MockActivityRide.getActivity.mockReturnValue({ logs: [], time: 0 })
            MockActivityRide.getCurrentValues.mockReturnValue({ cadence: 0 })
            MockUserSettings.get.mockImplementation((_key: string, defValue: unknown) => defValue)
            s.openPage()
        })

        test('without dontShowAgain: hides the overlay for this ride, does not persist the flag', () => {
            expect(s.getPageDisplayProps().gestureHint).toEqual({ visible: true })

            s.onGestureHintDismissed({ dontShowAgain: false })

            expect(MockUserSettings.set).not.toHaveBeenCalled()
            expect(s.getPageDisplayProps().gestureHint).toBeNull()
        })

        test('with dontShowAgain: hides the overlay for this ride and persists the flag', () => {
            s.onGestureHintDismissed({ dontShowAgain: true })

            expect(MockUserSettings.set).toHaveBeenCalledWith('hints.workoutRideGestures', true)
            expect(s.getPageDisplayProps().gestureHint).toBeNull()
        })

        test('emits page-update', () => {
            const updateSpy = jest.fn()
            s.getPageObserver().on('page-update', updateSpy)

            s.onGestureHintDismissed({ dontShowAgain: false })

            expect(updateSpy).toHaveBeenCalled()
        })
    })

    describe('onSetLoadIncrement', () => {
        test('writes preferences.workouts.loadIncrement via UserSettings - same key onIncreaseLoad/onDecreaseLoad and the swipe gesture read', () => {
            s.onSetLoadIncrement(3)
            expect(MockUserSettings.set).toHaveBeenCalledWith('preferences.workouts.loadIncrement', 3)
        })

        test('emits page-update', () => {
            const updateSpy = jest.fn()
            s.openPage()
            s.getPageObserver().on('page-update', updateSpy)

            s.onSetLoadIncrement(3)

            expect(updateSpy).toHaveBeenCalled()
        })

        test('logs and swallows errors from UserSettings', () => {
            MockUserSettings.set.mockImplementation(() => { throw new Error('boom') })

            expect(() => s.onSetLoadIncrement(3)).not.toThrow()
            expect(s.logError).toHaveBeenCalled()
        })
    })

    describe('swipe protection', () => {
        const snapshot = { manualTimeOffset: 0, trainingTime: 130, stepIndex: 1, workoutId: 'w1' }
        let logEvent: jest.Mock
        let store: Record<string, unknown>

        const burstOf = () => (s.getPageDisplayProps() as any).stepBurst
        const loadBurstOf = () => (s.getPageDisplayProps() as any).loadBurst

        beforeEach(() => {
            jest.useFakeTimers()
            logEvent = jest.fn()
            s.logEvent = logEvent
            store = {}
            MockUserSettings.get.mockImplementation((key: string, defValue: unknown) => store[key] ?? defValue)
            MockUserSettings.set.mockImplementation((key: string, value: unknown) => { store[key] = value })
        })

        describe('step bursts (Workout ride)', () => {
            beforeEach(() => {
                MockRideDisplay.getRideType.mockReturnValue('Workout')
                MockRideDisplay.getWorkoutPosition.mockReturnValue(snapshot)
                MockWorkoutRide.getCurrentLimits.mockReturnValue({ duration: 120, remaining: 100 })
            })

            test('no burst without swipes', () => {
                expect(burstOf()).toBeNull()
            })

            test('onStepForward skips the step and opens a burst', () => {
                s.onStepForward()

                expect(MockRideDisplay.forward).toHaveBeenCalledTimes(1)
                expect(burstOf()).toEqual({ label: 'Skipped 1 step', netSteps: 1, canUndo: true })
            })

            test('the snapshot is taken before the first swipe only', () => {
                s.onStepForward()
                s.onStepForward()

                expect(MockRideDisplay.getWorkoutPosition).toHaveBeenCalledTimes(1)
                expect(burstOf()).toEqual({ label: 'Skipped 2 steps', netSteps: 2, canUndo: true })
            })

            test('onStepBack counts negative', () => {
                s.onStepBack()
                s.onStepBack()
                s.onStepBack()
                s.onStepForward()

                expect(burstOf()).toEqual({ label: 'Back 2 steps', netSteps: -2, canUndo: true })
            })

            test('no steps net: back to the step where the burst started', () => {
                s.onStepForward()
                s.onStepBack()

                expect(burstOf()).toEqual({ label: 'Back to step 2', netSteps: 0, canUndo: true })
            })

            test('onStepForward on the last step is refused and never ends the workout', () => {
                MockRideDisplay.isLastWorkoutStep.mockReturnValue(true)

                s.onStepForward()

                expect(MockRideDisplay.forward).not.toHaveBeenCalled()
                expect(burstOf()).toEqual({ label: 'Last step - tap Stop to finish', netSteps: 0, canUndo: false })
                // nothing was skipped, so there is nothing to report as closed burst
                jest.advanceTimersByTime(4000)
                expect(burstOf()).toBeNull()
                expect(logEvent).not.toHaveBeenCalledWith(expect.objectContaining({ message: 'step burst closed' }))
            })

            test('a refused swipe keeps the undo of the earlier swipes', () => {
                s.onStepBack()
                MockRideDisplay.isLastWorkoutStep.mockReturnValue(true)
                s.onStepForward()

                expect(burstOf()).toEqual({ label: 'Last step - tap Stop to finish', netSteps: -1, canUndo: true })
            })

            test('a swipe after a refusal shows the steps again', () => {
                MockRideDisplay.isLastWorkoutStep.mockReturnValue(true)
                s.onStepForward()
                s.onStepBack()

                expect(burstOf()).toEqual({ label: 'Back 1 step', netSteps: -1, canUndo: true })
            })

            test('the burst closes 4s after the last swipe, every swipe extends the window', () => {
                s.onStepForward()
                jest.advanceTimersByTime(3000)
                s.onStepForward()
                jest.advanceTimersByTime(3000)
                expect(burstOf()).not.toBeNull()

                jest.advanceTimersByTime(1000)
                expect(burstOf()).toBeNull()
                expect(logEvent).toHaveBeenCalledWith({ message: 'step burst closed', steps: 2, burstDuration: 3000 })
            })

            test('closing the burst emits a page-update', () => {
                const updateSpy = jest.spyOn(s as any, 'updatePageDisplay')
                s.onStepForward()
                updateSpy.mockClear()

                jest.advanceTimersByTime(4000)

                expect(updateSpy).toHaveBeenCalled()
            })

            test('onUndoStepBurst restores the position of the burst start', () => {
                s.onStepForward()
                jest.advanceTimersByTime(1500)
                s.onStepForward()

                s.onUndoStepBurst()

                expect(MockRideDisplay.restoreWorkoutPosition).toHaveBeenCalledWith(snapshot)
                expect(burstOf()).toBeNull()
                expect(logEvent).toHaveBeenCalledWith({ message: 'step burst undone', steps: 2, elapsed: 20, burstDuration: 1500 })
                // an undone burst is not reported as closed once its window ends
                jest.advanceTimersByTime(4000)
                expect(logEvent).not.toHaveBeenCalledWith(expect.objectContaining({ message: 'step burst closed' }))
            })

            test('onUndoStepBurst: the restore failed', () => {
                MockRideDisplay.restoreWorkoutPosition.mockReturnValue(false)
                s.onStepForward()

                s.onUndoStepBurst()

                expect(burstOf()).toBeNull()
                expect(logEvent).not.toHaveBeenCalledWith(expect.objectContaining({ message: 'step burst undone' }))
            })

            test('onUndoStepBurst without a burst does nothing', () => {
                s.onUndoStepBurst()
                expect(MockRideDisplay.restoreWorkoutPosition).not.toHaveBeenCalled()
            })

            test('onUndoStepBurst after a refusal only does nothing', () => {
                MockRideDisplay.isLastWorkoutStep.mockReturnValue(true)
                s.onStepForward()

                s.onUndoStepBurst()

                expect(MockRideDisplay.restoreWorkoutPosition).not.toHaveBeenCalled()
            })

            test('pausing the ride closes the burst', () => {
                s.onStepForward()

                s.onPause()

                expect(burstOf()).toBeNull()
                expect(logEvent).toHaveBeenCalledWith({ message: 'step burst closed', steps: 1, burstDuration: 0 })
            })

            test('a pause that was not requested by the rider closes the burst too', () => {
                const rideObserver = new Observer()
                MockRideDisplay.getObserver.mockReturnValue(rideObserver);
                (s as any).isInitialized = true
                s.openPage()
                s.onStepForward()

                rideObserver.emit('state-update', 'Paused')

                expect(burstOf()).toBeNull()
            })

            test('closing the page closes the burst without leaving a timer behind', () => {
                s.onStepForward()

                s.closePage()

                expect(burstOf()).toBeNull()
                expect(jest.getTimerCount()).toBe(0)
            })

            test('the menu step forward also refuses on the last step', () => {
                MockRideDisplay.isLastWorkoutStep.mockReturnValue(true)
                s.onMenuOpen()

                s.onStepForward()

                expect(MockRideDisplay.forward).not.toHaveBeenCalled()
            })

            test('swipes on a ride without workout are ignored', () => {
                MockRideDisplay.getRideType.mockReturnValue('GPX')
                MockWorkoutRide.inUse.mockReturnValue(false)

                s.onStepForward()

                expect(MockRideDisplay.forward).not.toHaveBeenCalled()
                expect(burstOf()).toBeNull()
            })
        })

        describe('load bursts (ride without workout)', () => {
            beforeEach(() => {
                MockRideDisplay.getRideType.mockReturnValue('GPX')
                MockWorkoutRide.inUse.mockReturnValue(false)
            })

            describe('ERG', () => {
                beforeEach(() => {
                    MockRideDisplay.adjustDevicePower.mockReturnValue({ type: 'targetPower', value: Number.NaN })
                })

                test('load swipes are summed up', () => {
                    s.adjustLoad(1)
                    s.adjustLoad(5)

                    expect(loadBurstOf()).toEqual({ label: '+55 W', canUndo: true })
                })

                test('no burst once the swipes cancel each other out', () => {
                    s.adjustLoad(1)
                    s.adjustLoad(-1)

                    expect(loadBurstOf()).toBeNull()
                })

                test('only the change that took effect is undone', () => {
                    // 15 W: the first swipe reaches 0 W, the others change nothing
                    MockRideDisplay.adjustDevicePower
                        .mockReturnValueOnce({ type: 'targetPower', value: Number.NaN, applied: -15 })
                        .mockReturnValue({ type: 'targetPower', value: Number.NaN, applied: 0 })
                    s.adjustLoad(-5)
                    s.adjustLoad(-5)
                    s.adjustLoad(-5)
                    expect(loadBurstOf()).toEqual({ label: '-15 W', canUndo: true })

                    MockRideDisplay.adjustDevicePower.mockClear()
                    s.onUndoLoadBurst()

                    expect(MockRideDisplay.adjustDevicePower).toHaveBeenCalledWith(15)
                })

                test('onUndoLoadBurst reverts the net change', () => {
                    s.adjustLoad(1)
                    s.adjustLoad(5)
                    MockRideDisplay.adjustDevicePower.mockClear()

                    s.onUndoLoadBurst()

                    expect(MockRideDisplay.adjustDevicePower).toHaveBeenCalledWith(-55)
                    expect(loadBurstOf()).toBeNull()
                    expect(logEvent).toHaveBeenCalledWith({ message: 'load burst undone', loadType: 'targetPower', delta: 55 })
                })

                test('the burst closes 4s after the last swipe', () => {
                    s.adjustLoad(1)
                    jest.advanceTimersByTime(3999)
                    expect(loadBurstOf()).not.toBeNull()

                    jest.advanceTimersByTime(1)
                    expect(loadBurstOf()).toBeNull()
                    expect(jest.getTimerCount()).toBe(0)
                })

                test('onUndoLoadBurst without a burst does nothing', () => {
                    s.onUndoLoadBurst()
                    expect(MockRideDisplay.adjustDevicePower).not.toHaveBeenCalled()
                })

                test('pausing the ride closes the burst', () => {
                    s.adjustLoad(1)
                    s.onPause()
                    expect(loadBurstOf()).toBeNull()
                })
            })

            describe('gear', () => {
                beforeEach(() => {
                    MockWorkoutRide.getLoadButtonMode.mockReturnValue('gear')
                    MockWorkoutRide.powerUp.mockImplementation((delta: number) => ({ type: 'gear', value: delta }))
                    MockWorkoutRide.powerDown.mockImplementation((delta: number) => ({ type: 'gear', value: -delta }))
                })

                test('gear shifts are summed up', () => {
                    s.adjustLoad(1)
                    s.adjustLoad(1)
                    s.adjustLoad(-5)

                    expect(loadBurstOf()).toEqual({ label: 'Gear -3', canUndo: true })
                })

                test('onUndoLoadBurst shifts back by the net change', () => {
                    s.adjustLoad(1)
                    s.adjustLoad(1)
                    MockWorkoutRide.powerUp.mockClear()

                    s.onUndoLoadBurst()

                    expect(MockWorkoutRide.powerDown).toHaveBeenLastCalledWith(2)
                    expect(loadBurstOf()).toBeNull()
                    expect(logEvent).toHaveBeenCalledWith({ message: 'load burst undone', loadType: 'gear', delta: 2 })
                })

                test('the undo itself does not open a new burst', () => {
                    s.adjustLoad(1)
                    s.onUndoLoadBurst()
                    expect(loadBurstOf()).toBeNull()
                })
            })

            test('inside a workout, load swipes get no undo', () => {
                MockWorkoutRide.inUse.mockReturnValue(true)
                MockWorkoutRide.powerUp.mockReturnValue({ type: 'ftp', value: 220 })

                s.adjustLoad(5)

                expect(loadBurstOf()).toBeNull()
            })
        })

        describe('swipe lock', () => {
            test('unlocked by default', () => {
                expect((s.getPageDisplayProps() as any).swipeLock).toEqual({ locked: false })
            })

            test('onToggleSwipeLock persists the lock and logs the source', () => {
                s.onToggleSwipeLock('menu')

                expect(MockUserSettings.set).toHaveBeenCalledWith('preferences.ride.swipesLocked', true)
                expect(logEvent).toHaveBeenCalledWith({ message: 'swipe lock changed', locked: true, source: 'menu' })
                expect((s.getPageDisplayProps() as any).swipeLock).toEqual({ locked: true })
            })

            test('a second toggle unlocks again', () => {
                s.onToggleSwipeLock('gesture')
                s.onToggleSwipeLock('gesture')

                expect(MockUserSettings.set).toHaveBeenLastCalledWith('preferences.ride.swipesLocked', false)
                expect(logEvent).toHaveBeenLastCalledWith({ message: 'swipe lock changed', locked: false, source: 'gesture' })
            })

            test('a toggle is emitted as page-update', () => {
                const updateSpy = jest.spyOn(s as any, 'updatePageDisplay')

                s.onToggleSwipeLock('menu')

                expect(updateSpy).toHaveBeenCalled()
            })

            test('the menu row shows the lock state, also while the menu is open', () => {
                s.onMenuOpen()
                expect(s.getPageDisplayProps().menuProps?.swipeLock).toEqual({ locked: false })

                s.onToggleSwipeLock('menu')

                expect(s.getPageDisplayProps().menuProps?.swipeLock).toEqual({ locked: true })
            })

            test('the lock is read from the persisted setting', () => {
                store['preferences.ride.swipesLocked'] = true
                expect((s.getPageDisplayProps() as any).swipeLock).toEqual({ locked: true })
            })

            test('start overlay carries the gesture legend', () => {
                const overlay = () => (s.getPageDisplayProps() as any).startOverlayProps
                expect(overlay().gestureLegend).toBe('swipes')

                s.onToggleSwipeLock('menu')

                expect(overlay().gestureLegend).toBe('locked')
            })

            test('chip detail shows the gear of a gear ride', () => {
                MockRideDisplay.getRideType.mockReturnValue('GPX')
                MockWorkoutRide.getLoadButtonMode.mockReturnValue('gear')
                MockActivityRide.getCurrentValues.mockReturnValue({ cadence: 0, gear: '12' })
                s.onToggleSwipeLock('menu')

                expect((s.getPageDisplayProps() as any).swipeLock).toEqual({ locked: true, chipDetail: 'Gear 12' })
            })

            test('no chip detail while unlocked', () => {
                MockWorkoutRide.getLoadButtonMode.mockReturnValue('gear')
                MockActivityRide.getCurrentValues.mockReturnValue({ cadence: 0, gear: '12' })

                expect((s.getPageDisplayProps() as any).swipeLock).toEqual({ locked: false })
            })

            test('no chip detail in a workout', () => {
                MockRideDisplay.getRideType.mockReturnValue('Workout')
                MockWorkoutRide.getLoadButtonMode.mockReturnValue('gear')
                MockActivityRide.getCurrentValues.mockReturnValue({ cadence: 0, gear: '12' })
                s.onToggleSwipeLock('menu')

                expect((s.getPageDisplayProps() as any).swipeLock).toEqual({ locked: true })
            })

            test('ride started is logged once, with the lock state', () => {
                const rideObserver = new Observer()
                MockRideDisplay.getObserver.mockReturnValue(rideObserver);
                (s as any).isInitialized = true
                store['preferences.ride.swipesLocked'] = true
                s.openPage()

                rideObserver.emit('state-update', 'Started')
                rideObserver.emit('state-update', 'Started')

                const calls = logEvent.mock.calls.filter(c => c[0].message === 'ride started')
                expect(calls).toEqual([[{ message: 'ride started', swipesLocked: true }]])
            })
        })
    })

    describe('getGraphActuals', () => {

        test('before the ride is active -> empty series', () => {
            MockRideDisplay.getState.mockReturnValue('Starting')
            MockWorkoutRide.inUse.mockReturnValue(true)
            expect(s.getGraphActuals()).toEqual({ power: [], heartrate: [], position: 0 })
        })

        test('maps logs to power/heartrate points, skipping undefined values, and reports elapsed time as position', () => {
            MockRideDisplay.getState.mockReturnValue('Active')
            MockWorkoutRide.inUse.mockReturnValue(true)
            MockActivityRide.getActivity.mockReturnValue({
                time: 12,
                logs: [
                    { time: 0, power: 100, heartrate: 120 },
                    { time: 1, power: 110 },                  // no heartrate
                    { time: 2, heartrate: 125 }                // no power
                ]
            })

            expect(s.getGraphActuals()).toEqual({
                power: [{ x: 0, y: 100 }, { x: 1, y: 110 }],
                heartrate: [{ x: 0, y: 120 }, { x: 2, y: 125 }],
                position: 12
            })
        })
    })

    // onMenuOpen()/onMenuClose() genuinely diverge between Video/GPX and Workout (FIXES_BACKLOG
    // #24 review) - Video/GPX's onMenuClose() has a Finished-state special case (navigate away +
    // close the page) that Workout's doesn't have; Workout's menuProps additionally carry
    // canStepBack/canStepForward. Both behaviors are covered separately below.
    describe('menu callbacks (Video/GPX)', () => {
        test('onMenuOpen sets menuProps.showResume from the current ride state, emits page-update', () => {
            MockRideDisplay.getState.mockReturnValue('Paused')
            s.openPage()
            const updateSpy = jest.fn()
            s.getPageObserver().on('page-update', updateSpy)

            s.onMenuOpen()

            expect(s.getPageDisplayProps().menuProps).toEqual({ showResume: true, loadControl: { visible: true, label: 'Load', buttons: { inc1: '+5W', dec1: '-5W', inc5: '+50W', dec5: '-50W' } }, showRideSettings: true , swipeLock: { locked: false } })
            expect(updateSpy).toHaveBeenCalled()
        })

        test('onMenuOpen with a saved ride -> finished instead of an offer to resume', () => {
            MockRideDisplay.getState.mockReturnValue('Paused')
            MockActivityRide.getSaveState.mockReturnValue('saved')
            s.onMenuOpen()
            expect(s.getPageDisplayProps().menuProps).toMatchObject({ showResume: false, finished: true })
        })

        test('onMenuOpen with an Active ride -> showResume false', () => {
            MockRideDisplay.getState.mockReturnValue('Active')
            s.onMenuOpen()
            expect(s.getPageDisplayProps().menuProps).toEqual({ showResume: false, loadControl: { visible: true, label: 'Load', buttons: { inc1: '+5W', dec1: '-5W', inc5: '+50W', dec5: '-50W' } }, showRideSettings: true , swipeLock: { locked: false } })
        })

        test('onMenuClose clears menuProps on a normal (non-finished) ride', () => {
            MockRideDisplay.getState.mockReturnValue('Active')
            s.onMenuOpen()
            s.onMenuClose()
            expect(s.getPageDisplayProps().menuProps).toBeNull()
        })

        test('onMenuClose on a Finished ride navigates back to the previous page and closes the page', () => {
            MockRideDisplay.getState.mockReturnValue('Finished')
            s.openPage()

            s.onMenuClose()

            expect(MockBindings.ui.openPage).toHaveBeenCalled()
            expect(MockRideDisplay.stop).toHaveBeenCalled()
        })

        test('onMenuClose with menuProps.finished already set navigates back even if ride state is not Finished', () => {
            MockRideDisplay.getState.mockReturnValue('Active')
            s.openPage();
            (s as any).menuProps = { showResume: false, finished: true }

            s.onMenuClose()

            expect(MockBindings.ui.openPage).toHaveBeenCalled()
        })
    })

    describe('menu callbacks (Workout)', () => {
        beforeEach(() => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
        })

        test('onMenuOpen sets menuProps from ride state and step flags, emits page-update', () => {
            MockRideDisplay.getState.mockReturnValue('Paused')
            MockWorkoutRide.getDashboardDisplayProperties.mockReturnValue({ canShowBackward: true, canShowForward: true })

            s.openPage()
            const updateSpy = jest.fn()
            s.getPageObserver().on('page-update', updateSpy)

            s.onMenuOpen()

            expect(s.getPageDisplayProps().menuProps).toEqual({ showResume: true, canStepBack: true, canStepForward: true, loadControl: { visible: true, label: 'Load' }, showRideSettings: false , swipeLock: { locked: false } })
            expect(updateSpy).toHaveBeenCalled()
        })

        // Unlike Video/GPX, closing the menu on a Workout ride never navigates away - even when
        // Finished, mobile's RideMenu renders the Activity Summary overlay in place off
        // menuProps.finished; closing the menu just clears menuProps.
        test('onMenuClose clears menuProps, even when finished (no navigation)', () => {
            MockRideDisplay.getState.mockReturnValue('Finished')
            s.openPage()
            s.onMenuOpen();
            (s as any).menuProps = { showResume: false, finished: true, canStepBack: false, canStepForward: false }

            s.onMenuClose()

            expect(s.getPageDisplayProps().menuProps).toBeNull()
            expect(MockBindings.ui.openPage).not.toHaveBeenCalled()
        })
    })

    // The Load/Gear menu row's visible+label state must be resolved here, from
    // WorkoutRide.getLoadButtonMode() - mobile renders menuProps.loadControl as-is rather than
    // interpreting LoadButtonMode itself.
    describe('menuProps.loadControl (Workout)', () => {
        beforeEach(() => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
            MockRideDisplay.getState.mockReturnValue('Paused')
            MockWorkoutRide.getDashboardDisplayProperties.mockReturnValue({ canShowBackward: true, canShowForward: true })
        })

        test('ERG mode (power) -> visible Load row', () => {
            MockWorkoutRide.getLoadButtonMode.mockReturnValue('power')
            s.onMenuOpen()
            expect(s.getPageDisplayProps().menuProps?.loadControl).toEqual({ visible: true, label: 'Load' })
        })

        // ERG mode on a workout ride reuses the dashboard's own FTP/range-aware button labels
        // (getDashboardDisplayProperties().loadButtons) rather than the plain-ride nominal 5W/50W
        // convention - the menu buttons must match what the dashboard already shows and what
        // powerUp()/powerDown() will actually do for this specific step.
        test('ERG mode (power) reuses the dashboard\'s own FTP/range-aware button labels', () => {
            MockWorkoutRide.getLoadButtonMode.mockReturnValue('power')
            MockWorkoutRide.getDashboardDisplayProperties.mockReturnValue({
                canShowBackward: true, canShowForward: true,
                loadButtons: { inc1: '+1%', dec1: '-1%', inc5: '+50W', dec5: '-50W' }
            })
            s.onMenuOpen()
            expect(s.getPageDisplayProps().menuProps?.loadControl).toEqual({
                visible: true, label: 'Load', buttons: { inc1: '+1%', dec1: '-1%', inc5: '+50W', dec5: '-50W' }
            })
        })

        test('SIM mode with virtual shifting (gear) -> visible Gear row', () => {
            MockWorkoutRide.getLoadButtonMode.mockReturnValue('gear')
            s.onMenuOpen()
            expect(s.getPageDisplayProps().menuProps?.loadControl).toEqual({ visible: true, label: 'Gear', buttons: { inc1: '+1', dec1: '-1', inc5: '+5', dec5: '-5' } })
        })

        test('SIM mode without virtual shifting (hidden) -> row not visible', () => {
            MockWorkoutRide.getLoadButtonMode.mockReturnValue('hidden')
            s.onMenuOpen()
            expect(s.getPageDisplayProps().menuProps?.loadControl).toEqual({ visible: false })
        })

        test('a combo (GPX + attached workout) ride resolves loadControl the same way as a Workout-only ride', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockWorkoutRide.inUse.mockReturnValue(true)
            MockWorkoutRide.getLoadButtonMode.mockReturnValue('gear')
            s.onMenuOpen()
            expect(s.getPageDisplayProps().menuProps?.loadControl).toEqual({ visible: true, label: 'Gear', buttons: { inc1: '+1', dec1: '-1', inc5: '+5', dec5: '-5' } })
        })
    })

    // loadControl must NOT be gated on isWorkoutAttached() - a plain route ride (no workout at
    // all) still needs Load/Gear buttons whenever cycling mode calls for them.
    describe('menuProps.loadControl (plain route ride, no workout attached)', () => {
        beforeEach(() => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockRideDisplay.getState.mockReturnValue('Paused')
            MockWorkoutRide.inUse.mockReturnValue(false)
        })

        test('ERG mode -> visible Load row, even with no workout attached', () => {
            MockWorkoutRide.getLoadButtonMode.mockReturnValue('power')
            s.onMenuOpen()
            expect(s.getPageDisplayProps().menuProps).toEqual({ showResume: true, loadControl: { visible: true, label: 'Load', buttons: { inc1: '+5W', dec1: '-5W', inc5: '+50W', dec5: '-50W' } }, showRideSettings: true , swipeLock: { locked: false } })
        })

        test('SIM mode with virtual shifting -> visible Gear row, even with no workout attached', () => {
            MockWorkoutRide.getLoadButtonMode.mockReturnValue('gear')
            s.onMenuOpen()
            expect(s.getPageDisplayProps().menuProps).toEqual({ showResume: true, loadControl: { visible: true, label: 'Gear', buttons: { inc1: '+1', dec1: '-1', inc5: '+5', dec5: '-5' } }, showRideSettings: true , swipeLock: { locked: false } })
        })

        test('SIM mode without virtual shifting -> row not visible', () => {
            MockWorkoutRide.getLoadButtonMode.mockReturnValue('hidden')
            s.onMenuOpen()
            expect(s.getPageDisplayProps().menuProps).toEqual({ showResume: true, loadControl: { visible: false }, showRideSettings: true , swipeLock: { locked: false } })
        })
    })

    // A route-less Workout-only ride's menu must not show "Ride Settings" (Ride View selector) -
    // there is no route/view to select there.
    describe('menuProps.showRideSettings', () => {
        test('true for a Video/GPX ride (has a route), no workout attached', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockRideDisplay.getState.mockReturnValue('Paused')
            s.onMenuOpen()
            expect(s.getPageDisplayProps().menuProps?.showRideSettings).toBe(true)
        })

        test('false for a route-less Workout-only ride', () => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
            MockRideDisplay.getState.mockReturnValue('Paused')
            MockWorkoutRide.getDashboardDisplayProperties.mockReturnValue({ canShowBackward: true, canShowForward: true })
            s.onMenuOpen()
            expect(s.getPageDisplayProps().menuProps?.showRideSettings).toBe(false)
        })

        test('true for a GPX ride with an attached workout (combo ride still has a route)', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockRideDisplay.getState.mockReturnValue('Paused')
            MockWorkoutRide.inUse.mockReturnValue(true)
            MockWorkoutRide.getDashboardDisplayProperties.mockReturnValue({ canShowBackward: true, canShowForward: true })
            s.onMenuOpen()
            expect(s.getPageDisplayProps().menuProps?.showRideSettings).toBe(true)
        })
    })

    // Changing cycling mode via Gear Settings while the Ride Menu stays open (behind that dialog)
    // must not leave the menu showing stale Load/Gear content - menuProps is a cached snapshot,
    // only rebuilt on onMenuOpen()/pause/finish, so nothing else refreshes loadControl on a
    // mid-menu mode change without this.
    describe('onDeviceModeChanged (mode-changed reactivity)', () => {
        beforeEach(() => {
            MockRideDisplay.getState.mockReturnValue('Paused');
            (s as any).isInitialized = true // skip the async init dance so handlers register synchronously
            jest.useFakeTimers()
        })

        afterEach(() => {
            jest.useRealTimers()
        })

        test('openPage() subscribes to DeviceConfigurationService "mode-changed"', () => {
            s.openPage()
            expect(MockDeviceConfiguration.on).toHaveBeenCalledWith('mode-changed', expect.any(Function))
        })

        test('closePage() unsubscribes the same listener that openPage() registered', () => {
            s.openPage()
            const [, listener] = MockDeviceConfiguration.on.mock.calls.find(([event]) => event === 'mode-changed')
            s.closePage()
            expect(MockDeviceConfiguration.off).toHaveBeenCalledWith('mode-changed', listener)
        })

        // Reading getLoadButtonMode() must happen after DeviceRideService's own 'mode-changed'
        // listener has actually applied the change to the live CyclingMode object - confirmed via
        // on-device testing that reading synchronously (no defer) always resolved the *previous*
        // mode/settings, one event behind, since listener execution order isn't guaranteed
        // (DeviceRideService registers its listener lazily). jest.advanceTimersByTime(0) fires only
        // the deferred setTimeout(...,0) here, not the unrelated 5ms sleep() openPage() also
        // schedules for Video/GPX rides.
        test('mode change while the menu is open refreshes loadControl (deferred) and emits page-update', () => {
            s.openPage()
            s.onMenuOpen()
            const updateSpy = jest.fn()
            s.getPageObserver().on('page-update', updateSpy)

            MockWorkoutRide.getLoadButtonMode.mockReturnValue('gear')
            const [, listener] = MockDeviceConfiguration.on.mock.calls.find(([event]) => event === 'mode-changed')
            listener()

            // Not yet applied - still queued behind the deferred read.
            expect(updateSpy).not.toHaveBeenCalled()

            jest.advanceTimersByTime(0)

            expect(s.getPageDisplayProps().menuProps).toEqual({ showResume: true, loadControl: { visible: true, label: 'Gear', buttons: { inc1: '+1', dec1: '-1', inc5: '+5', dec5: '-5' } }, showRideSettings: true , swipeLock: { locked: false } })
            expect(updateSpy).toHaveBeenCalled()
        })

        test('mode change while the menu is closed is a no-op (nothing to refresh, no page-update)', () => {
            s.openPage()
            const updateSpy = jest.fn()
            s.getPageObserver().on('page-update', updateSpy)

            const [, listener] = MockDeviceConfiguration.on.mock.calls.find(([event]) => event === 'mode-changed')
            listener()
            jest.advanceTimersByTime(0)

            expect(s.getPageDisplayProps().menuProps).toBeNull()
            expect(updateSpy).not.toHaveBeenCalled()
        })

        test('preserves other menuProps fields (e.g. step flags) when refreshing loadControl', () => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
            MockWorkoutRide.getDashboardDisplayProperties.mockReturnValue({ canShowBackward: true, canShowForward: false })
            s.openPage()
            s.onMenuOpen()

            MockWorkoutRide.getLoadButtonMode.mockReturnValue('hidden')
            const [, listener] = MockDeviceConfiguration.on.mock.calls.find(([event]) => event === 'mode-changed')
            listener()
            jest.advanceTimersByTime(0)

            expect(s.getPageDisplayProps().menuProps).toEqual({ showResume: true, canStepBack: true, canStepForward: false, loadControl: { visible: false }, showRideSettings: false , swipeLock: { locked: false } })
        })

        // The actual bug found via on-device testing: reading getLoadButtonMode() synchronously
        // inside the 'mode-changed' handler always resolved the *previous* mode's result, because
        // DeviceRideService's own listener (the one that actually mutates the live CyclingMode
        // object) is registered lazily and isn't guaranteed to run before this one within the same
        // emit() call. This simulates that: the mock still reflects the old mode at the moment
        // listener() is invoked, and only changes to the new mode afterwards (as a same-tick
        // listener registered after this one, mutating synchronously, would) - the deferred read
        // must still pick up the new value, not whatever was current when the event fired.
        test('reads whatever getLoadButtonMode() resolves to when the deferred read actually runs, not at the moment mode-changed fired', () => {
            s.openPage()
            s.onMenuOpen()

            MockWorkoutRide.getLoadButtonMode.mockReturnValue('power')
            const [, listener] = MockDeviceConfiguration.on.mock.calls.find(([event]) => event === 'mode-changed')
            listener()

            MockWorkoutRide.getLoadButtonMode.mockReturnValue('gear')
            jest.advanceTimersByTime(0)

            expect(s.getPageDisplayProps().menuProps?.loadControl?.label).toBe('Gear')
        })
    })

    describe('ride control callbacks (Video/GPX)', () => {
        test('onPause pauses the ride as "user" and opens the menu on Resume', () => {
            s.openPage()
            s.onPause()
            expect(MockRideDisplay.pause).toHaveBeenCalledWith('user')
            expect(s.getPageDisplayProps().menuProps).toEqual({ showResume: true, loadControl: { visible: true, label: 'Load', buttons: { inc1: '+5W', dec1: '-5W', inc5: '+50W', dec5: '-50W' } }, showRideSettings: true , swipeLock: { locked: false } })
        })

        test('onResume resumes the ride and closes the menu', () => {
            s.openPage()
            s.onPause()
            s.onResume()
            expect(MockRideDisplay.resume).toHaveBeenCalled()
            expect(s.getPageDisplayProps().menuProps).toBeNull()
        })

        test('onEndRide stops the ride, navigates back, and closes the page', () => {
            s.openPage()
            s.onEndRide()
            expect(MockRideDisplay.stop).toHaveBeenCalled()
            expect(MockBindings.ui.openPage).toHaveBeenCalled()
        })

        test('onRetryStart / onIgnoreStart delegate to RideDisplay', () => {
            s.onRetryStart()
            s.onIgnoreStart()
            expect(MockRideDisplay.retryStart).toHaveBeenCalled()
            expect(MockRideDisplay.startWithMissingSensors).toHaveBeenCalled()
        })

        test('onRetryStartDevice / onIgnoreStartDevice delegate to RideDisplay with the device', () => {
            MockRideDisplay.retryStartDevice = jest.fn()
            MockRideDisplay.ignoreStartDevice = jest.fn()

            s.onRetryStartDevice('udid-1')
            s.onIgnoreStartDevice('udid-2')

            expect(MockRideDisplay.retryStartDevice).toHaveBeenCalledWith('udid-1')
            expect(MockRideDisplay.ignoreStartDevice).toHaveBeenCalledWith('udid-2')
        })

        test('onRetryStartDevice / onIgnoreStartDevice swallow errors', () => {
            MockRideDisplay.retryStartDevice = jest.fn(() => { throw new Error('x') })
            MockRideDisplay.ignoreStartDevice = jest.fn(() => { throw new Error('x') })

            expect(() => s.onRetryStartDevice('udid-1')).not.toThrow()
            expect(() => s.onIgnoreStartDevice('udid-2')).not.toThrow()
        })

        test('onStartWithMap delegates to RideDisplay', () => {
            s.onStartWithMap()
            expect(MockRideDisplay.startWithMapFallback).toHaveBeenCalled()
        })

        test('onCancelStart stops the ride observer, cancels the start, and navigates back', async () => {
            const rideObserver = new Observer()
            const stopSpy = jest.spyOn(rideObserver, 'stop')
            MockRideDisplay.getObserver.mockReturnValue(rideObserver)
            s.openPage()

            s.onCancelStart()
            await Promise.resolve()
            await Promise.resolve()

            expect(stopSpy).toHaveBeenCalled()
            expect(MockRideDisplay.cancelStart).toHaveBeenCalled()
            expect(MockBindings.ui.openPage).toHaveBeenCalled()
        })
    })

    describe('ride control callbacks (Workout)', () => {
        beforeEach(() => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
        })

        test('onPause pauses the ride and opens the menu on Resume', () => {
            s.openPage()
            s.onPause()
            expect(MockRideDisplay.pause).toHaveBeenCalledWith('user')
            expect(s.getPageDisplayProps().menuProps?.showResume).toBe(true)
        })

        test('onResume resumes the ride and closes the menu', () => {
            s.openPage()
            s.onPause()
            s.onResume()
            expect(MockRideDisplay.resume).toHaveBeenCalled()
            expect(s.getPageDisplayProps().menuProps).toBeNull()
        })

        // FIXES_BACKLOG #24, bug 2/2 (fixed): onStop() -> finishRide() converges onto
        // menuProps.finished (same as the workout-observer 'completed'/'stopped' path) instead of
        // the removed emitNavigateBack()/'navigate-back' event, so a manually-ended workout lands
        // on the Activity Summary too.
        test('onStop stops the ride and sets menuProps to the finished state', () => {
            s.openPage()
            const updateSpy = jest.fn()
            s.getPageObserver().on('page-update', updateSpy)

            s.onStop()

            expect(MockRideDisplay.stop).toHaveBeenCalledWith(true)
            expect(s.getPageDisplayProps().menuProps).toMatchObject({ showResume: false, finished: true })
            expect(updateSpy).toHaveBeenCalled()
        })

        test('onStepBack / onStepForward delegate to RideDisplay', () => {
            s.onStepBack()
            s.onStepForward()
            expect(MockRideDisplay.backward).toHaveBeenCalled()
            expect(MockRideDisplay.forward).toHaveBeenCalled()
        })

        test('onRetryStart / onIgnoreStart delegate to RideDisplay', () => {
            s.onRetryStart()
            s.onIgnoreStart()
            expect(MockRideDisplay.retryStart).toHaveBeenCalled()
            expect(MockRideDisplay.startWithMissingSensors).toHaveBeenCalled()
        })

        test('onStartWithMap delegates to RideDisplay', () => {
            s.onStartWithMap()
            expect(MockRideDisplay.startWithMapFallback).toHaveBeenCalled()
        })

        test('onCancelStart stops the ride observer, cancels the start, and navigates back', async () => {
            const rideObserver = new Observer()
            const stopSpy = jest.spyOn(rideObserver, 'stop')
            MockRideDisplay.getObserver.mockReturnValue(rideObserver)
            s.openPage()

            s.onCancelStart()
            await Promise.resolve()
            await Promise.resolve()

            expect(stopSpy).toHaveBeenCalled()
            expect(MockRideDisplay.cancelStart).toHaveBeenCalled()
            expect(MockBindings.ui.openPage).toHaveBeenCalled()
        })
    })

    describe('adjustLoad', () => {
        beforeEach(() => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
            // These tests are about WorkoutRide.powerUp()/powerDown() forwarding, so they need a
            // workout actually in use - MockWorkoutRide's own default (inUse:false) represents a
            // plain (no-workout) ride instead, which now correctly reroutes to
            // RideDisplayService.adjustDevicePower() (see the 'plain ERG-mode ride (no workout)'
            // tests below for that case).
            MockWorkoutRide.inUse.mockReturnValue(true)
        })

        test('positive delta -> powerUp', () => {
            s.adjustLoad(5)
            expect(MockWorkoutRide.powerUp).toHaveBeenCalledWith(5)
            expect(MockWorkoutRide.powerDown).not.toHaveBeenCalled()
        })

        test('negative delta -> powerDown with the absolute value', () => {
            s.adjustLoad(-5)
            expect(MockWorkoutRide.powerDown).toHaveBeenCalledWith(5)
            expect(MockWorkoutRide.powerUp).not.toHaveBeenCalled()
        })

        // Regression: the mobile swipe gesture feedback needs to know which quantity was adjusted
        // ("+5% (FTP: 220W)" vs "+5% (155W)") - adjustLoad() must forward whatever
        // WorkoutRide.powerUp()/powerDown() reports verbatim, rather than swallowing it as void.
        test('returns the {type:"ftp"} result reported by powerUp', () => {
            MockWorkoutRide.powerUp.mockReturnValue({ type: 'ftp', value: 220 })
            const result = s.adjustLoad(5)
            expect(result).toEqual({ type: 'ftp', value: 220 })
        })

        test('returns the {type:"targetPower"} result reported by powerDown', () => {
            MockWorkoutRide.powerDown.mockReturnValue({ type: 'targetPower', value: 145 })
            const result = s.adjustLoad(-5)
            expect(result).toEqual({ type: 'targetPower', value: 145 })
        })

        test('returns undefined when the underlying call throws', () => {
            MockWorkoutRide.powerUp.mockImplementation(() => { throw new Error('boom') })
            const result = s.adjustLoad(5)
            expect(result).toBeUndefined()
        })

        test('onIncreaseLoad / onDecreaseLoad fall back to the default increment when nothing is stored', () => {
            s.onIncreaseLoad()
            s.onDecreaseLoad()
            expect(MockWorkoutRide.powerUp).toHaveBeenCalledWith(1)
            expect(MockWorkoutRide.powerDown).toHaveBeenCalledWith(1)
        })

        // Regression test (6.1 integration pass): onIncreaseLoad/onDecreaseLoad previously
        // hardcoded DEFAULT_LOAD_INCREMENT instead of reading the live
        // preferences.workouts.loadIncrement setting - silently diverging from the swipe gesture
        // (useWorkoutRideGestures.ts, which already read the live value) the moment a user
        // changed the increment via WorkoutSettingsDialog (session 5.10). Per
        // workout-ride-page-service-design.md §6.5: "The menu 'Increase Load' action uses the
        // same increment" as the swipe gesture.
        test('onIncreaseLoad / onDecreaseLoad use the live, user-configured loadIncrement setting, not a hardcoded default', () => {
            MockUserSettings.get.mockImplementation((key: string, defValue: unknown) => key === 'preferences.workouts.loadIncrement' ? 7 : defValue)

            s.onIncreaseLoad()
            s.onDecreaseLoad()

            expect(MockWorkoutRide.powerUp).toHaveBeenCalledWith(7)
            expect(MockWorkoutRide.powerDown).toHaveBeenCalledWith(7)
        })

        // Regression: a plain (no-workout) ERG-mode ride's swipe/menu load adjustment was silently
        // a no-op - WorkoutRideService.settings is undefined without a workout, so
        // powerUp()/powerDown()'s FTP/targetPower branch threw internally, got swallowed by its own
        // try/catch, and returned undefined. Nothing reached the trainer, even though the swipe
        // feedback toast still showed as if it had worked. Gear mode and 'hidden' mode are
        // unaffected by this fix (§4.4.5, see the dedicated NOT-workout-gated describe block) -
        // their WorkoutRideService.powerUp()/powerDown() branches never touch `settings` at all and
        // already worked correctly with no workout in use.
        describe('plain ERG-mode ride (no workout)', () => {
            beforeEach(() => {
                MockWorkoutRide.inUse.mockReturnValue(false)
                MockWorkoutRide.getLoadButtonMode.mockReturnValue('power')
            })

            test('routes to RideDisplayService.adjustDevicePower() instead of WorkoutRide, with a nominal 5W step for magnitude 1',()=>{
                MockRideDisplay.adjustDevicePower.mockReturnValue({ type: 'gear', value: 1 })
                const result = s.adjustLoad(1)

                expect(MockRideDisplay.adjustDevicePower).toHaveBeenCalledWith(5)
                expect(MockWorkoutRide.powerUp).not.toHaveBeenCalled()
                expect(MockWorkoutRide.powerDown).not.toHaveBeenCalled()
                expect(result).toEqual({ type: 'gear', value: 1 })
            })

            test('a nominal 50W step for any other magnitude (e.g. 5)',()=>{
                s.adjustLoad(5)
                expect(MockRideDisplay.adjustDevicePower).toHaveBeenCalledWith(50)
            })

            test('negative delta -> negative nominal step',()=>{
                s.adjustLoad(-1)
                expect(MockRideDisplay.adjustDevicePower).toHaveBeenCalledWith(-5)

                s.adjustLoad(-5)
                expect(MockRideDisplay.adjustDevicePower).toHaveBeenCalledWith(-50)
            })

            test('forwards whatever adjustDevicePower() reports, verbatim',()=>{
                MockRideDisplay.adjustDevicePower.mockReturnValue({ type: 'targetPower', value: NaN })
                const result = s.adjustLoad(1)
                expect(result).toEqual({ type: 'targetPower', value: NaN })
            })
        })
    })

    describe('ride observer state-update handling (Video/GPX)', () => {
        let rideObserver: Observer
        let updateSpy: jest.Mock

        beforeEach(() => {
            rideObserver = new Observer()
            MockRideDisplay.getObserver.mockReturnValue(rideObserver);
            (s as any).isInitialized = true // skip the async init dance so handlers register synchronously
            s.openPage()
            updateSpy = jest.fn()
            s.getPageObserver().on('page-update', updateSpy)
        })

        test('Paused -> menuProps opens with showResume, page-update', () => {
            rideObserver.emit('state-update', 'Paused')
            expect(s.getPageDisplayProps().menuProps).toEqual({ showResume: true, loadControl: { visible: true, label: 'Load', buttons: { inc1: '+5W', dec1: '-5W', inc5: '+50W', dec5: '-50W' } }, showRideSettings: true , swipeLock: { locked: false } })
            expect(updateSpy).toHaveBeenCalled()
        })

        test('Finished -> menuProps set to finished, page-update (no navigation)', () => {
            rideObserver.emit('state-update', 'Finished')
            expect(s.getPageDisplayProps().menuProps).toEqual({ showResume: false, finished: true, loadControl: { visible: true, label: 'Load', buttons: { inc1: '+5W', dec1: '-5W', inc5: '+50W', dec5: '-50W' } }, showRideSettings: true , swipeLock: { locked: false } })
            expect(updateSpy).toHaveBeenCalled()
            expect(MockBindings.ui.openPage).not.toHaveBeenCalled()
        })

        test('Active -> menuProps cleared, page-update', () => {
            rideObserver.emit('state-update', 'Active')
            expect(s.getPageDisplayProps().menuProps).toBeNull()
            expect(updateSpy).toHaveBeenCalled()
        })

        test('route-update -> page-update', () => {
            updateSpy.mockClear()
            rideObserver.emit('route-update')
            expect(updateSpy).toHaveBeenCalled()
        })

        test('prev-rides-update -> page-update, the first time rows are actually non-empty', () => {
            MockActivityRide.getPrevRidesListDisplay.mockReturnValue([makePrevRideRow()])
            updateSpy.mockClear()
            rideObserver.emit('prev-rides-update')
            expect(updateSpy).toHaveBeenCalled()
        })

        test('prev-rides-update -> no page-update while rows are still empty (fetch not resolved yet)', () => {
            MockActivityRide.getPrevRidesListDisplay.mockReturnValue([])
            updateSpy.mockClear()
            rideObserver.emit('prev-rides-update')
            expect(updateSpy).not.toHaveBeenCalled()
        })

        test('prev-rides-update -> only the first non-empty tick triggers page-update, not every tick', () => {
            MockActivityRide.getPrevRidesListDisplay.mockReturnValue([makePrevRideRow()])
            rideObserver.emit('prev-rides-update')
            updateSpy.mockClear()

            rideObserver.emit('prev-rides-update')
            rideObserver.emit('prev-rides-update')
            expect(updateSpy).not.toHaveBeenCalled()
        })
    })

    describe('nearby riders wiring', () => {
        let rideObserver: Observer
        let activeRidesObserver: Observer
        let getActiveRidesObserverMock: jest.Mock

        beforeEach(() => {
            rideObserver = new Observer()
            activeRidesObserver = new Observer()
            getActiveRidesObserverMock = jest.fn().mockReturnValue(activeRidesObserver)
            MockRideDisplay.getObserver.mockReturnValue(rideObserver)
            MockRideDisplay.getRideModeService.mockReturnValue({ getActiveRidesObserver: getActiveRidesObserverMock });
            (s as any).isInitialized = true
            s.openPage()
        })

        test('maps ActiveRideListDisplayItem rows to NearbyRiderRowProps and emits nearby-riders-update on the rideObserver, current user included with isUser:true', () => {
            const nearbySpy = jest.fn()
            rideObserver.on('nearby-riders-update', nearbySpy)
            rideObserver.emit('state-update', 'Active')

            const userRow = makeActiveRideRow({
                isUser: true, name: 'You',
                distance: { value: 1, unit: 'km' }, diffDistance: { value: 0, unit: 'm' },
                avatar: { shirt: 'blue', helmet: 'red', gender: 'M' }
            })
            const otherRow = makeActiveRideRow({ isPaused: true, isCoach: true, backgroundColor: '#123', textColor: '#fff' })
            activeRidesObserver.emit('update', [userRow, otherRow])

            expect(nearbySpy).toHaveBeenCalledWith({
                rows: [
                    {
                        isUser: true, isPaused: false, isCoach: false,
                        name: 'You', distance: { value: 1, unit: 'km' }, diffDistance: { value: 0, unit: 'm' },
                        power: 180, mpower: 175, speed: { value: 32.5, unit: 'km/h' },
                        avatar: { shirt: 'blue', helmet: 'red', gender: 'M' },
                        backgroundColor: undefined, textColor: undefined,
                        lat: 51.1, lng: 6.2
                    },
                    {
                        isUser: false, isPaused: true, isCoach: true,
                        name: 'Jane', distance: { value: 1.2, unit: 'km' }, diffDistance: { value: 45, unit: 'm' },
                        power: 180, mpower: 175, speed: { value: 32.5, unit: 'km/h' },
                        avatar: { shirt: 'red', helmet: 'blue', gender: 'F' },
                        backgroundColor: '#123', textColor: '#fff',
                        lat: 51.1, lng: 6.2
                    }
                ]
            })

            const props: any = s.getPageDisplayProps()
            expect(props.nearbyRiders).toEqual(nearbySpy.mock.calls[0][0])
        })

        test('passes {value,unit} distance/diffDistance/speed shapes through unchanged (no unwrapping)', () => {
            rideObserver.emit('state-update', 'Active')

            const row = makeActiveRideRow({
                distance: { value: 500, unit: 'm' },
                diffDistance: { value: -20, unit: 'm' },
                speed: { value: 28, unit: 'km/h' }
            })
            activeRidesObserver.emit('update', [row])

            const props: any = s.getPageDisplayProps()
            expect(props.nearbyRiders.rows[0]).toEqual(
                expect.objectContaining({
                    distance: { value: 500, unit: 'm' },
                    diffDistance: { value: -20, unit: 'm' },
                    speed: { value: 28, unit: 'km/h' }
                })
            )
        })

        test('lat/lng pass through undefined when the source row has no position', () => {
            rideObserver.emit('state-update', 'Active')

            const row = makeActiveRideRow({ lat: undefined, lng: undefined })
            activeRidesObserver.emit('update', [row])

            const props: any = s.getPageDisplayProps()
            expect(props.nearbyRiders.rows[0]).toEqual(
                expect.objectContaining({ lat: undefined, lng: undefined })
            )
        })

        test('subscribes to the ActiveRidesService observer once per ride, not on every state-update tick', () => {
            rideObserver.emit('state-update', 'Started')
            rideObserver.emit('state-update', 'Active')
            rideObserver.emit('state-update', 'Paused')

            expect(getActiveRidesObserverMock).toHaveBeenCalledTimes(1)
        })

        test('re-subscribes on the next ride after openPage() resets the guard', () => {
            rideObserver.emit('state-update', 'Active')
            expect(getActiveRidesObserverMock).toHaveBeenCalledTimes(1)

            const secondActiveRidesObserver = new Observer()
            getActiveRidesObserverMock.mockReturnValue(secondActiveRidesObserver)

            s.openPage()
            rideObserver.emit('state-update', 'Active')
            expect(getActiveRidesObserverMock).toHaveBeenCalledTimes(2)
        })

        test('an ActiveRidesService update triggers a page-update, not just nearby-riders-update', () => {
            rideObserver.emit('state-update', 'Active')

            const updateSpy = jest.fn()
            s.getPageObserver().on('page-update', updateSpy)

            const row = makeActiveRideRow({ isUser: true, name: 'You' })
            activeRidesObserver.emit('update', [row])

            expect(updateSpy).toHaveBeenCalled()
        })
    })

    describe('nearby riders - no active-rides observer available (no active ride / route-less workout)', () => {
        let rideObserver: Observer

        beforeEach(() => {
            rideObserver = new Observer()
            MockRideDisplay.getObserver.mockReturnValue(rideObserver)
            MockRideDisplay.getRideModeService.mockReturnValue(undefined);
            (s as any).isInitialized = true
            s.openPage()
        })

        test('getPageDisplayProps().nearbyRiders stays undefined when getRideModeService() returns nothing', () => {
            rideObserver.emit('state-update', 'Active')
            const props: any = s.getPageDisplayProps()
            expect(props.nearbyRiders).toBeUndefined()
        })

        test('does not throw when the current mode service has no getActiveRidesObserver method (e.g. a route-less Workout ride)', () => {
            MockRideDisplay.getRideModeService.mockReturnValue({})
            expect(() => rideObserver.emit('state-update', 'Active')).not.toThrow()
            const props: any = s.getPageDisplayProps()
            expect(props.nearbyRiders).toBeUndefined()
        })
    })

    describe('ride observer state-update handling (Workout)', () => {
        let rideObserver: Observer
        let updateSpy: jest.Mock

        beforeEach(() => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
            rideObserver = new Observer()
            MockRideDisplay.getObserver.mockReturnValue(rideObserver)
            s.openPage()
            updateSpy = jest.fn()
            s.getPageObserver().on('page-update', updateSpy)
        })

        test('Paused -> menuProps opens with showResume + step flags, page-update', () => {
            MockWorkoutRide.getDashboardDisplayProperties.mockReturnValue({ canShowBackward: true, canShowForward: true })
            rideObserver.emit('state-update', 'Paused')

            expect(s.getPageDisplayProps().menuProps).toEqual({ showResume: true, canStepBack: true, canStepForward: true, loadControl: { visible: true, label: 'Load' }, showRideSettings: false , swipeLock: { locked: false } })
            expect(updateSpy).toHaveBeenCalled()
        })

        test('Active -> menuProps cleared, page-update', () => {
            rideObserver.emit('state-update', 'Active')
            expect(s.getPageDisplayProps().menuProps).toBeNull()
            expect(updateSpy).toHaveBeenCalled()
        })

        // FIXES_BACKLOG #24, bug 2/2 (fixed): this path used to call emitNavigateBack() directly,
        // bypassing the Activity Summary - it now converges onto menuProps.finished, same as the
        // workout-observer completion path tested below, and no longer navigates away directly.
        test('Finished -> menuProps set to finished (with step flags cleared), page-update, no navigation', () => {
            updateSpy.mockClear()
            rideObserver.emit('state-update', 'Finished')
            expect(s.getPageDisplayProps().menuProps).toEqual({ showResume: false, finished: true, canStepBack: false, canStepForward: false, loadControl: { visible: true, label: 'Load' }, showRideSettings: false , swipeLock: { locked: false } })
            expect(updateSpy).toHaveBeenCalled()
            expect(MockBindings.ui.openPage).not.toHaveBeenCalled()
        })

        test('Error -> page-update', () => {
            rideObserver.emit('state-update', 'Error')
            expect(updateSpy).toHaveBeenCalled()
        })

        // regression: the overlay must keep refreshing (devicesState, readyToStart) while devices
        // connect - 'Starting'/'Started' have no dedicated menuProps handling, but must still
        // trigger a page-update, unlike 'Finished' which intentionally does not navigate away.
        test('Starting -> page-update (start overlay must keep refreshing while devices connect)', () => {
            rideObserver.emit('state-update', 'Starting')
            expect(updateSpy).toHaveBeenCalled()
        })

        test('Started -> page-update (so the overlay can close once the ride is actually ready)', () => {
            rideObserver.emit('state-update', 'Started')
            expect(updateSpy).toHaveBeenCalled()
        })
    })

    describe('workout observer event handling', () => {
        let workoutObserver: Observer
        let updateSpy: jest.Mock

        beforeEach(() => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
            MockRideDisplay.getObserver.mockReturnValue(new Observer())
            workoutObserver = new Observer()
            MockWorkoutRide.getObserver.mockReturnValue(workoutObserver)
            s.openPage()
            updateSpy = jest.fn()
            s.getPageObserver().on('page-update', updateSpy)
        })

        test.each(['step-changed', 'update', 'forward', 'backward'])('%s -> page-update', (event) => {
            workoutObserver.emit(event)
            expect(updateSpy).toHaveBeenCalled()
        })

        test.each(['completed', 'stopped'])('%s -> menuProps set to finished, page-update', (event) => {
            workoutObserver.emit(event)
            expect(updateSpy).toHaveBeenCalled()
            const menuProps = s.getPageDisplayProps().menuProps
            expect(menuProps).toMatchObject({ showResume: false, finished: true })
        })

        test('step-changed also forwards its payload directly on the page observer', () => {
            const payload = { title: 'x', stepChangeSignal: true } as any
            const stepChangedSpy = jest.fn()
            s.getPageObserver().on('step-changed', stepChangedSpy)

            workoutObserver.emit('step-changed', payload)

            expect(stepChangedSpy).toHaveBeenCalledWith(payload)
            expect(updateSpy).toHaveBeenCalled() // the existing full page-update rebuild still happens too
        })

        test('step-countdown forwards its payload on the page observer without a page-update rebuild', () => {
            const tick = { secondsRemaining: 4 } as any
            const countdownSpy = jest.fn()
            s.getPageObserver().on('step-countdown', countdownSpy)

            workoutObserver.emit('step-countdown', tick)

            expect(countdownSpy).toHaveBeenCalledWith(tick)
            expect(updateSpy).not.toHaveBeenCalled()
        })
    })

    describe('onRefreshSecrets / onContinueAnyway', () => {
        test('onRefreshSecrets hides the start gate and triggers a page-update', () => {
            s.openPage()
            const updateSpy = jest.fn()
            s.getPageObserver().on('page-update', updateSpy)

            s.onRefreshSecrets()

            expect(s.getPageDisplayProps().startGateProps).toBeNull()
            expect(updateSpy).toHaveBeenCalled()
        })

        test('onContinueAnyway hides the start gate and triggers a page-update', () => {
            s.openPage()
            const updateSpy = jest.fn()
            s.getPageObserver().on('page-update', updateSpy)

            s.onContinueAnyway()

            expect(s.getPageDisplayProps().startGateProps).toBeNull()
            expect(updateSpy).toHaveBeenCalled()
        })
    })

    describe('initPage', () => {
        test('awaits RideDisplay.init(), marks the page as initialized, and returns the resolved ride type', async () => {
            MockRideDisplay.init.mockResolvedValue(new Observer())
            MockRideDisplay.getRideType.mockReturnValue('GPX')

            const result = await s.initPage()

            expect(result).toBe('GPX')
            expect((s as any).isInitialized).toBe(true)
        })

        test('logs and swallows errors from RideDisplay.init()', async () => {
            MockRideDisplay.init.mockRejectedValue(new Error('boom'))

            const result = await s.initPage()

            expect(result).toBeUndefined()
            expect(s.logError).toHaveBeenCalled()
        })
    })

    // ==========================================================================================
    // Phase 2 (session 2.1, workout-combo-service-design.md §4): attachment-based workout
    // behaviour. Fixtures per §6 "Session 2.1":
    //   (a)  Workout ride - already covered throughout the suite above (every existing test in
    //        this file still passes unmodified).
    //   (b)  Video/GPX + workout attached (combo live)
    //   (d)  Video/GPX, no workout attached
    // ==========================================================================================

    describe('isWorkoutAttached', () => {
        test('Workout ride -> always true', () => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
            expect(s.isWorkoutAttached()).toBe(true)
        })

        test('(b) Video/GPX ride, workout in use -> true', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockWorkoutRide.inUse.mockReturnValue(true)
            expect(s.isWorkoutAttached()).toBe(true)
        })

        test('(d) Video/GPX ride, no workout in use -> false', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockWorkoutRide.inUse.mockReturnValue(false)
            expect(s.isWorkoutAttached()).toBe(false)
        })

        test('other/unknown ride type -> false', () => {
            MockRideDisplay.getRideType.mockReturnValue('Free-Ride')
            expect(s.isWorkoutAttached()).toBe(false)
        })

        test('logs and returns false if the underlying call throws', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockWorkoutRide.inUse.mockImplementation(() => { throw new Error('boom') })
            expect(s.isWorkoutAttached()).toBe(false)
            expect(s.logError).toHaveBeenCalled()
        })
    })

    describe('getPageDisplayProps - Video/GPX combo, fixture (b): workout attached', () => {
        beforeEach(() => {
            MockWorkoutRide.inUse.mockReturnValue(true)
            // loadButtonMode is surfaced via getLoadButtonMode() directly (buildBaseDisplayProps()),
            // not through getDashboardDisplayProperties() - both are set here to stay consistent
            // with the real code's invariant that they always report the same value.
            MockWorkoutRide.getLoadButtonMode.mockReturnValue('gear')
            MockWorkoutRide.getDashboardDisplayProperties.mockReturnValue({
                title: 'Test Workout', ftp: 250, mode: null, canShowBackward: true, canShowForward: true, loadButtonMode: 'gear'
            })
            MockWorkoutRide.getCurrentLimits.mockReturnValue({
                time: 70, duration: 120, remaining: 50, targetPower: 150, minPower: 150, maxPower: 150,
                step: { type: 'step', duration: 120, steady: true, power: { type: 'watt', min: 150, max: 150 } }
            })
            MockActivityRide.getActivity.mockReturnValue({ logs: [], time: 70 })
        })

        test('Video ride, showWorkout true: carries all seven workout fields plus its own video fields', () => {
            MockRideDisplay.getRideType.mockReturnValue('Video')
            MockRideDisplay.getState.mockReturnValue('Active')
            MockRideDisplay.getDisplayProperties.mockReturnValue({
                state: 'Active', video: { id: 'v1' }, route: { id: 'r1' }, workout: makeCurrentWorkout(), showWorkout: true
            })

            const props: any = s.getPageDisplayProps()

            expect(props.workoutAttached).toBe(true)
            expect(props.video).toEqual({ id: 'v1' })
            expect(props.title).toBe('Test Workout')
            expect(props.graph.ftp).toBe(250)
            expect(props.steps.current).toBeTruthy()
            expect(props.dashboard.text).toContain('150W')
            expect(props.gestureHint).toBeDefined()
            expect(props.loadIncrement).toBe(1)
            expect(props.loadButtonMode).toBe('gear')
        })

        test('GPX ride, showWorkout true: carries all seven workout fields plus its own GPX fields', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockRideDisplay.getState.mockReturnValue('Active')
            MockRideDisplay.getDisplayProperties.mockReturnValue({
                state: 'Active', rideView: 'map', route: { id: 'r1' }, workout: makeCurrentWorkout(), showWorkout: true
            })

            const props: any = s.getPageDisplayProps()

            expect(props.workoutAttached).toBe(true)
            expect(props.rideView).toBe('map')
            expect(props.title).toBe('Test Workout')
            expect(props.graph.ftp).toBe(250)
        })

        test('workoutAttached true but RideDisplayService.showWorkout false (still starting) -> overlay suppressed, no workout fields', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockRideDisplay.getState.mockReturnValue('Idle')
            MockRideDisplay.getDisplayProperties.mockReturnValue({
                state: 'Idle', rideView: 'map', route: { id: 'r1' }, workout: makeCurrentWorkout(), showWorkout: false
            })

            const props: any = s.getPageDisplayProps()

            expect(props.workoutAttached).toBe(false)
            expect(props.title).toBeUndefined()
            expect(props.graph).toBeUndefined()
        })

        test('workout observer is subscribed after openPage() (unblocked - was type-gated to Workout only before Phase 2)', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX');
            (s as any).isInitialized = true
            const rideObserver = new Observer()
            const workoutObserver = new Observer()
            MockRideDisplay.getObserver.mockReturnValue(rideObserver)
            MockWorkoutRide.getObserver.mockReturnValue(workoutObserver)

            s.openPage()

            const updateSpy = jest.fn()
            s.getPageObserver().on('page-update', updateSpy)
            workoutObserver.emit('update')
            expect(updateSpy).toHaveBeenCalled()
        })

        test('RideMenu props carry the step flags on a combo ride', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockRideDisplay.getState.mockReturnValue('Paused')

            s.onMenuOpen()

            // fixture (b)'s beforeEach sets getLoadButtonMode() to 'gear' (SIM/virtual-shifting) -
            // confirms a combo ride resolves loadControl exactly like a Workout-only ride would.
            // showRideSettings stays true here (unlike a Workout-only ride) - rideType is still
            // GPX, this ride still has a route.
            expect(s.getPageDisplayProps().menuProps).toEqual({ showResume: true, canStepBack: true, canStepForward: true, loadControl: { visible: true, label: 'Gear', buttons: { inc1: '+1', dec1: '-1', inc5: '+5', dec5: '-5' } }, showRideSettings: true , swipeLock: { locked: false } })
        })

        test('onStepBack / onStepForward delegate to RideDisplay when a workout is attached to a route ride', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')

            s.onStepBack()
            s.onStepForward()

            expect(MockRideDisplay.backward).toHaveBeenCalled()
            expect(MockRideDisplay.forward).toHaveBeenCalled()
        })

        // Mobile Phase 2 session 5.3 ("Stop Workout, keep riding") + the architecture-debt fix
        // found in that session's review: mobile was calling RideDisplayService.stopWorkout()
        // directly, bypassing RidePageService - this is the passthrough that closes that gap.
        test('onStopWorkout delegates to RideDisplay.stopWorkout() and refreshes the page display when a workout is attached', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            s.openPage()
            const updateSpy = jest.fn()
            s.getPageObserver().on('page-update', updateSpy)

            s.onStopWorkout()

            expect(MockRideDisplay.stopWorkout).toHaveBeenCalledTimes(1)
            expect(updateSpy).toHaveBeenCalled()
        })
    })

    describe('getPageDisplayProps - Video/GPX, no workout attached (must be identical to today)', () => {
        const scenarios: [string, boolean][] = [
            ['(d) no workout attached', false]
        ]

        scenarios.forEach(([name, workoutInUse]) => {
            test(`${name} -> no workout fields, no observer subscription, step callbacks are no-ops`, () => {
                MockWorkoutRide.inUse.mockReturnValue(workoutInUse)
                MockRideDisplay.getRideType.mockReturnValue('GPX')
                MockRideDisplay.getState.mockReturnValue('Active')
                MockRideDisplay.getDisplayProperties.mockReturnValue({
                    state: 'Active', rideView: 'map', route: { id: 'r1' }, workout: makeCurrentWorkout(), showWorkout: true
                });
                (s as any).isInitialized = true
                const rideObserver = new Observer()
                const workoutObserver = new Observer()
                MockRideDisplay.getObserver.mockReturnValue(rideObserver)
                MockWorkoutRide.getObserver.mockReturnValue(workoutObserver)

                const props: any = s.getPageDisplayProps()
                expect(props.workoutAttached).toBeFalsy()
                expect(props.graph).toBeUndefined()
                expect(props.cornerWidget).toBeUndefined()

                // Regression: gestureHint/loadIncrement/loadButtonMode used to only be computed
                // inside buildWorkoutOverlayProps()'s workout-attached branch, so a plain (no
                // workout) GPX/Video ride never got a gesture-hint overlay at all, even though the
                // swipe gesture underneath it (adjustLoad()/onStepBack()/onStepForward()) already
                // worked correctly. Moved to buildBaseDisplayProps() - unlike the workout-only
                // fields above, these three ARE expected to be populated here now.
                expect(props.gestureHint).toBeDefined()
                expect(props.loadIncrement).toBe(1)
                expect(props.loadButtonMode).toBe('power')

                s.openPage()
                const updateSpy = jest.fn()
                s.getPageObserver().on('page-update', updateSpy)
                workoutObserver.emit('update')
                expect(updateSpy).not.toHaveBeenCalled()

                s.onStepBack()
                s.onStepForward()
                expect(MockRideDisplay.backward).not.toHaveBeenCalled()
                expect(MockRideDisplay.forward).not.toHaveBeenCalled()

                s.onStopWorkout()
                expect(MockRideDisplay.stopWorkout).not.toHaveBeenCalled()

                // menu carries no step flags either - identical to today's plain route-ride menu,
                // but does still carry loadControl/showRideSettings (these are not workout-gated)
                s.onMenuOpen()
                expect(s.getPageDisplayProps().menuProps).toEqual({ showResume: false, loadControl: { visible: true, label: 'Load', buttons: { inc1: '+5W', dec1: '-5W', inc5: '+50W', dec5: '-50W' } }, showRideSettings: true , swipeLock: { locked: false } })
            })
        })
    })

    // §4.4.5: getLoadButtonMode()/adjustLoad() are cycling-mode-driven and must stay
    // workout-independent - guarding them on isWorkoutAttached() would break gear shifting on a
    // plain SIM-mode route ride (FIXES_BACKLOG #37). Assert explicitly on fixture (d).
    describe('getLoadButtonMode / adjustLoad - NOT workout-gated (§4.4.5)', () => {
        test('(d) gear mode and gear shift still work on a plain GPX ride with no workout attached', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockWorkoutRide.inUse.mockReturnValue(false)
            MockWorkoutRide.getLoadButtonMode.mockReturnValue('gear')

            expect(s.getLoadButtonMode()).toBe('gear')

            s.adjustLoad(5)
            expect(MockWorkoutRide.powerUp).toHaveBeenCalledWith(5)

            s.adjustLoad(-5)
            expect(MockWorkoutRide.powerDown).toHaveBeenCalledWith(5)
        })
    })

    // §4.5: bidirectional completion - fixture (b), workout-ends-first direction. The domain layer
    // (RideDisplayService.onWorkoutCompleted()) already keeps the ride running; this is the
    // page-layer half (§4.4.7), the headline fix of this session.
    describe('onWorkoutFinished (§4.4.7) - the correctness fix', () => {
        test('fixture (b): a completing workout does NOT finish a route ride - no finished menu, no navigation', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockWorkoutRide.inUse.mockReturnValue(true)
            s.openPage()

            ;(s as any).onWorkoutFinished()

            expect((s as any).menuProps?.finished).toBeFalsy()
            expect(MockBindings.ui.openPage).not.toHaveBeenCalled()
        })

        test('fixture (b): re-entrant - a second onWorkoutFinished() call changes nothing', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockWorkoutRide.inUse.mockReturnValue(true)
            s.openPage()

            ;(s as any).onWorkoutFinished()
            ;(s as any).onWorkoutFinished()

            expect((s as any).menuProps?.finished).toBeFalsy()
            expect(MockBindings.ui.openPage).not.toHaveBeenCalled()
        })

        test('via the workout observer: "completed"/"stopped" keep a combo ride running (fixture b)', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockWorkoutRide.inUse.mockReturnValue(true);
            (s as any).isInitialized = true
            const rideObserver = new Observer()
            const workoutObserver = new Observer()
            MockRideDisplay.getObserver.mockReturnValue(rideObserver)
            MockWorkoutRide.getObserver.mockReturnValue(workoutObserver)
            s.openPage()

            workoutObserver.emit('completed')

            expect(MockRideDisplay.stop).not.toHaveBeenCalled()
            expect((s as any).menuProps?.finished).toBeFalsy()

            // the workout is no longer in use -> the overlay collapses on the next read
            MockWorkoutRide.inUse.mockReturnValue(false)
            MockRideDisplay.getDisplayProperties.mockReturnValue({ state: 'Active', rideView: 'map', showWorkout: false })
            expect((s.getPageDisplayProps() as any).workoutAttached).toBe(false)
        })

        test('fixture (a) Workout ride: unchanged - a completing workout DOES finish the ride', () => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')

            ;(s as any).onWorkoutFinished()

            expect((s as any).menuProps).toMatchObject({ finished: true })
        })
    })

    describe('finishRide (§4.4.7) - fixture (a): manual End Ride on a Workout-only ride, unchanged', () => {
        test('stops the ride once and sets the finished menu directly (not via onWorkoutFinished)', () => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')

            ;(s as any).finishRide()

            expect(MockRideDisplay.stop).toHaveBeenCalledWith(true)
            expect(MockRideDisplay.stop).toHaveBeenCalledTimes(1)
            expect((s as any).menuProps).toMatchObject({ showResume: false, finished: true })
        })
    })

    describe('unsubscribeFromWorkoutObserver - unregisters from the cached instance (§4.4.3)', () => {
        test('still removes handlers and clears the flag even if getWorkoutRide().getObserver() has since reset to undefined', () => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')
            const rideObserver = new Observer()
            const workoutObserver = new Observer()
            MockRideDisplay.getObserver.mockReturnValue(rideObserver)
            MockWorkoutRide.getObserver.mockReturnValue(workoutObserver)
            s.openPage()
            expect((s as any).workoutObserverSubscribed).toBe(true)

            // simulate WorkoutRideService having reset back to 'idle' before the page closes -
            // getObserver() would now return undefined if re-read live
            MockWorkoutRide.getObserver.mockReturnValue(undefined)

            s.closePage()

            expect((s as any).workoutObserverSubscribed).toBe(false)
            const updateSpy = jest.fn()
            s.getPageObserver()?.on('page-update', updateSpy)
            workoutObserver.emit('update')
            expect(updateSpy).not.toHaveBeenCalled()
        })
    })

    // "Also in scope" (ride-overlay-layout-design.md §6.4 / §11 item A) - phone-fallback
    // corner-widget toggle. Additive and inert until session 5.1 wires up the RideMenu row and the
    // corner-slot tap handler; covered with the same set/read/gate test pattern as the existing
    // load-increment setting.
    describe('cornerWidget', () => {
        test('populated ("workout" default) when isWorkoutAttached() is true', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockRideDisplay.getState.mockReturnValue('Active')
            MockWorkoutRide.inUse.mockReturnValue(true)
            MockRideDisplay.getDisplayProperties.mockReturnValue({ state: 'Active', rideView: 'map', workout: makeCurrentWorkout(), showWorkout: true })

            expect((s.getPageDisplayProps() as any).cornerWidget).toBe('workout')
        })

        test('undefined when no workout is attached', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockWorkoutRide.inUse.mockReturnValue(false)
            MockRideDisplay.getDisplayProperties.mockReturnValue({ state: 'Active', rideView: 'map' })

            expect((s.getPageDisplayProps() as any).cornerWidget).toBeUndefined()
        })

        test('undefined on a Workout-only ride - no elevation graph competes for the corner slot there', () => {
            MockRideDisplay.getRideType.mockReturnValue('Workout')

            expect((s.getPageDisplayProps() as any).cornerWidget).toBeUndefined()
        })

        test('reads the persisted preferences.workouts.rideCornerWidget setting, overriding the default', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockWorkoutRide.inUse.mockReturnValue(true)
            MockRideDisplay.getDisplayProperties.mockReturnValue({ state: 'Active', rideView: 'map', workout: makeCurrentWorkout(), showWorkout: true })
            MockUserSettings.get.mockImplementation((key: string, defValue: unknown) => key === 'preferences.workouts.rideCornerWidget' ? 'elevation' : defValue)

            expect((s.getPageDisplayProps() as any).cornerWidget).toBe('elevation')
        })

        // repo-owner review (2026-08-25): previous-rides is no longer a corner-widget cycle
        // candidate - it renders as its own always-visible-when-eligible panel instead (see the
        // 'prevRides' describe block below). cornerWidget only ever cycles elevation/workout now,
        // regardless of prevRides eligibility.
        test('undefined when no workout is attached, even with prevRides eligible', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockWorkoutRide.inUse.mockReturnValue(false)
            MockActivityRide.getPrevRidesListDisplay.mockReturnValue([makePrevRideRow()])
            MockRideDisplay.getDisplayProperties.mockReturnValue({ state: 'Active', rideView: 'map' })

            expect((s.getPageDisplayProps() as any).cornerWidget).toBeUndefined()
        })

        test('undefined when neither workout is attached nor prevRides is eligible', () => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockWorkoutRide.inUse.mockReturnValue(false)
            MockActivityRide.getPrevRidesListDisplay.mockReturnValue([])
            MockRideDisplay.getDisplayProperties.mockReturnValue({ state: 'Active', rideView: 'map' })

            expect((s.getPageDisplayProps() as any).cornerWidget).toBeUndefined()
        })

        describe('onToggleCornerWidget', () => {
            test('workout attached (2-way), unset preference (default "workout"): flips "workout" -> "elevation" and emits page-update', () => {
                MockRideDisplay.getRideType.mockReturnValue('GPX')
                MockWorkoutRide.inUse.mockReturnValue(true)
                s.openPage()
                const updateSpy = jest.fn()
                s.getPageObserver().on('page-update', updateSpy)
                MockUserSettings.get.mockImplementation((_key: string, defValue: unknown) => defValue)

                s.onToggleCornerWidget()

                expect(MockUserSettings.set).toHaveBeenCalledWith('preferences.workouts.rideCornerWidget', 'elevation')
                expect(updateSpy).toHaveBeenCalled()
            })

            test('workout attached (2-way): flips "workout" -> "elevation"', () => {
                MockRideDisplay.getRideType.mockReturnValue('GPX')
                MockWorkoutRide.inUse.mockReturnValue(true)
                MockUserSettings.get.mockImplementation((key: string, defValue: unknown) => key === 'preferences.workouts.rideCornerWidget' ? 'workout' : defValue)

                s.onToggleCornerWidget()

                expect(MockUserSettings.set).toHaveBeenCalledWith('preferences.workouts.rideCornerWidget', 'elevation')
            })

            test('nothing eligible (no workout, no prevRides): wraps back to "elevation" regardless of stored value', () => {
                MockRideDisplay.getRideType.mockReturnValue('GPX')
                MockWorkoutRide.inUse.mockReturnValue(false)
                MockActivityRide.getPrevRidesListDisplay.mockReturnValue([])
                MockUserSettings.get.mockImplementation((key: string, defValue: unknown) => key === 'preferences.workouts.rideCornerWidget' ? 'workout' : defValue)

                s.onToggleCornerWidget()

                expect(MockUserSettings.set).toHaveBeenCalledWith('preferences.workouts.rideCornerWidget', 'elevation')
            })

            test('plain ride, prevRides eligible: nothing to cycle to (prevRides is not a candidate) - stays "elevation"', () => {
                MockRideDisplay.getRideType.mockReturnValue('GPX')
                MockWorkoutRide.inUse.mockReturnValue(false)
                MockActivityRide.getPrevRidesListDisplay.mockReturnValue([makePrevRideRow()])
                MockUserSettings.get.mockImplementation((_key: string, defValue: unknown) => defValue)

                s.onToggleCornerWidget()

                expect(MockUserSettings.set).toHaveBeenCalledWith('preferences.workouts.rideCornerWidget', 'elevation')
            })

            test('combo ride (2-way): cycles elevation -> workout -> elevation, prevRides eligibility has no effect', () => {
                MockRideDisplay.getRideType.mockReturnValue('GPX')
                MockWorkoutRide.inUse.mockReturnValue(true)
                MockActivityRide.getPrevRidesListDisplay.mockReturnValue([makePrevRideRow()])
                let stored = 'elevation'
                MockUserSettings.get.mockImplementation((key: string, defValue: unknown) => key === 'preferences.workouts.rideCornerWidget' ? stored : defValue)
                MockUserSettings.set.mockImplementation((_key: string, value: string) => { stored = value })

                s.onToggleCornerWidget()
                expect(stored).toBe('workout')

                s.onToggleCornerWidget()
                expect(stored).toBe('elevation')
            })

            test('logs and swallows errors', () => {
                MockUserSettings.set.mockImplementation(() => { throw new Error('boom') })
                expect(() => s.onToggleCornerWidget()).not.toThrow()
                expect(s.logError).toHaveBeenCalled()
            })
        })
    })

    describe('prevRides', () => {
        beforeEach(() => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockRideDisplay.getDisplayProperties.mockReturnValue({ state: 'Active', rideView: 'map' })
        })

        describe('mode: hidden/populated matrix (workout-attached x showPrev x has-eligible-rows)', () => {
            const cases: [string, boolean, unknown[]][] = [
                ['no workout, no eligible rows (showPrev off or nothing eligible)', false, []],
                ['workout attached, no eligible rows', true, []],
            ]

            cases.forEach(([name, workoutInUse, rows]) => {
                test(`${name} -> hidden, empty rows, hasMore false`, () => {
                    MockWorkoutRide.inUse.mockReturnValue(workoutInUse)
                    MockActivityRide.getPrevRidesListDisplay.mockReturnValue(rows)

                    const props: any = s.getPageDisplayProps()

                    expect(props.prevRides).toEqual({ mode: 'hidden', rows: [], hasMore: false })
                })
            })

            const populatedCases: [string, boolean][] = [
                ['no workout, eligible rows present', false],
                ['workout attached, eligible rows present', true],
            ]

            populatedCases.forEach(([name, workoutInUse]) => {
                test(`${name} -> populated ('list' by default)`, () => {
                    MockWorkoutRide.inUse.mockReturnValue(workoutInUse)
                    MockActivityRide.getPrevRidesListDisplay.mockReturnValue([makePrevRideRow()])

                    const props: any = s.getPageDisplayProps()

                    expect(props.prevRides.mode).toBe('list')
                    expect(props.prevRides.rows).toHaveLength(1)
                })
            })

            test('route-less Workout ride -> hidden by construction (no explicit guard needed - ActivityRideService never has eligible rows for it)', () => {
                MockRideDisplay.getRideType.mockReturnValue('Workout')
                MockActivityRide.getPrevRidesListDisplay.mockReturnValue([])

                const props: any = s.getPageDisplayProps()

                expect(props.prevRides).toEqual({ mode: 'hidden', rows: [], hasMore: false })
            })
        })

        describe('row mapping', () => {
            test('maps a previous rider row: label = date title, tablet fields carried through', () => {
                MockActivityRide.getPrevRidesListDisplay.mockReturnValue([makePrevRideRow()])

                const props: any = s.getPageDisplayProps()

                expect(props.prevRides.rows[0]).toEqual({
                    position: 1,
                    label: '8/1/2026',
                    timeGap: '+0:08',
                    distanceGap: '12m',
                    isCurrent: false,
                    avatar: { shirt: 'red', helmet: 'blue' },
                    speed: 24.5,
                    power: 180,
                    heartrate: 140,
                    lat: 51.1,
                    lng: 6.2,
                    tsStart: 1000
                })
            })

            test('carries lat/lng/tsStart through for map-marker placement; undefined when the source row has none', () => {
                MockActivityRide.getPrevRidesListDisplay.mockReturnValue([
                    makePrevRideRow({ lat: undefined, lng: undefined, tsStart: undefined })
                ])

                const props: any = s.getPageDisplayProps()

                expect(props.prevRides.rows[0].lat).toBeUndefined()
                expect(props.prevRides.rows[0].lng).toBeUndefined()
                expect(props.prevRides.rows[0].tsStart).toBeUndefined()
            })

            test('maps the current rider row: title "current" -> label "You", isCurrent true', () => {
                MockActivityRide.getPrevRidesListDisplay.mockReturnValue([makePrevRideRow({ title: 'current', position: 2 })])

                const props: any = s.getPageDisplayProps()

                expect(props.prevRides.rows[0].label).toBe('You')
                expect(props.prevRides.rows[0].isCurrent).toBe(true)
            })

            test('formats FormattedNumber speed/distanceGap down to the plain shapes PrevRidesRowProps expects', () => {
                MockActivityRide.getPrevRidesListDisplay.mockReturnValue([makePrevRideRow({
                    speed: { value: 30, unit: 'km/h' },
                    distanceGap: { value: 45, unit: 'm' }
                })])

                const props: any = s.getPageDisplayProps()

                expect(props.prevRides.rows[0].speed).toBe(30)
                expect(props.prevRides.rows[0].distanceGap).toBe('45m')
            })
        })

        describe('hasMore', () => {
            test('false when the returned rows already cover the full field', () => {
                MockActivityRide.getPrevRidesListDisplay.mockReturnValue([
                    makePrevRideRow({ position: 1 }),
                    makePrevRideRow({ position: 2 })
                ])

                const props: any = s.getPageDisplayProps()

                expect(props.prevRides.hasMore).toBe(false)
            })

            test('true when the last row\'s position exceeds the returned row count (field was trimmed)', () => {
                MockActivityRide.getPrevRidesListDisplay.mockReturnValue([
                    makePrevRideRow({ position: 1 }),
                    makePrevRideRow({ position: 5 })
                ])

                const props: any = s.getPageDisplayProps()

                expect(props.prevRides.hasMore).toBe(true)
            })
        })

        describe('setPrevRidesVisibleRows', () => {
            test('passes the value through to getPrevRidesListDisplay() and emits page-update', () => {
                s.openPage()
                const updateSpy = jest.fn()
                s.getPageObserver().on('page-update', updateSpy)

                s.setPrevRidesVisibleRows(4)
                s.getPageDisplayProps()

                expect(MockActivityRide.getPrevRidesListDisplay).toHaveBeenCalledWith(4)
                expect(updateSpy).toHaveBeenCalled()
            })

            test('logs and swallows errors', () => {
                MockActivityRide.getPrevRidesListDisplay.mockImplementation(() => { throw new Error('boom') })
                expect(() => s.setPrevRidesVisibleRows(4)).not.toThrow()
            })
        })

        describe('getPrevRidesRows', () => {
            test('returns the live rows, independent of the page-update cycle', () => {
                MockActivityRide.getPrevRidesListDisplay.mockReturnValue([makePrevRideRow()])
                expect(s.getPrevRidesRows()).toHaveLength(1)

                MockActivityRide.getPrevRidesListDisplay.mockReturnValue([makePrevRideRow(), makePrevRideRow({ position: 2 })])
                expect(s.getPrevRidesRows()).toHaveLength(2)
            })

            test('returns an empty array and swallows errors', () => {
                MockActivityRide.getPrevRidesListDisplay.mockImplementation(() => { throw new Error('boom') })
                expect(s.getPrevRidesRows()).toEqual([])
            })
        })

        describe('setPrevRidesMode / onExpandPrevRides / onCollapsePrevRides', () => {
            test('defaults to "list"', () => {
                MockActivityRide.getPrevRidesListDisplay.mockReturnValue([makePrevRideRow()])

                expect((s.getPageDisplayProps() as any).prevRides.mode).toBe('list')
            })

            test('setPrevRidesMode("condensed") switches the mode and emits page-update', () => {
                MockActivityRide.getPrevRidesListDisplay.mockReturnValue([makePrevRideRow()])
                s.openPage()
                const updateSpy = jest.fn()
                s.getPageObserver().on('page-update', updateSpy)

                s.setPrevRidesMode('condensed')

                expect((s.getPageDisplayProps() as any).prevRides.mode).toBe('condensed')
                expect(updateSpy).toHaveBeenCalled()
            })

            test('onExpandPrevRides() switches "condensed" -> "list"', () => {
                MockActivityRide.getPrevRidesListDisplay.mockReturnValue([makePrevRideRow()])
                s.setPrevRidesMode('condensed')

                s.onExpandPrevRides()

                expect((s.getPageDisplayProps() as any).prevRides.mode).toBe('list')
            })

            test('onCollapsePrevRides() switches "list" -> "condensed"', () => {
                MockActivityRide.getPrevRidesListDisplay.mockReturnValue([makePrevRideRow()])

                s.onCollapsePrevRides()

                expect((s.getPageDisplayProps() as any).prevRides.mode).toBe('condensed')
            })
        })
    })

    // ---- iOS iCloud video access: ride-visit tracking, playability gate, videoRemoval ----------

    const makeRoute = (id: string, next?: string) => ({
        description: { id },
        details: { id, next }
    })

    const emitVideoStateUpdate = (rideObserver: Observer, state: string) => {
        rideObserver.emit('state-update', state)
    }

    describe('ride-visit tracking (RouteVideoAvailabilityService integration)', () => {

        let rideObserver: Observer

        beforeEach(() => {
            MockRideDisplay.getRideType.mockReturnValue('Video')
            rideObserver = new Observer()
            MockRideDisplay.getObserver.mockReturnValue(rideObserver);
            (s as any).isInitialized = true // skip the async init dance so handlers register synchronously
        })

        test('does not latch a visit or report a start before the first Started state-update', () => {
            s.openPage()
            emitVideoStateUpdate(rideObserver, 'Active')

            expect(MockRouteVideoAvailability.onRideStarted).not.toHaveBeenCalled()
        })

        test('latches "Started" exactly once and captures the selected route + next-video chain', () => {
            MockRouteList.getSelected.mockReturnValue(makeRoute('r1', 'r2'))
            MockRouteList.getCard.mockImplementation((id: string) => ({
                getData: () => id === 'r2' ? makeRoute('r2') : undefined
            }))
            MockRideDisplay.getDisplayProperties.mockReturnValue({
                state: 'Started', video: { src: 'path1' }, route: makeRoute('r1', 'r2')
            })

            s.openPage()
            emitVideoStateUpdate(rideObserver, 'Started')
            emitVideoStateUpdate(rideObserver, 'Started')

            expect(MockRouteVideoAvailability.onRideStarted).toHaveBeenCalledTimes(1)
            expect(MockRouteVideoAvailability.onRideStarted).toHaveBeenCalledWith(['r1', 'r2'], ['path1'])
        })

        test('a redundant stopRide() re-emitting state-update (Finished, then Idle) does not re-latch or report a second start', () => {
            MockRouteList.getSelected.mockReturnValue(makeRoute('r1'))

            s.openPage()
            emitVideoStateUpdate(rideObserver, 'Started')
            emitVideoStateUpdate(rideObserver, 'Finished')
            emitVideoStateUpdate(rideObserver, 'Idle')

            expect(MockRouteVideoAvailability.onRideStarted).toHaveBeenCalledTimes(1)
            expect(MockRouteVideoAvailability.onRideLeft).not.toHaveBeenCalled()
        })

        test('a non-transition closePage() after Started reports the visit left exactly once', () => {
            MockRouteList.getSelected.mockReturnValue(makeRoute('r1'))

            s.openPage()
            emitVideoStateUpdate(rideObserver, 'Started')
            s.closePage()

            expect(MockRouteVideoAvailability.onRideLeft).toHaveBeenCalledTimes(1)
        })

        test('double closePage() only reports the visit left once', () => {
            MockRouteList.getSelected.mockReturnValue(makeRoute('r1'))

            s.openPage()
            emitVideoStateUpdate(rideObserver, 'Started')
            s.closePage()
            s.closePage()

            expect(MockRouteVideoAvailability.onRideLeft).toHaveBeenCalledTimes(1)
        })

        test('closePage() on a ride that never started does not report a visit left', () => {
            s.openPage()
            s.closePage()

            expect(MockRouteVideoAvailability.onRideLeft).not.toHaveBeenCalled()
        })

        test('a transition close (mid-ride view swap) is swallowed and never reports the visit left', () => {
            MockRouteList.getSelected.mockReturnValue(makeRoute('r1'))

            s.openPage()
            emitVideoStateUpdate(rideObserver, 'Started')

            // route-ends-first mid-ride type flip, exactly as onViewChanged() sets it
            rideObserver.emit('view-changed')
            s.closePage()

            expect(MockRouteVideoAvailability.onRideLeft).not.toHaveBeenCalled()
        })

        test('a fresh openPage() starts a new visit that can latch and exit independently of the previous one', () => {
            MockRouteList.getSelected.mockReturnValue(makeRoute('r1'))

            s.openPage()
            emitVideoStateUpdate(rideObserver, 'Started')
            s.closePage()
            expect(MockRouteVideoAvailability.onRideLeft).toHaveBeenCalledTimes(1)

            s.openPage()
            s.closePage()

            // second visit never reached Started, so it must not report a second "left"
            expect(MockRouteVideoAvailability.onRideLeft).toHaveBeenCalledTimes(1)
        })

        test('never calls stop()/ensureFinalized() on the availability service - read-only', () => {
            MockRouteList.getSelected.mockReturnValue(makeRoute('r1'))

            s.openPage()
            emitVideoStateUpdate(rideObserver, 'Started')
            s.closePage()

            expect((MockRouteVideoAvailability as any).stop).toBeUndefined()
            expect((MockRouteVideoAvailability as any).ensureFinalized).toBeUndefined()
        })

        test('resumePage() calls RouteVideoAvailabilityService.onForeground()', async () => {
            await s.resumePage()
            expect(MockRouteVideoAvailability.onForeground).toHaveBeenCalledTimes(1)
        })

        test('resumePage() logs and swallows an onForeground() rejection', async () => {
            MockRouteVideoAvailability.onForeground.mockRejectedValueOnce(new Error('boom'))
            await expect(s.resumePage()).resolves.toBeUndefined()
            expect(s.logError).toHaveBeenCalled()
        })
    })

    describe('video playability gate (getVideoRideDisplayProps)', () => {

        beforeEach(() => {
            MockRideDisplay.getRideType.mockReturnValue('Video')
        })

        test('binding unsupported (state "unknown") leaves the video entry unchanged', () => {
            const onLoadError = jest.fn()
            MockRideDisplay.getState.mockReturnValue('Active')
            MockRideDisplay.getDisplayProperties.mockReturnValue({
                state: 'Active', video: { src: 'path1', onLoadError }, route: makeRoute('r1')
            })
            MockRouteVideoAvailability.getStatus.mockReturnValue({ state: 'unknown' })

            const props: any = s.getPageDisplayProps()

            expect(props.video.src).toBe('path1')
            expect(onLoadError).not.toHaveBeenCalled()
        })

        test('"ready" status leaves the video entry unchanged', () => {
            const onLoadError = jest.fn()
            MockRideDisplay.getState.mockReturnValue('Active')
            MockRideDisplay.getDisplayProperties.mockReturnValue({
                state: 'Active', video: { src: 'path1', onLoadError }, route: makeRoute('r1')
            })
            MockRouteVideoAvailability.getStatus.mockReturnValue({ state: 'ready' })

            const props: any = s.getPageDisplayProps()

            expect(props.video.src).toBe('path1')
            expect(onLoadError).not.toHaveBeenCalled()
        })

        test('"checking" (pending) status omits src without calling onLoadError', () => {
            const onLoadError = jest.fn()
            MockRideDisplay.getState.mockReturnValue('Active')
            MockRideDisplay.getDisplayProperties.mockReturnValue({
                state: 'Active', video: { src: 'path1', onLoadError }, route: makeRoute('r1')
            })
            MockRouteVideoAvailability.getStatus.mockReturnValue({ state: 'checking' })

            const props: any = s.getPageDisplayProps()

            expect(props.video.src).toBeUndefined()
            expect(onLoadError).not.toHaveBeenCalled()
        })

        test('a not-playable status omits src and reports the ST reason via the entry\'s own onLoadError', () => {
            const onLoadError = jest.fn()
            MockRideDisplay.getState.mockReturnValue('Active')
            MockRideDisplay.getDisplayProperties.mockReturnValue({
                state: 'Active', video: { src: 'path1', onLoadError }, route: makeRoute('r1')
            })
            MockRouteVideoAvailability.getStatus.mockReturnValue({ state: 'not-downloaded' })
            MockRouteVideoAvailability.getStartOverlayReason.mockReturnValue('Part 1: download it under Routes.')

            const props: any = s.getPageDisplayProps()

            expect(props.video.src).toBeUndefined()
            expect(onLoadError).toHaveBeenCalledTimes(1)
            expect(onLoadError).toHaveBeenCalledWith(expect.objectContaining({ message: 'Part 1: download it under Routes.' }))
        })

        test('does not re-fire onLoadError on a repeated render while the not-playable state is unchanged', () => {
            const onLoadError = jest.fn()
            MockRideDisplay.getState.mockReturnValue('Active')
            MockRideDisplay.getDisplayProperties.mockReturnValue({
                state: 'Active', video: { src: 'path1', onLoadError }, route: makeRoute('r1')
            })
            MockRouteVideoAvailability.getStatus.mockReturnValue({ state: 'not-downloaded' })

            s.getPageDisplayProps()
            s.getPageDisplayProps()
            s.getPageDisplayProps()

            expect(onLoadError).toHaveBeenCalledTimes(1)
        })

        test('re-fires onLoadError once the not-playable state actually changes', () => {
            const onLoadError = jest.fn()
            MockRideDisplay.getState.mockReturnValue('Active')
            MockRideDisplay.getDisplayProperties.mockReturnValue({
                state: 'Active', video: { src: 'path1', onLoadError }, route: makeRoute('r1')
            })
            MockRouteVideoAvailability.getStatus.mockReturnValue({ state: 'not-downloaded' })

            s.getPageDisplayProps()
            MockRouteVideoAvailability.getStatus.mockReturnValue({ state: 'download-failed' })
            s.getPageDisplayProps()

            expect(onLoadError).toHaveBeenCalledTimes(2)
        })

        test('gates each entry of a multi-video chain independently, by its own routeId', () => {
            const onLoadErrorReady = jest.fn()
            const onLoadErrorBlocked = jest.fn()
            MockRideDisplay.getState.mockReturnValue('Active')
            MockRideDisplay.getDisplayProperties.mockReturnValue({
                state: 'Active',
                videos: [
                    { src: 'path1', id: 'r1', onLoadError: onLoadErrorReady, hidden: false },
                    { src: 'path2', id: 'r2', onLoadError: onLoadErrorBlocked, hidden: true }
                ],
                route: makeRoute('r1')
            })
            MockRouteVideoAvailability.getStatus.mockImplementation((routeId: string) => (
                routeId === 'r1' ? { state: 'ready' } : { state: 'not-downloaded' }
            ))

            const props: any = s.getPageDisplayProps()

            expect(props.videos[0].src).toBe('path1')
            expect(props.videos[1].src).toBeUndefined()
            expect(onLoadErrorReady).not.toHaveBeenCalled()
            expect(onLoadErrorBlocked).toHaveBeenCalledTimes(1)
        })

        test('reports the currently active (non-hidden) video paths to setActiveRidePaths on every render', () => {
            MockRideDisplay.getState.mockReturnValue('Active')
            MockRideDisplay.getDisplayProperties.mockReturnValue({
                state: 'Active',
                videos: [
                    { src: 'path1', id: 'r1', hidden: false },
                    { src: 'path2', id: 'r2', hidden: true }
                ],
                route: makeRoute('r1')
            })
            MockRouteVideoAvailability.getStatus.mockReturnValue({ state: 'ready' })

            s.getPageDisplayProps()

            expect(MockRouteVideoAvailability.setActiveRidePaths).toHaveBeenCalledWith(['path1'])
        })

        test('no route id resolvable (loosely-typed fixture) leaves the entry untouched', () => {
            const onLoadError = jest.fn()
            MockRideDisplay.getState.mockReturnValue('Active')
            MockRideDisplay.getDisplayProperties.mockReturnValue({
                state: 'Active', video: { src: 'path1', onLoadError }, route: { id: 'r1' }
            })
            MockRouteVideoAvailability.getStatus.mockReturnValue({ state: 'not-downloaded' })

            const props: any = s.getPageDisplayProps()

            expect(props.video.src).toBe('path1')
            expect(onLoadError).not.toHaveBeenCalled()
        })
    })

    describe('menuProps.videoRemoval', () => {

        beforeEach(() => {
            MockRideDisplay.getRideType.mockReturnValue('Video')
        })

        test('undefined when no visit route ids have been captured yet', () => {
            s.onMenuOpen()
            expect(MockRouteVideoAvailability.getRideRemovalNotice).not.toHaveBeenCalled()
            expect((s.getPageDisplayProps() as any).menuProps.videoRemoval).toBeUndefined()
        })

        test('populated from getRideRemovalNotice() once a visit has captured route ids', () => {
            const rideObserver = new Observer()
            MockRideDisplay.getObserver.mockReturnValue(rideObserver);
            (s as any).isInitialized = true
            MockRouteList.getSelected.mockReturnValue(makeRoute('r1'))
            MockRouteVideoAvailability.getRideRemovalNotice.mockReturnValue({ pending: true, kept: false })

            s.openPage()
            emitVideoStateUpdate(rideObserver, 'Started')
            s.onMenuOpen()

            expect(MockRouteVideoAvailability.getRideRemovalNotice).toHaveBeenCalledWith(['r1'])
            expect((s.getPageDisplayProps() as any).menuProps.videoRemoval).toEqual({ pending: true, kept: false })
        })

        test('buildFinishedMenuProps() also carries videoRemoval', () => {
            const rideObserver = new Observer()
            MockRideDisplay.getObserver.mockReturnValue(rideObserver);
            (s as any).isInitialized = true
            MockRouteList.getSelected.mockReturnValue(makeRoute('r1'))
            MockRouteVideoAvailability.getRideRemovalNotice.mockReturnValue({ pending: false, kept: true })

            s.openPage()
            emitVideoStateUpdate(rideObserver, 'Started')
            emitVideoStateUpdate(rideObserver, 'Finished')

            expect((s.getPageDisplayProps() as any).menuProps.videoRemoval).toEqual({ pending: false, kept: true })
        })
    })

    describe('onVideoKeepInstead', () => {

        test('delegates to RouteVideoPageActions for every route id the current visit covers', () => {
            const rideObserver = new Observer()
            MockRideDisplay.getRideType.mockReturnValue('Video')
            MockRideDisplay.getObserver.mockReturnValue(rideObserver);
            (s as any).isInitialized = true
            MockRouteList.getSelected.mockReturnValue(makeRoute('r1', 'r2'))
            MockRouteList.getCard.mockImplementation((id: string) => ({
                getData: () => id === 'r2' ? makeRoute('r2') : undefined
            }))

            s.openPage()
            emitVideoStateUpdate(rideObserver, 'Started')

            s.onVideoKeepInstead()

            expect(MockRouteVideoPageActions.onVideoKeepInstead).toHaveBeenCalledWith('r1')
            expect(MockRouteVideoPageActions.onVideoKeepInstead).toHaveBeenCalledWith('r2')
            expect(MockRouteVideoPageActions.onVideoKeepInstead).toHaveBeenCalledTimes(2)
        })

        test('is a no-op when the visit never captured any route ids', () => {
            expect(() => s.onVideoKeepInstead()).not.toThrow()
            expect(MockRouteVideoPageActions.onVideoKeepInstead).not.toHaveBeenCalled()
        })
    })

    describe('ride view restriction (simulated ride)', () => {

        const notice = { id: 7, state: 'message', text: 'Street View isn\'t available in simulated rides. Showing the Map instead.', actions: [] }

        beforeEach(() => {
            MockRideDisplay.getRideType.mockReturnValue('GPX')
            MockRideDisplay.getState.mockReturnValue('Active')
            MockRideDisplay.getDisplayProperties.mockReturnValue({ rideView: 'map', rideViewRestriction: { cause: 'simulation', preferredView: 'sv' }, rideViewRestrictionNotice: notice })
            MockActivityRide.getActivity.mockReturnValue({ logs: [], time: 5 })
            MockActivityRide.getCurrentValues.mockReturnValue({ cadence: 80 })
            s.openPage()
        })

        describe('notice', () => {
            test('passed through once the start overlay and the gesture hint are gone', () => {
                expect((s.getPageDisplayProps() as any).rideViewRestrictionNotice).toEqual(notice)
            })

            test('held back while the start overlay is showing', () => {
                MockRideDisplay.getState.mockReturnValue('Starting')
                expect((s.getPageDisplayProps() as any).rideViewRestrictionNotice).toBeUndefined()
            })

            test('held back behind the gesture hint, without being consumed by any page read', () => {
                MockActivityRide.getActivity.mockReturnValue({ logs: [], time: 0 })
                MockActivityRide.getCurrentValues.mockReturnValue({ cadence: 0 })

                for (let i = 0; i < 5; i++) {
                    const props = s.getPageDisplayProps() as any
                    expect(props.gestureHint).toEqual({ visible: true })
                    expect(props.rideViewRestrictionNotice).toBeUndefined()
                }

                // hint is gone: the very same notice arrives
                MockActivityRide.getCurrentValues.mockReturnValue({ cadence: 40 })
                const props = s.getPageDisplayProps() as any
                expect(props.gestureHint).toBeNull()
                expect(props.rideViewRestrictionNotice).toEqual(notice)
                expect(props.rideViewRestrictionNotice.id).toBe(7)
            })

            test('the restriction itself is passed through', () => {
                expect((s.getPageDisplayProps() as any).rideViewRestriction).toEqual({ cause: 'simulation', preferredView: 'sv' })
            })

            test('onRideViewNoticeClosed informs the ride and refreshes the page', () => {
                const updateSpy = jest.fn()
                s.getPageObserver().on('page-update', updateSpy)

                s.onRideViewNoticeClosed()

                expect(MockRideDisplay.onRideViewNoticeClosed).toHaveBeenCalled()
                expect(updateSpy).toHaveBeenCalled()
            })

            test.each(['how-to', 'change-this'] as const)('action %s forwards and opens the dialog', (id) => {
                const updateSpy = jest.fn()
                s.getPageObserver().on('page-update', updateSpy)

                s.onRideViewNoticeAction(id)

                expect(MockRideDisplay.onRideViewNoticeAction).toHaveBeenCalledWith(id)
                expect((s.getPageDisplayProps() as any).rideViewRestrictionDialog).toMatchObject({ title: 'dialog' })
                expect(updateSpy).toHaveBeenCalled()
            })

            test('action dont-show-again forwards but keeps the dialog closed', () => {
                s.onRideViewNoticeAction('dont-show-again')

                expect(MockRideDisplay.onRideViewNoticeAction).toHaveBeenCalledWith('dont-show-again')
                expect((s.getPageDisplayProps() as any).rideViewRestrictionDialog).toBeNull()
            })
        })

        describe('dialog', () => {
            test('closed by default', () => {
                expect((s.getPageDisplayProps() as any).rideViewRestrictionDialog).toBeNull()
            })

            test('opens from the chip-row link and closes again, each with a page-update', () => {
                const updateSpy = jest.fn()
                s.getPageObserver().on('page-update', updateSpy)

                s.onOpenRideViewRestrictionDialog()
                expect((s.getPageDisplayProps() as any).rideViewRestrictionDialog).toMatchObject({ title: 'dialog' })
                expect(updateSpy).toHaveBeenCalledTimes(1)

                s.onCloseRideViewRestrictionDialog()
                expect((s.getPageDisplayProps() as any).rideViewRestrictionDialog).toBeNull()
                expect(updateSpy).toHaveBeenCalledTimes(2)
            })

            test('changing the reminder saves it and refreshes the open dialog', () => {
                s.onOpenRideViewRestrictionDialog()
                MockRideDisplay.getRideViewRestrictionDialogProps.mockReturnValue({ title: 'dialog', body: '', options: [], reminder: { label: 'r', checked: false } })
                const updateSpy = jest.fn()
                s.getPageObserver().on('page-update', updateSpy)

                s.onRideViewReminderChanged(false)

                expect(MockRideDisplay.setRideViewReminder).toHaveBeenCalledWith(false)
                expect((s.getPageDisplayProps() as any).rideViewRestrictionDialog.reminder.checked).toBe(false)
                expect(updateSpy).toHaveBeenCalled()
            })

            test('does not survive the page: closing it resets the dialog for the next ride', () => {
                s.onOpenRideViewRestrictionDialog()

                s.closePage()

                expect((s.getPageDisplayProps() as any).rideViewRestrictionDialog).toBeNull()
            })

            test('opening the page for a new ride starts without a dialog', () => {
                s.onOpenRideViewRestrictionDialog()

                s.openPage()

                expect((s.getPageDisplayProps() as any).rideViewRestrictionDialog).toBeNull()
            })

            test('is closed once the ride has finished', () => {
                s.openPage()
                s.onOpenRideViewRestrictionDialog()

                ;(s as any).onDisplayStateUpdate('Finished')

                expect((s.getPageDisplayProps() as any).rideViewRestrictionDialog).toBeNull()
            })
        })

        describe('onDiscardSimulatedRide', () => {
            test('discards, closes the dialog and continues with Pairing', async () => {
                s.openPage()
                s.onOpenRideViewRestrictionDialog()

                await s.onDiscardSimulatedRide()

                expect(MockRideDisplay.discardSimulatedRide).toHaveBeenCalled()
                expect(MockBindings.ui.openPage).toHaveBeenCalledWith('/pairingStart')
                expect((s.getPageDisplayProps() as any).rideViewRestrictionDialog).toBeNull()
            })

            test('goes back to the content page if the ride could not be restored', async () => {
                s.openPage()
                MockRideDisplay.discardSimulatedRide.mockResolvedValue(false)
                MockAppState.getPersistedState.mockReturnValue('routes')

                await s.onDiscardSimulatedRide()

                expect(MockBindings.ui.openPage).toHaveBeenCalledWith('routes')
                expect(MockBindings.ui.openPage).not.toHaveBeenCalledWith('/pairingStart')
            })

            test('closes the page, like End Ride does', async () => {
                s.openPage()
                const closePage = jest.spyOn(s, 'closePage')

                await s.onDiscardSimulatedRide()

                expect(closePage).toHaveBeenCalled()
            })

            test('never throws', async () => {
                MockRideDisplay.discardSimulatedRide.mockRejectedValue(new Error('boom'))

                await expect(s.onDiscardSimulatedRide()).resolves.toBeUndefined()
            })
        })

        test('methods never throw if the ride display fails', () => {
            MockRideDisplay.onRideViewNoticeAction.mockImplementation(() => { throw new Error('boom') })
            MockRideDisplay.onRideViewNoticeClosed.mockImplementation(() => { throw new Error('boom') })
            MockRideDisplay.setRideViewReminder.mockImplementation(() => { throw new Error('boom') })
            MockRideDisplay.getRideViewRestrictionDialogProps.mockImplementation(() => { throw new Error('boom') })

            expect(() => s.onRideViewNoticeAction('how-to')).not.toThrow()
            expect(() => s.onRideViewNoticeClosed()).not.toThrow()
            expect(() => s.onRideViewReminderChanged(true)).not.toThrow()
            expect(() => s.onOpenRideViewRestrictionDialog()).not.toThrow()
        })
    })
})
