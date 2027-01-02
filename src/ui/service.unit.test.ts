import { EventLogger } from 'gd-eventlog'
import { UserInterfaceServcie } from './service'
import { IncyclistPlatform } from './types'
import { IncyclistPageService } from '../base/pages'
import * as deviceAccess from '../devices/access'
import * as devicePairing from '../devices/pairing'
import * as pairingVisit from '../devices/page/base/visit-log-factory'
import * as routes from '../routes'
import * as workouts from '../workouts'
import * as activities from '../activities'

describe('UserInterfaceServcie - onSessionStart', () => {

    let service: UserInterfaceServcie

    const setupMocks = (props: { isMobile?: boolean, isOnline?: boolean, sendResult?: boolean } = {}) => {
        (service as any).startQueueWorker = jest.fn()
        ;(service as any).startHeartbeatWorker = jest.fn()
        ;(service as any).getUserSettings = jest.fn().mockReturnValue({ getValue: jest.fn().mockReturnValue({}) })
        ;(service as any).getFeatureToggleSync = jest.fn().mockReturnValue({ start: jest.fn() })
        ;(service as any).getBindings = jest.fn().mockReturnValue({ appInfo: {
            getOS: () => ({ platform: 'linux' }),
            getChannel: () => props.isMobile ? 'mobile' : 'desktop'
        } })
        ;(service as any).isOnline = jest.fn().mockReturnValue(props.isOnline ?? false)
        ;(service as any).sendMessage = jest.fn().mockReturnValue(props.sendResult ?? true)
        ;(service as any).queueMessage = jest.fn()
    }

    beforeEach(() => {
        service = new UserInterfaceServcie()
    })

    afterEach(() => {
        jest.clearAllMocks()
    })

    test('when online, sends the message immediately and does not also queue it', () => {
        setupMocks({ isOnline: true, sendResult: true })

        service['onSessionStart']()

        expect((service as any).sendMessage).toHaveBeenCalledTimes(1)
        expect((service as any).queueMessage).not.toHaveBeenCalled()
    })

    test('when mobile, sends the message immediately and does not also queue it', () => {
        setupMocks({ isMobile: true, sendResult: true })

        service['onSessionStart']()

        expect((service as any).sendMessage).toHaveBeenCalledTimes(1)
        expect((service as any).queueMessage).not.toHaveBeenCalled()
    })

    test('when neither mobile nor online, queues the message and does not attempt to send it', () => {
        setupMocks({ isMobile: false, isOnline: false })

        service['onSessionStart']()

        expect((service as any).sendMessage).not.toHaveBeenCalled()
        expect((service as any).queueMessage).toHaveBeenCalledTimes(1)
    })

    test('when the immediate send fails, falls back to queuing the message', () => {
        setupMocks({ isOnline: true, sendResult: false })

        service['onSessionStart']()

        expect((service as any).sendMessage).toHaveBeenCalledTimes(1)
        expect((service as any).queueMessage).toHaveBeenCalledTimes(1)
    })
})

describe('UserInterfaceServcie - initLogging', () => {

    let service: UserInterfaceServcie

    const setupMocks = (platform: IncyclistPlatform) => {
        service['platform'] = platform
        service['version'] = '1.0.0'
        ;(service as any).getBindings = jest.fn().mockReturnValue({
            appInfo: { getAppVersion: jest.fn().mockReturnValue('1.0.0') },
            logging: { createAdapter: jest.fn().mockReturnValue(null) }
        })
        ;(service as any).getUserSettings = jest.fn().mockReturnValue({
            get: jest.fn().mockReturnValue('test-uuid-1234'),
            getValue: jest.fn().mockReturnValue('production')
        })
    }

    beforeEach(() => {
        service = new UserInterfaceServcie()
    })

    afterEach(() => {
        jest.restoreAllMocks()
    })

    test.each(['desktop', 'mobile', 'web'] as const)('includes app-channel:%s in the permanent log globals', (platform) => {
        setupMocks(platform)
        const setGlobalSpy = jest.spyOn(EventLogger.prototype, 'setGlobal')

        service['initLogging']()

        expect(setGlobalSpy).toHaveBeenCalledWith(expect.objectContaining({
            'app-channel': platform,
            version: '1.0.0',
            appVersion: '1.0.0',
            uuid: 'test-uuid-1234'
        }))
    })
})

jest.mock('../devices/access', () => ({
    ...jest.requireActual('../devices/access'),
    useDeviceAccess: jest.fn(),
}))
jest.mock('../devices/pairing', () => ({
    ...jest.requireActual('../devices/pairing'),
    useDevicePairing: jest.fn(),
}))
jest.mock('../devices/page/base/visit-log-factory', () => ({
    ...jest.requireActual('../devices/page/base/visit-log-factory'),
    usePairingVisitTracker: jest.fn(),
    initPairingVisitTracker: jest.fn(),
}))
jest.mock('../routes', () => ({
    ...jest.requireActual('../routes'),
    useRouteList: jest.fn(),
    useFreeRideService: jest.fn(),
    useRouteHandover: jest.fn(() => ({ init: async () => undefined, stop: () => undefined })),
}))
jest.mock('../workouts', () => ({
    ...jest.requireActual('../workouts'),
    useWorkoutList: jest.fn(),
}))
jest.mock('../activities', () => ({
    ...jest.requireActual('../activities'),
    useActivityList: jest.fn(),
    useActiveRides: jest.fn(),
}))

describe('UserInterfaceServcie - preloadData', () => {
    let service: UserInterfaceServcie

    beforeEach(() => {
        service = new UserInterfaceServcie()
        ;(service as any).logError = jest.fn()

        const preloadResult = { wait: jest.fn().mockResolvedValue(undefined) }
        ;(routes.useRouteList as jest.Mock).mockReturnValue({ preload: jest.fn().mockReturnValue(preloadResult) })
        ;(routes.useFreeRideService as jest.Mock).mockReturnValue({ init: jest.fn().mockResolvedValue(undefined) })
        ;(workouts.useWorkoutList as jest.Mock).mockReturnValue({ preload: jest.fn().mockReturnValue(preloadResult) })
        ;(activities.useActivityList as jest.Mock).mockReturnValue({ preload: jest.fn().mockReturnValue(preloadResult) })
        ;(activities.useActiveRides as jest.Mock).mockReturnValue(undefined)
    })

    afterEach(() => {
        delete (service as any).logError
        jest.clearAllMocks()
    })

    // Regression test: ActiveRidesService only wires its routeList 'opened' listener in its own
    // constructor, and nothing else used to construct it before a ride was started - so the
    // route list's "N live" pill never populated if the list was opened earlier than that.
    test('constructs ActiveRidesService eagerly, before routes/workouts/activities finish preloading', async () => {
        await service.preloadData()

        expect(activities.useActiveRides).toHaveBeenCalled()
    })

    test('looks for routes of Video Studio after the routes were loaded', async () => {
        const order: string[] = []
        ;(routes.useRouteList as jest.Mock).mockReturnValue({ preload: () => ({ wait: async () => { order.push('routes') } }) })
        ;(routes.useRouteHandover as jest.Mock).mockReturnValueOnce({ init: async () => { order.push('handover') } })
        await service.preloadData()
        expect(order).toEqual(['routes', 'handover'])
    })
})

describe('UserInterfaceServcie - onAppExit', () => {

    let service: UserInterfaceServcie

    const setupMocks = (props: { pairingExit?: () => Promise<unknown> } = {}) => {
        service['isTerminating'] = false
        service['isTerminated'] = false
        ;(service as any).stopHeartbeatWorker = jest.fn()
        ;(service as any).sendAppExitMessage = jest.fn()

        jest.spyOn(IncyclistPageService, 'closePage').mockImplementation(() => undefined)
        ;(devicePairing.useDevicePairing as jest.Mock).mockReturnValue({
            exit: props.pairingExit ?? jest.fn().mockResolvedValue(true)
        })
        ;(deviceAccess.useDeviceAccess as jest.Mock).mockReturnValue({
            terminate: jest.fn().mockResolvedValue(undefined)
        })
    }

    beforeEach(() => {
        service = new UserInterfaceServcie()
        jest.useFakeTimers({ doNotFake: ['nextTick'] })
    })

    afterEach(() => {
        jest.useRealTimers()
        jest.restoreAllMocks()
    })

    test('resolves once device teardown finishes, well within the exit timeout', async () => {
        setupMocks()

        const result = await service.onAppExit()

        expect(result).toBe(true)
        expect(service['isTerminated']).toBe(true)
    })

    // Guards against a slow/hung device disconnect (e.g. a BLE adapter mid-connect)
    // preventing the app from ever exiting - enforced inside onAppExit() itself so
    // every caller (desktop, mobile) gets the guarantee without its own timeout logic.
    test('resolves anyway if device teardown does not finish before the exit timeout', async () => {
        const neverResolves = new Promise<boolean>(() => { /* intentionally never settles */ })
        setupMocks({ pairingExit: jest.fn().mockReturnValue(neverResolves) })

        const pending = service.onAppExit()
        await jest.advanceTimersByTimeAsync(5000)
        const result = await pending

        expect(result).toBe(true)
        expect(service['isTerminated']).toBe(true)
    })
})

describe('UserInterfaceServcie - pause', () => {

    let service: UserInterfaceServcie
    let disconnect: jest.Mock
    let mqDisconnect: jest.Mock

    const setupMocks = () => {
        disconnect = jest.fn().mockResolvedValue(true)
        mqDisconnect = jest.fn()
        jest.spyOn(IncyclistPageService, 'pausePage').mockResolvedValue(undefined as never)
        jest.spyOn(deviceAccess, 'useDeviceAccess').mockReturnValue({ disconnect } as never)
        ;(service as any).getMessageQueue = jest.fn().mockReturnValue({ disconnect: mqDisconnect })
        ;(service as any).logEvent = jest.fn()
        ;(service as any).logError = jest.fn()
    }

    beforeEach(() => {
        service = new UserInterfaceServcie()
        setupMocks()
    })

    afterEach(() => {
        jest.restoreAllMocks()
    })

    test('disconnects device access and message queue', async () => {
        await (service as any).pause()

        expect(disconnect).toHaveBeenCalled()
        expect(mqDisconnect).toHaveBeenCalled()
    })

    test('still disconnects when pausing the page fails', async () => {
        jest.spyOn(IncyclistPageService, 'pausePage').mockRejectedValue(new Error('X'))

        await (service as any).pause()

        expect(disconnect).toHaveBeenCalled()
        expect(mqDisconnect).toHaveBeenCalled()
        expect((service as any).logError).toHaveBeenCalledWith(expect.any(Error), 'pause:pausePage')
    })

    test('still disconnects the message queue when device access disconnect fails', async () => {
        disconnect.mockRejectedValue(new Error('X'))

        await (service as any).pause()

        expect(mqDisconnect).toHaveBeenCalled()
        expect((service as any).logError).toHaveBeenCalledWith(expect.any(Error), 'pause:disconnect')
    })

})

describe('UserInterfaceServcie - onAppPause / onAppResume background activity', () => {

    let service: UserInterfaceServcie
    let pauseBackgroundActivity: jest.Mock
    let resumeBackgroundActivity: jest.Mock

    beforeEach(() => {
        service = new UserInterfaceServcie()
        pauseBackgroundActivity = jest.fn().mockResolvedValue(undefined)
        resumeBackgroundActivity = jest.fn().mockResolvedValue(undefined)
        jest.spyOn(deviceAccess, 'useDeviceAccess').mockReturnValue({
            pauseBackgroundActivity, resumeBackgroundActivity
        } as never)
        ;(service as any).stopHeartbeatWorker = jest.fn()
        ;(service as any).startHeartbeatWorker = jest.fn()
        ;(service as any).logEvent = jest.fn()
        ;(service as any).logError = jest.fn()
        // UserInterfaceServcie is @Singleton, so `new` returns the instance shared by every
        // describe block in this file. Reset the guards onAppPause/onAppResume check, so this
        // block's outcome does not depend on what earlier blocks (e.g. onAppExit) left behind.
        ;(service as any).isTerminated = false
        ;(service as any).isTerminating = false
        ;(service as any).backgroundTimer = undefined
    })

    afterEach(() => {
        // onAppPause() schedules a real 5-minute backgroundTimer; left running it keeps the
        // Jest worker process alive after the test completes.
        clearTimeout((service as any).backgroundTimer)
        jest.restoreAllMocks()
    })

    test('onAppPause suspends background activity immediately, not behind the teardown timeout', async () => {
        await service.onAppPause()

        expect(pauseBackgroundActivity).toHaveBeenCalled()
    })

    test('a rejected pauseBackgroundActivity is caught and logged, not left unhandled', async () => {
        pauseBackgroundActivity.mockRejectedValue(new Error('X'))

        await expect(service.onAppPause()).resolves.toBe(true)
        // allow the un-awaited .catch() chain to settle
        await Promise.resolve()
        await Promise.resolve()

        expect((service as any).logError).toHaveBeenCalledWith(expect.any(Error), 'onAppPause:pauseBackgroundActivity')
    })

    test('onAppResume resumes background activity', async () => {
        await service.onAppResume()

        expect(resumeBackgroundActivity).toHaveBeenCalled()
    })

    test('a rejected resumeBackgroundActivity is caught and logged, not left unhandled', async () => {
        resumeBackgroundActivity.mockRejectedValue(new Error('X'))

        await expect(service.onAppResume()).resolves.toBe(true)
        await Promise.resolve()
        await Promise.resolve()

        expect((service as any).logError).toHaveBeenCalledWith(expect.any(Error), 'onAppResume:resumeBackgroundActivity')
    })

    test('a resume within the timeout clears backgroundTimer, not just the pending setTimeout, so a later cycle is unaffected', async () => {
        await service.onAppPause()
        expect((service as any).backgroundTimer).toBeDefined()

        await service.onAppResume()

        expect((service as any).backgroundTimer).toBeUndefined()
    })

    test('once the background timeout fires, backgroundTimer is reset so a later resume still calls resume()', async () => {
        jest.useFakeTimers()
        try {
            ;(service as any).pause = jest.fn().mockResolvedValue(undefined)
            ;(service as any).resume = jest.fn().mockResolvedValue(undefined)

            await service.onAppPause()
            jest.runAllTimers()
            await Promise.resolve()

            expect((service as any).pause).toHaveBeenCalled()
            expect((service as any).backgroundTimer).toBeUndefined()

            await service.onAppResume()

            expect((service as any).resume).toHaveBeenCalled()
        }
        finally {
            jest.useRealTimers()
        }
    })

})

describe('UserInterfaceServcie - onAppLaunch idempotency', () => {

    let service: UserInterfaceServcie

    beforeEach(() => {
        service = new UserInterfaceServcie()
        ;(service as any).isLaunched = false
        ;(service as any).isTerminated = false
        ;(service as any).isTerminating = false
        ;(service as any).initUserSettings = jest.fn().mockResolvedValue(undefined)
        ;(service as any).bindings = { secret: { init: jest.fn().mockResolvedValue(undefined) } }
        ;(service as any).initUser = jest.fn()
        ;(service as any).initLogging = jest.fn()
        ;(service as any).initClock = jest.fn()
        ;(service as any).createUserStats = jest.fn()
        ;(service as any).initPairingVisits = jest.fn()
        ;(service as any).initDeviceServices = jest.fn().mockResolvedValue(undefined)
        ;(service as any).preloadData = jest.fn().mockResolvedValue(undefined)
        ;(service as any).onSessionStart = jest.fn()
        ;(service as any).getAppState = jest.fn().mockReturnValue({ setAppFeatures: jest.fn() })
        ;(service as any).logEvent = jest.fn()
        ;(service as any).logError = jest.fn()
    })

    afterEach(() => {
        // UserInterfaceServcie is @Singleton (shared instance across every describe block in
        // this file) - plain property assignment isn't undone by restoreAllMocks(), so leaving
        // these in place would make later blocks call these stubs instead of the real
        // implementation they depend on (e.g. 'pairing visit hooks' calling initPairingVisits()
        // for real). Delete the own-properties so prototype methods take over again.
        for (const key of ['initUserSettings', 'initUser', 'initLogging', 'initClock', 'createUserStats',
            'initPairingVisits', 'initDeviceServices', 'preloadData', 'onSessionStart',
            'getAppState', 'logEvent', 'logError', 'sendAppExitMessage', 'closePairingVisitOnExit']) {
            delete (service as any)[key]
        }
        ;(service as any).isLaunched = false
        jest.restoreAllMocks()
    })

    test('a remount calling onAppLaunch again on a live runtime is skipped, not re-run', async () => {
        await service.onAppLaunch('mobile', '1.0.0')
        expect((service as any).initDeviceServices).toHaveBeenCalledTimes(1)
        expect((service as any).onSessionStart).toHaveBeenCalledTimes(1)

        await service.onAppLaunch('mobile', '1.0.0')

        expect((service as any).initDeviceServices).toHaveBeenCalledTimes(1)
        expect((service as any).onSessionStart).toHaveBeenCalledTimes(1)
        expect((service as any).logEvent).toHaveBeenCalledWith({ message: 'onAppLaunch skipped', reason: 'already-launched' })
    })

    test('a second call during a running launch waits for it instead of launching again', async () => {
        let finishSettings: () => void = () => {}
        ;(service as any).initUserSettings = jest.fn(() => new Promise<void>(resolve => { finishSettings = resolve }))

        const first = service.onAppLaunch('mobile', '1.0.0')
        let secondDone = false
        const second = service.onAppLaunch('mobile', '1.0.0').then(() => { secondDone = true })

        await new Promise(resolve => setImmediate(resolve))
        expect(secondDone).toBe(false)

        finishSettings()
        await Promise.all([first, second])

        expect((service as any).createUserStats).toHaveBeenCalledTimes(1)
        expect((service as any).onSessionStart).toHaveBeenCalledTimes(1)
        expect((service as any).logEvent).toHaveBeenCalledWith({ message: 'onAppLaunch skipped', reason: 'launch-in-progress' })
    })

    test('a failed launch can be repeated', async () => {
        ;(service as any).initUserSettings = jest.fn().mockRejectedValueOnce(new Error('failed')).mockResolvedValue(undefined)

        await service.onAppLaunch('mobile', '1.0.0')
        expect((service as any).createUserStats).not.toHaveBeenCalled()

        await service.onAppLaunch('mobile', '1.0.0')
        expect((service as any).createUserStats).toHaveBeenCalledTimes(1)
    })

    test('the clock is started once at launch, after the logging was initialized', async () => {
        const order:string[] = []
        ;(service as any).initLogging = jest.fn(()=>order.push('logging'))
        ;(service as any).initClock = jest.fn(()=>order.push('clock'))

        await service.onAppLaunch('mobile', '1.0.0')
        await service.onAppLaunch('mobile', '1.0.0')

        expect(order).toEqual(['logging','clock'])
    })

    test('onAppExit resets isLaunched, so a genuine relaunch after exit runs again', async () => {
        await service.onAppLaunch('mobile', '1.0.0')
        expect((service as any).isLaunched).toBe(true)

        ;(service as any).sendAppExitMessage = jest.fn()
        ;(service as any).closePairingVisitOnExit = jest.fn()
        jest.spyOn(IncyclistPageService, 'closePage').mockImplementation(() => {})
        ;(devicePairing.useDevicePairing as jest.Mock).mockReturnValue({ exit: jest.fn().mockResolvedValue(true) })
        jest.spyOn(deviceAccess, 'useDeviceAccess').mockReturnValue({ terminate: jest.fn().mockResolvedValue(undefined) } as never)
        await service.onAppExit()
        expect((service as any).isLaunched).toBe(false)

        await service.onAppLaunch('mobile', '1.0.0')

        expect((service as any).initDeviceServices).toHaveBeenCalledTimes(2)
        expect((service as any).isLaunched).toBe(true)
    })
})

describe('UserInterfaceServcie - pairing visit hooks', () => {

    let service: UserInterfaceServcie
    let tracker: { onAppLaunch: jest.Mock, onAppExit: jest.Mock, onBackground: jest.Mock, onForeground: jest.Mock }
    let calls: string[]

    beforeEach(() => {
        jest.useFakeTimers({ doNotFake: ['nextTick'] })
        service = new UserInterfaceServcie()
        calls = []
        tracker = {
            onAppLaunch: jest.fn(),
            onAppExit: jest.fn(() => { calls.push('onAppExit') }),
            onBackground: jest.fn(),
            onForeground: jest.fn(),
        }
        ;(pairingVisit.initPairingVisitTracker as jest.Mock).mockReturnValue(tracker)
        ;(pairingVisit.usePairingVisitTracker as jest.Mock).mockReturnValue(tracker)
        ;(devicePairing.useDevicePairing as jest.Mock).mockReturnValue({
            getState: jest.fn().mockReturnValue({ canStartRide: true }),
            exit: jest.fn().mockResolvedValue(true),
        })
        jest.spyOn(deviceAccess, 'useDeviceAccess').mockReturnValue({
            terminate: jest.fn().mockResolvedValue(undefined),
            pauseBackgroundActivity: jest.fn().mockResolvedValue(undefined),
            resumeBackgroundActivity: jest.fn().mockResolvedValue(undefined),
        } as never)
        ;(service as any).stopHeartbeatWorker = jest.fn()
        ;(service as any).startHeartbeatWorker = jest.fn()
        ;(service as any).sendAppExitMessage = jest.fn()
        ;(service as any).logEvent = jest.fn()
        ;(service as any).logError = jest.fn()
        ;(service as any).isTerminated = false
        ;(service as any).isTerminating = false
        ;(service as any).backgroundTimer = undefined
    })

    afterEach(() => {
        clearTimeout((service as any).backgroundTimer)
        jest.useRealTimers()
        jest.restoreAllMocks()
    })

    test.each([true, false])('launch builds the tracker for the platform and passes isNewUser=%s', (isNewUser) => {
        service['platform'] = 'mobile'
        ;(service as any).getUserSettings = jest.fn().mockReturnValue({ isNewUser: () => isNewUser })

        service['initPairingVisits']()

        expect(pairingVisit.initPairingVisitTracker).toHaveBeenCalledWith('mobile')
        expect(tracker.onAppLaunch).toHaveBeenCalledWith(isNewUser)
    })

    test('app exit closes the visit with the pairing canStartRide before the page is closed', async () => {
        jest.spyOn(IncyclistPageService, 'closePage').mockImplementation(() => { calls.push('closePage') })

        await service.onAppExit()

        expect(tracker.onAppExit).toHaveBeenCalledWith(true)
        expect(calls).toEqual(['onAppExit', 'closePage'])
    })

    test('a tracker failure on app exit does not stop the exit', async () => {
        jest.spyOn(IncyclistPageService, 'closePage').mockImplementation(() => undefined)
        tracker.onAppExit.mockImplementation(() => { throw new Error('X') })

        await expect(service.onAppExit()).resolves.toBe(true)
        expect((service as any).logError).toHaveBeenCalledWith(expect.any(Error), 'closePairingVisitOnExit')
    })

    test('app pause backgrounds the visit immediately, app resume foregrounds it', async () => {
        await service.onAppPause()
        expect(tracker.onBackground).toHaveBeenCalledWith({ canStartRide: true })

        await service.onAppResume()
        expect(tracker.onForeground).toHaveBeenCalled()
    })
})

