
import { Step } from "../../workouts";
import { EventEmitter } from 'node:events'
import { Device } from 'tcx-builder'
import { Inject } from '../../base/decorators'
import { Workout } from '../../workouts'
import { RideDisplayService } from './service'
import { Observer } from '../../base/types'
import { RideType } from '../base'
import { RideModeService } from '../base/base'
import sydney from '../../../__tests__/data/routes/sydney.json'
import { Route } from '../../routes/base/model/route'
import { createFromJson } from '../../routes'
import { RouteApiDetail } from '../../routes/base/api/types'
import { waitNextTick } from '../../utils'

const OC = expect.objectContaining
describe('RideDisplayService', () => {

    describe('powerUp', () => {

        let service: RideDisplayService
        let activityValues = {}
        let limits = {}
        let devicePowerUp = jest.fn()


        const simulateData = (s, data: Device) => {
            s.onDeviceData(data, '123')
        }

        const setupMocks = (s, props?: { workout: Workout, activityObserver: Observer }) => {
            let unselected = false
            Inject('ActivityRide', {
                getActivity: jest.fn().mockReturnValue({}),
                init: jest.fn().mockReturnValue(props?.activityObserver ?? new Observer()),
                getCurrentValues: jest.fn().mockReturnValue(activityValues)
            })
            Inject('WorkoutList', {
                getSelected: jest.fn().mockReturnValue(props?.workout),
                getStartSettings: jest.fn().mockReturnValue({ ftp: 200, useErgMode: true })
            })
            Inject('RouteList', {
                getSelected: jest.fn().mockReturnValue(null),
                getStartSettings: jest.fn().mockReturnValue({})
            })
            Inject('DeviceRide', {
                sendUpdate: jest.fn(),
                getControlAdapter: jest.fn(),
                getCyclingMode: jest.fn()
            })
            Inject('UIBinding', {
                enableScreensaver: jest.fn(),
                disableScreensaver: jest.fn(),
            })
            Inject('GoogleMaps', {
                hasPersonalApiKey: jest.fn().mockReturnValue(true),
                hasDevelopmentApiKey: jest.fn().mockReturnValue(false)

            })


            s.startDevices = jest.fn(() => {
                s.onStartCompleted()
                props?.activityObserver.emit('started')
            })
            s.devicePowerUp = devicePowerUp

        }

        const cleanupMocks = (s) => {
            s.reset()
            jest.resetAllMocks()
            Inject('ActivityRide',null)
            Inject('WorkoutList',null)
            Inject('RouteList',null)
            Inject('DeviceRide',null)
            Inject('UIBinding',null)
            Inject('GoogleMaps', null)
        }

        beforeEach(() => {
            Inject('UserSettings', {
                get: jest.fn().mockReturnValue(process.env.DEBUG),
                getValue: jest.fn().mockReturnValue(process.env.DEBUG)
            })

            service = new RideDisplayService()
        })

        afterEach(() => {
            if (service)
                cleanupMocks(service)
        })

        test('arrow-up after workout was stopped by user', () => {
            const workout = new Workout({ type: 'workout', name: 'Test Workout' })
            workout.addSegment({
                type: 'segment', text: 'Test Segment', repeat: 10, steps: [
                    { type: 'step', steady: true, work: true, duration: 120, power: { min: 100, max: 100, type: 'pct of FTP' }, text: 'Test Work' },
                    { type: 'step', steady: true, work: false, duration: 60, power: { min: 50, max: 50, type: 'pct of FTP' }, text: 'Test Relax' }
                ]
            })

            const a = new Observer()
            setupMocks(service, { workout, activityObserver: a })

            service.init()
            service.start()
            service.stopWorkout()

            service.onArrowKey({ key: 'ArrowUp' })
            expect(devicePowerUp).toHaveBeenCalled()



        })
    })

    describe('workout position (undo of step skips)', () => {
        let service: RideDisplayService
        let workoutRide: Record<string, jest.Mock>
        const snapshot = { manualTimeOffset: 0, trainingTime: 10, stepIndex: 1, workoutId: 'w1', skipCount: 0 }

        beforeEach(() => {
            Inject('UserSettings', { get: jest.fn(), getValue: jest.fn() })
            workoutRide = {
                inUse: jest.fn().mockReturnValue(true),
                getPositionSnapshot: jest.fn().mockReturnValue(snapshot),
                restorePosition: jest.fn().mockReturnValue(true),
                isLastStep: jest.fn().mockReturnValue(false)
            }
            Inject('WorkoutRide', workoutRide)
            service = new RideDisplayService()
        })

        afterEach(() => {
            service.reset()
            Inject('WorkoutRide', null)
            Inject('UserSettings', null)
        })

        test('getWorkoutPosition returns the snapshot of the workout', () => {
            expect(service.getWorkoutPosition()).toBe(snapshot)
        })

        test('getWorkoutPosition without a workout in use', () => {
            workoutRide.inUse.mockReturnValue(false)
            expect(service.getWorkoutPosition()).toBeUndefined()
            expect(workoutRide.getPositionSnapshot).not.toHaveBeenCalled()
        })

        test('restoreWorkoutPosition restores the position', () => {
            expect(service.restoreWorkoutPosition(snapshot)).toBe(true)
            expect(workoutRide.restorePosition).toHaveBeenCalledWith(snapshot)
        })

        test('restoreWorkoutPosition without a workout in use', () => {
            workoutRide.inUse.mockReturnValue(false)
            expect(service.restoreWorkoutPosition(snapshot)).toBe(false)
            expect(workoutRide.restorePosition).not.toHaveBeenCalled()
        })

        test('restoreWorkoutPosition error', () => {
            workoutRide.restorePosition.mockImplementation(() => { throw new Error('boom') })
            service.logError = jest.fn()
            expect(service.restoreWorkoutPosition(snapshot)).toBe(false)
            expect(service.logError).toHaveBeenCalled()
        })

        test('undo reverts the record of the ride like the skips edited it', () => {
            const internals = service as any
            const steps = [{ start: 0, end: 600, duration: 600 }, { start: 600, end: 625, duration: 25 }]
            internals.actualWorkout = { steps: steps.map(s => new Step({ ...s })), duration: 625 }
            const activity: any = { time: 6 }
            Inject('ActivityRide', { getActivity: () => activity })

            // a skip at t=6 shortens the first step and moves the second one forward
            internals.onForward(6, 594)
            expect(internals.actualWorkout.steps.map((s: any) => [s.start, s.end])).toEqual([[0, 6], [6, 31]])

            internals.onRestore(6, -594, 0, 1)

            expect(internals.actualWorkout.steps.map((s: any) => [s.start, s.end])).toEqual([[0, 600], [600, 625]])
            expect(internals.actualWorkout.duration).toBe(625)
            expect(activity.workout).toBe(internals.actualWorkout)
            Inject('ActivityRide', null)
        })

        test('undo of a burst reverts to the record before the first skip', () => {
            const internals = service as any
            internals.actualWorkout = { steps: [{ start: 0, end: 10 }, { start: 10, end: 20 }, { start: 20, end: 30 }].map(s => new Step({ ...s })), duration: 30 }
            const activity: any = { time: 2 }
            Inject('ActivityRide', { getActivity: () => activity })

            internals.onForward(2, 8)
            activity.time = 3
            internals.onForward(3, 1)
            internals.onRestore(3, -9, 0, 2)

            expect(internals.actualWorkout.steps.map((s: any) => [s.start, s.end])).toEqual([[0, 10], [10, 20], [20, 30]])
            Inject('ActivityRide', null)
        })

        test('undo without recorded skips leaves the record unchanged', () => {
            const internals = service as any
            internals.actualWorkout = { steps: [new Step({ start: 0, end: 10 })], duration: 10 }
            internals.onRestore(3, 0, 0, 1)
            expect(internals.actualWorkout.steps.map((s: any) => [s.start, s.end])).toEqual([[0, 10]])
        })

        test('isLastWorkoutStep passes the answer of the workout', () => {
            workoutRide.isLastStep.mockReturnValue(true)
            expect(service.isLastWorkoutStep()).toBe(true)
        })
    })

    // Regression: RidePageService.adjustLoad() needed a plain (no-workout) power/gear adjustment
    // that returns a PowerAdjustmentResult (devicePowerUp() itself is void, fire-and-forget) -
    // adjustDevicePower() is the same branching devicePowerUp() already performed, factored out so
    // both a returning and a void caller can share it.
    describe('adjustDevicePower', () => {
        let service: any
        let sendUpdate: jest.Mock
        let getExpectedTargetPower: jest.Mock
        let gearChange: jest.Mock
        let simulatorPowerUp: jest.Mock
        let getControlAdapter: jest.Mock
        let getCyclingMode: jest.Mock

        const mockMode = (overrides: object) => ({
            getName: jest.fn().mockReturnValue('Trainer'),
            isERG: jest.fn().mockReturnValue(false),
            isSIM: jest.fn().mockReturnValue(false),
            isResistance: jest.fn().mockReturnValue(false),
            ...overrides
        })

        beforeEach(() => {
            service = new RideDisplayService()
            sendUpdate = jest.fn()
            getExpectedTargetPower = jest.fn()
            gearChange = jest.fn()
            simulatorPowerUp = jest.fn()
            getControlAdapter = jest.fn().mockReturnValue({ udid: '123' })
            getCyclingMode = jest.fn()

            service.getDeviceRide = jest.fn().mockReturnValue({ getControlAdapter, getCyclingMode })
            service.getRideModeService = jest.fn().mockReturnValue({ sendUpdate, getExpectedTargetPower })
            service.gearChange = gearChange
            service.simulatorPowerUp = simulatorPowerUp
        })

        // RideDisplayService is a @Singleton - without this, the instance stubs above would leak
        // into every later describe block's `new RideDisplayService()` in this file.
        afterEach(() => {
            service.reset()
        })

        test('no control adapter -> undefined, nothing called', () => {
            getControlAdapter.mockReturnValue(undefined)

            const result = service.adjustDevicePower(50)

            expect(result).toBeUndefined()
            expect(sendUpdate).not.toHaveBeenCalled()
            expect(gearChange).not.toHaveBeenCalled()
        })

        test('Simulator mode -> simulatorPowerUp(), reports targetPower with an unknown (NaN) value', () => {
            getCyclingMode.mockReturnValue(mockMode({ getName: jest.fn().mockReturnValue('Simulator') }))

            const result = service.adjustDevicePower(50)

            expect(simulatorPowerUp).toHaveBeenCalledWith(expect.anything(), 50)
            expect(result).toEqual({ type: 'targetPower', value: NaN })
        })

        test('ERG mode -> sends targetPowerDelta, reports targetPower with an unknown (NaN) value', () => {
            getCyclingMode.mockReturnValue(mockMode({ isERG: jest.fn().mockReturnValue(true) }))

            const result = service.adjustDevicePower(50)

            expect(sendUpdate).toHaveBeenCalledWith({ targetPowerDelta: 50 })
            expect(result).toEqual({ type: 'targetPower', value: NaN })
        })

        test('ERG mode -> a change to less than 10W is not sent and reported as not applied', () => {
            getCyclingMode.mockReturnValue(mockMode({ isERG: jest.fn().mockReturnValue(true) }))

            getExpectedTargetPower.mockReturnValue(60)
            expect(service.adjustDevicePower(-50)?.applied).toBe(-50)
            expect(sendUpdate).toHaveBeenCalledTimes(1)

            getExpectedTargetPower.mockReturnValue(59)
            expect(service.adjustDevicePower(-50)?.applied).toBe(0)
            expect(sendUpdate).toHaveBeenCalledTimes(1)
        })

        // the first change is sent at once, the ones that follow while it is processed are sent as one
        test.each([
            ['the first change is applied at once', 0],
            ['the first change has to wait for another update of the device', 100],
        ])('ERG mode -> quick changes: reports what takes effect in total, %s', async (_title, applyDelay) => {
            jest.useFakeTimers()
            try {
                const mode = mockMode({ isERG: jest.fn().mockReturnValue(true), prevRequest: { targetPower: 140 } }) as any
                // same rule as in PowerBasedCyclingModeBase.checkForTempPowerAdjustments()
                const apply = (delta: number) => {
                    const targetPower = mode.prevRequest.targetPower + delta
                    if (targetPower >= 10)
                        mode.prevRequest = { targetPower }
                }
                const deviceUpdate = jest.fn(async (request: { targetPowerDelta: number }) => {
                    if (applyDelay)
                        await new Promise(done => setTimeout(done, applyDelay))
                    apply(request.targetPowerDelta)
                    await new Promise(done => setTimeout(done, 150))
                })
                getCyclingMode.mockReturnValue(mode)

                const rideMode = new RideModeService() as any
                rideMode.getDeviceRide = jest.fn().mockReturnValue({ getControlAdapter, getCyclingMode, sendUpdate: deviceUpdate })
                service.getRideModeService.mockReturnValue(rideMode)

                let applied = 0
                for (const step of [-50, -50, -50, -50, 5, -5]) {
                    applied += service.adjustDevicePower(step).applied
                    await jest.advanceTimersByTimeAsync(30)
                }
                await jest.advanceTimersByTimeAsync(2000)

                expect(applied).toBe(-100)
                expect(mode.prevRequest.targetPower).toBe(40)

                // UNDO
                service.adjustDevicePower(-applied)
                await jest.advanceTimersByTimeAsync(2000)
                expect(mode.prevRequest.targetPower).toBe(140)
            }
            finally {
                jest.useRealTimers()
            }
        })

        test('Simulator mode -> reports the change that takes effect: the power does not go below 0', () => {
            delete service.simulatorPowerUp
            const settings: Record<string, unknown> = { mode: 'Power', power: 15 }
            getCyclingMode.mockReturnValue(mockMode({
                getName: jest.fn().mockReturnValue('Simulator'),
                getSetting: jest.fn((key: string) => settings[key]),
                setSetting: jest.fn((key: string, value: unknown) => { settings[key] = value })
            }))

            expect(service.adjustDevicePower(-50)?.applied).toBe(-15)
            expect(service.adjustDevicePower(-50)?.applied).toBe(0)
            expect(service.adjustDevicePower(15)?.applied).toBe(15)
        })

        test('SIM mode -> gear shift, clamped to +/-5 and reported exactly',()=>{
            getCyclingMode.mockReturnValue(mockMode({ isSIM: jest.fn().mockReturnValue(true) }))

            const resultSmall = service.adjustDevicePower(5)
            expect(gearChange).toHaveBeenCalledWith(1)
            expect(resultSmall).toEqual({ type: 'gear', value: 1 })

            const resultLarge = service.adjustDevicePower(50)
            expect(gearChange).toHaveBeenCalledWith(5)
            expect(resultLarge).toEqual({ type: 'gear', value: 5 })
        })

        test('Resistance mode -> same gear-shift handling as SIM mode',()=>{
            getCyclingMode.mockReturnValue(mockMode({ isResistance: jest.fn().mockReturnValue(true) }))

            const result = service.adjustDevicePower(-50)

            expect(gearChange).toHaveBeenCalledWith(-5)
            expect(result).toEqual({ type: 'gear', value: -5 })
        })

        test('an unrecognised mode -> undefined, nothing called', () => {
            getCyclingMode.mockReturnValue(mockMode({}))

            const result = service.adjustDevicePower(50)

            expect(result).toBeUndefined()
            expect(sendUpdate).not.toHaveBeenCalled()
            expect(gearChange).not.toHaveBeenCalled()
            expect(simulatorPowerUp).not.toHaveBeenCalled()
        })

        test('devicePowerUp() delegates here and discards the result (existing void contract preserved)',()=>{
            getCyclingMode.mockReturnValue(mockMode({ isERG: jest.fn().mockReturnValue(true) }))

            const returned = service.devicePowerUp(50)

            expect(sendUpdate).toHaveBeenCalledWith({ targetPowerDelta: 50 })
            expect(returned).toBeUndefined()
        })
    })

    describe('toggleAllOverlays', () => {

        let service: RideDisplayService
        const emit = jest.fn()


        const setupMocks = (s:any, props?: { hidden?: boolean, sideViews?: object, rideType?:RideType, route?:Route, startSettings?:any, setFn? }) => {

            Inject('UserSettings', {
                get: jest.fn((k, d) => {
                    try {
                        const parts = k.split('.');
                        const overlay = parts[parts.length-1];
                        return props?.sideViews?.[overlay]??d
                    }
                    catch { return d}
                }),
                getValue: jest.fn((k, d) => {
                    try {
                        const parts = k.split('.');
                        const overlay = parts[parts.length-1];
                        return props?.sideViews?.[overlay]??d
                    }
                    catch { return d}
                }),
                
                set: props?.setFn??jest.fn()
            })

            Inject('RouteList', {
                getStartSettings: jest.fn().mockReturnValue(props?.startSettings??{}),
                unselect: jest.fn(),
                getSelected: jest.fn().mockReturnValue(props?.route)
            })

            s.observer = new Observer()
            s.observer.emit = emit

            if (props?.rideType)
                s.getRideType = jest.fn().mockReturnValue(props?.rideType)

            s.hideAll = props?.hidden??false
            s.isVirtualShiftingEnabled = jest.fn().mockReturnValue(false)

        }

        const cleanupMocks = (s) => {
            jest.resetAllMocks()
            Inject('UserSettings', null)
            Inject('RouteList',null)
        }

        beforeEach(() => {
            service = new RideDisplayService()
        })

        afterEach(() => {
            service.reset()
            cleanupMocks(service)
            jest.resetAllMocks()
        })

        describe('GPX Route', () => {
            test('all overlays shown', async () => {
                const sideViews = {
                    map: true,
                    'sv-left': true,
                    'sv-right': true,
                    'slope': true,
                    'elevation': true,
                }
                const route = createFromJson( sydney as unknown as RouteApiDetail)
                const setFn = jest.fn()
                setupMocks(service, { hidden: false, sideViews, rideType:'GPX',route,setFn })

                service.toggleAllOverlays()
                await waitNextTick()


                expect(emit).toHaveBeenCalledWith('overlay-update', OC( {
                    hideAll: true,
                    map:OC({show: false}),
                    sideViews: OC({enabled:false, hide:true, left:false, right:false}),
                    upcomingElevation: OC({show:false}),
                    totalElevation: OC({show:false}),
                }))
                expect(setFn).not.toHaveBeenCalled()
                jest.clearAllMocks()

                service.toggleAllOverlays()
                await waitNextTick()

                expect(emit).toHaveBeenCalledWith('overlay-update', OC( {
                    hideAll: false,
                    map: {show:true, minimized:false},
                    sideViews: OC({enabled:false, hide:false, left:false, right:false}),
                    upcomingElevation: {show:true, minimized:false},
                    totalElevation: {show:true, minimized:false},
                }))
                expect(setFn).not.toHaveBeenCalled()


            })
            test('', () => { })
            test('', () => { })
            test('', () => { })

        })

    })

    describe('overlay pin state', () => {

        let service: RideDisplayService

        const setupMocks = (getFn?, setFn?) => {
            Inject('UserSettings', {
                get: getFn ?? jest.fn().mockReturnValue(false),
                getValue: getFn ?? jest.fn().mockReturnValue(false),
                set: setFn ?? jest.fn()
            })
        }

        beforeEach(() => {
            service = new RideDisplayService()
        })

        afterEach(() => {
            Inject('UserSettings', null)
            jest.resetAllMocks()
        })

        test('isOverlayPinned reads the overlay-specific settings key, defaulting to false', () => {
            const getFn = jest.fn().mockReturnValue(true)
            setupMocks(getFn)

            const result = service.isOverlayPinned('shifting')

            expect(getFn).toHaveBeenCalledWith('preferences.rideOverlays.shifting.pinned', false)
            expect(result).toBe(true)
        })

        test('isOverlayPinned returns false and logs when settings access throws', () => {
            const getFn = jest.fn().mockImplementation(() => { throw new Error('boom') })
            setupMocks(getFn)

            expect(service.isOverlayPinned('shifting')).toBe(false)
        })

        test('setOverlayPinned writes the overlay-specific settings key', () => {
            const setFn = jest.fn()
            setupMocks(undefined, setFn)

            service.setOverlayPinned('workout-control', true)

            expect(setFn).toHaveBeenCalledWith('preferences.rideOverlays.workout-control.pinned', true)
        })

        test('setOverlayPinned does not throw when settings access throws', () => {
            const setFn = jest.fn().mockImplementation(() => { throw new Error('boom') })
            setupMocks(undefined, setFn)

            expect(() => service.setOverlayPinned('workout-control', false)).not.toThrow()
        })

        test('setOverlayPinned emits overlay-update with the refreshed display properties, so pinning components react without local state', () => {
            const getFn = jest.fn().mockReturnValue(true)
            setupMocks(getFn)
            const emit = jest.fn()
            const s = service as any
            s.observer = new Observer()
            s.observer.emit = emit

            service.setOverlayPinned('shifting', true)

            expect(emit).toHaveBeenCalledWith('overlay-update', expect.objectContaining({ shiftingPinned: true }))
        })

    })

    describe('createActivity — previous-rides refresh wiring', () => {
        let service: RideDisplayService

        afterEach(() => {
            Inject('ActivityRide', null)
        })

        test('re-emits on the service\'s own observer on every ActivityRideService "prevRides" tick', () => {
            const activityObserver = new Observer()
            Inject('ActivityRide', {
                init: jest.fn().mockReturnValue(activityObserver),
            })

            service = new RideDisplayService()
            ;(service as any).observer = new Observer()
            const emit = jest.spyOn((service as any).observer, 'emit')

            ;(service as any).createActivity()
            activityObserver.emit('prevRides', [{ title: 'someone' }])

            expect(emit).toHaveBeenCalledWith('prev-rides-update')
        })

        test('does not fire before the first tick', () => {
            const activityObserver = new Observer()
            Inject('ActivityRide', {
                init: jest.fn().mockReturnValue(activityObserver),
            })

            service = new RideDisplayService()
            ;(service as any).observer = new Observer()
            const emit = jest.spyOn((service as any).observer, 'emit')

            ;(service as any).createActivity()

            expect(emit).not.toHaveBeenCalledWith('prev-rides-update')
        })

        test('re-fires on every tick, not just the first (drives the mobile view\'s live row refresh)', () => {
            const activityObserver = new Observer()
            Inject('ActivityRide', {
                init: jest.fn().mockReturnValue(activityObserver),
            })

            service = new RideDisplayService()
            ;(service as any).observer = new Observer()
            const emit = jest.spyOn((service as any).observer, 'emit')

            ;(service as any).createActivity()
            activityObserver.emit('prevRides', [{ title: 'a' }])
            activityObserver.emit('prevRides', [{ title: 'b' }])
            activityObserver.emit('prevRides', [{ title: 'c' }])

            expect(emit.mock.calls.filter(([event]) => event === 'prev-rides-update')).toHaveLength(3)
        })
    })

    describe('createActivity — storage full', () => {
        let service: RideDisplayService
        let activityObserver: Observer

        beforeEach(() => {
            activityObserver = new Observer()
            Inject('ActivityRide', {
                init: jest.fn().mockReturnValue(activityObserver),
                getActivity: jest.fn(),
            })
            service = new RideDisplayService()
            ;(service as any).observer = new Observer()
            ;(service as any).createActivity()
            ;(service as any).getPrevRidesProps = jest.fn()
            ;(service as any).isVirtualShiftingEnabled = jest.fn().mockReturnValue(false)
            ;(service as any).isOverlayPinned = jest.fn().mockReturnValue(false)
            ;(service as any).getRideModeService = jest.fn()
        })

        afterEach(() => {
            Inject('ActivityRide', null)
        })

        test('asks the UI to refresh, and the notice is part of the display properties exactly once', () => {
            const emit = jest.spyOn((service as any).observer, 'emit')

            activityObserver.emit('storage-full')

            expect(emit).toHaveBeenCalledWith('state-update', expect.anything())
            expect(service.getDisplayProperties().autosaveNotice).toEqual({ ts: expect.any(Number) })
            expect(service.getDisplayProperties().autosaveNotice).toBeUndefined()
        })

        test('there is no notice as long as nothing was reported', () => {
            expect(service.getDisplayProperties().autosaveNotice).toBeUndefined()
        })
    })

    describe('stopRide', () => {
        let service: any

        const setupMocks = (s, props?: { activity?: any }) => {
            Inject('ActivityRide', {
                getActivity: jest.fn().mockReturnValue(props?.activity),
                stop: jest.fn(),
                cleanup: jest.fn(),
            })
            Inject('WorkoutRide', {
                stop: jest.fn(),
                pause: jest.fn(),
                resume: jest.fn(),
                inUse: jest.fn().mockReturnValue(false),
            })
            Inject('RouteList', {
                getSelected: jest.fn().mockReturnValue(null),
                getStartSettings: jest.fn().mockReturnValue({}),
                unselect: jest.fn(),
            })
            Inject('DeviceRide', {
                pause: jest.fn(),
                stop: jest.fn(),
                off: jest.fn(),
                enforceSimulator: jest.fn(),
            })
            Inject('UIBinding', {
                enableScreensaver: jest.fn(),
                disableScreensaver: jest.fn(),
            })

            s.displayService = { stop: jest.fn() }
            s.observer = new Observer()
        }

        const cleanupMocks = () => {
            service?.reset()
            Inject('ActivityRide', null)
            Inject('WorkoutRide', null)
            Inject('RouteList', null)
            Inject('DeviceRide', null)
            Inject('UIBinding', null)
        }

        afterEach(() => {
            cleanupMocks()
        })

        // Regression: the "activity stopped" log used the *current* state (checked before
        // prevState was captured) as its guard, while the redundancy short-circuit a few
        // lines later used prevState - two different checks over almost the same thing. A
        // ride aborted while still 'Starting' (e.g. cancelStart() mid-pairing) fell through
        // the old guard entirely and was never logged.
        test('logs "activity stopped" when a ride is aborted while still in Starting state', async () => {
            service = new RideDisplayService()
            setupMocks(service, { activity: { id: 'a1' } })
            service.state = 'Starting'

            const logEvent = jest.spyOn(service, 'logEvent')

            await service.stopRide({ noStateUpdates: true })

            expect(logEvent).toHaveBeenCalledWith(OC({ message: 'activity stopped', lastState: 'Starting' }))
        })

        test('does not log when cancelling before any activity was ever created', async () => {
            service = new RideDisplayService()
            setupMocks(service, { activity: undefined })
            service.state = 'Starting'

            const logEvent = jest.spyOn(service, 'logEvent')

            await service.stopRide({ noStateUpdates: true })

            expect(logEvent).not.toHaveBeenCalledWith(OC({ message: 'activity stopped' }))
        })

        test('logs once from Active state, and a redundant follow-up call does not log again', async () => {
            service = new RideDisplayService()
            setupMocks(service, { activity: { id: 'a1' } })
            service.state = 'Active'

            const logEvent = jest.spyOn(service, 'logEvent')

            await service.stopRide({ noStateUpdates: true })
            expect(logEvent).toHaveBeenCalledWith(OC({ message: 'activity stopped', lastState: 'Active' }))

            logEvent.mockClear()
            await service.stopRide({ noStateUpdates: true }) // redundant - state is now 'Finished'
            expect(logEvent).not.toHaveBeenCalledWith(OC({ message: 'activity stopped' }))
        })

        // Regression: previously, a stopRide() call made while state was still the internal
        // 'Closing' tick (left behind by an in-flight first call) passed the old log guard
        // (state!=='Starting' && state!=='Idle') and logged a fake "activity stopped
        // (Closing)" right before the redundancy guard returned without doing anything.
        // 'Closing' is never a real user-facing state - it must never be logged as a stop.
        test('does not log a fake stop for a call made while state is the internal "Closing" tick', async () => {
            service = new RideDisplayService()
            setupMocks(service, { activity: { id: 'a1' } })
            service.state = 'Closing'

            const logEvent = jest.spyOn(service, 'logEvent')

            await service.stopRide({ noStateUpdates: true })

            expect(logEvent).not.toHaveBeenCalledWith(OC({ message: 'activity stopped' }))
        })
    })

    describe('run in background', () => {
        let service: any
        let setRunInBackground: jest.Mock
        let canContinue: jest.Mock

        beforeEach(() => {
            setRunInBackground = jest.fn()
            Inject('UIBinding', { enableScreensaver: jest.fn(), disableScreensaver: jest.fn(), setRunInBackground })
            canContinue = jest.fn().mockReturnValue(true)
            Inject('ActivityRide', { getActivity: jest.fn().mockReturnValue({ id: 'a1' }), canContinue, pause: jest.fn(), resume: jest.fn(), stop: jest.fn().mockResolvedValue(undefined), cleanup: jest.fn() })
            Inject('WorkoutRide', { start: jest.fn(), pause: jest.fn(), resume: jest.fn(), stop: jest.fn() })
            Inject('DeviceRide', { pause: jest.fn(), stop: jest.fn(), off: jest.fn(), pauseLogging: jest.fn(), resumeLogging: jest.fn(), enforceSimulator: jest.fn() })
            Inject('RouteList', { getSelected: jest.fn().mockReturnValue(null), getStartSettings: jest.fn().mockReturnValue({}), unselect: jest.fn() })

            service = new RideDisplayService()
            service.displayService = { pause: jest.fn(), resume: jest.fn(), stop: jest.fn().mockResolvedValue(undefined) }
            service.getCoaches = jest.fn().mockReturnValue({ pauseRide: jest.fn(), resumeRide: jest.fn() })
            service.getBikeInterface = jest.fn()
            service.observer = new Observer()
        })

        afterEach(() => {
            service.reset()
            for (const name of ['UIBinding', 'ActivityRide', 'WorkoutRide', 'DeviceRide', 'RouteList'])
                Inject(name, null)
        })

        test('is enabled once the rider starts to ride', () => {
            service.state = 'Started'
            service.onActivityWentActive()
            expect(setRunInBackground.mock.calls).toEqual([[true]])
        })

        test.each(['user', 'device'])('is disabled during a pause by the %s, and enabled again afterwards', (requester) => {
            service.state = 'Active'
            service.pause(requester)
            expect(setRunInBackground.mock.calls).toEqual([[false]])

            service.resume(requester)
            expect(setRunInBackground.mock.calls).toEqual([[false], [true]])
        })

        test('a saved ride stays paused', () => {
            service.state = 'Active'
            service.pause()
            canContinue.mockReturnValue(false)

            service.resume()
            expect(service.state).toBe('Paused')
            expect(setRunInBackground.mock.calls).toEqual([[false]])
        })

        test('is disabled at the end of the ride', async () => {
            service.state = 'Active'
            await service.stopRide({ noStateUpdates: true })
            expect(setRunInBackground.mock.calls).toEqual([[false]])
        })

        test('an app without this function can ride, pause and resume', () => {
            Inject('UIBinding', { enableScreensaver: jest.fn(), disableScreensaver: jest.fn() })
            service.logError = jest.fn()
            service.state = 'Started'
            service.onActivityWentActive()
            service.pause()
            service.resume()
            expect(service.state).toBe('Active')
            expect(service.logError).not.toHaveBeenCalled()
        })
    })

    describe('cancelStart', () => {
        let service: any
        let stopRide: jest.SpyInstance
        let logEvent: jest.SpyInstance
        let logError: jest.SpyInstance
        let release: () => void
        let gate: Promise<void>

        const cancelEvents = () => logEvent.mock.calls.filter(([e]) => e?.message === 'start ride cancel')

        beforeEach(() => {
            service = new RideDisplayService()
            service.state = 'Starting'
            service.displayService = { stop: jest.fn() }

            jest.spyOn(service, 'getStartOverlayProps').mockReturnValue({})
            jest.spyOn(service, 'getRideModeService').mockReturnValue({ getLogProps: jest.fn().mockReturnValue({}) })
            gate = new Promise<void>(res => { release = res })
            jest.spyOn(service, 'cancelDeviceRetries').mockImplementation(() => gate)
            stopRide = jest.spyOn(service, 'stopRide').mockImplementation(async () => { service.state = 'Closing' })
            logEvent = jest.spyOn(service, 'logEvent')
            logError = jest.spyOn(service, 'logError')
        })

        afterEach(() => {
            jest.restoreAllMocks()
            service?.reset()
        })

        test('second call while the first is still running is a no-op', async () => {
            const first = service.cancelStart()
            const second = service.cancelStart()
            release()
            await Promise.all([first, second])

            expect(cancelEvents()).toHaveLength(1)
            expect(stopRide).toHaveBeenCalledTimes(1)
            expect(logError).not.toHaveBeenCalled()
        })

        test('second call after the first completed is a no-op', async () => {
            const first = service.cancelStart()
            release()
            await first

            await service.cancelStart()

            expect(cancelEvents()).toHaveLength(1)
            expect(stopRide).toHaveBeenCalledTimes(1)
            expect(logError).not.toHaveBeenCalled()
        })

        test('a new ride can be cancelled after a previous cancel completed', async () => {
            const first = service.cancelStart()
            release()
            await first

            service.state = 'Starting'
            const second = service.cancelStart()
            release()
            await second

            expect(cancelEvents()).toHaveLength(2)
            expect(stopRide).toHaveBeenCalledTimes(2)
        })
    })

    describe('onRideFailed', () => {
        let service: any
        let stopRide: jest.SpyInstance

        beforeEach(() => {
            service = new RideDisplayService()
            stopRide = jest.spyOn(service, 'stopRide').mockImplementation(async () => { service.state = 'Finished' })
            jest.spyOn(service, 'logEvent').mockImplementation(() => undefined)
        })
        afterEach(() => { jest.restoreAllMocks() })

        test('an active ride is stopped as usual and the reason is part of the finished state', () => {
            service.state = 'Active'
            service.onRideFailed('The 3D world cannot be loaded any further. Your ride so far has been saved.')
            expect(stopRide).toHaveBeenCalledTimes(1)
            expect(service.getDisplayProperties()).toEqual({ state: 'Finished', endReason: 'The 3D world cannot be loaded any further. Your ride so far has been saved.' })
        })

        test('a ride that is not running is left alone', () => {
            service.state = 'Starting'
            service.onRideFailed('x')
            expect(stopRide).not.toHaveBeenCalled()
        })
    })

    describe('discardSimulatedRide', () => {
        let service: any
        let calls: string[]
        let routeList: any
        let workoutList: any
        let activityRide: any

        const route = { id: 'r1' }
        const startSettings = { type: 'Route', startPos: 1500, realityFactor: 80 }
        const workout = { id: 'w1', type: 'workout' }

        beforeEach(() => {
            calls = []
            activityRide = { delete: jest.fn(async () => { calls.push('delete') }) }
            routeList = {
                getSelected: jest.fn().mockReturnValue(route),
                getStartSettings: jest.fn().mockReturnValue(startSettings),
                select: jest.fn(() => { calls.push('select route') }),
                setStartSettings: jest.fn(() => { calls.push('set start settings') }),
            }
            workoutList = {
                getSelected: jest.fn().mockReturnValue(workout),
                select: jest.fn(() => { calls.push('select workout') }),
            }
            Inject('ActivityRide', activityRide)
            Inject('RouteList', routeList)
            Inject('WorkoutList', workoutList)

            service = new RideDisplayService()
            service.simulated = true
            service.stop = jest.fn(async () => {
                calls.push('stop')
                // stopping a ride unselects route and workout
                routeList.getSelected.mockReturnValue(null)
                routeList.getStartSettings.mockReturnValue(null)
                workoutList.getSelected.mockReturnValue(null)
            })
        })

        afterEach(() => {
            service?.reset()
            Inject('ActivityRide', null)
            Inject('RouteList', null)
            Inject('WorkoutList', null)
        })

        test('refuses to touch a ride on a real device', async () => {
            service.simulated = false

            const res = await service.discardSimulatedRide()

            expect(res).toBe(false)
            expect(activityRide.delete).not.toHaveBeenCalled()
            expect(service.stop).not.toHaveBeenCalled()
        })

        test('deletes the activity before stopping, then restores the selection', async () => {
            const res = await service.discardSimulatedRide()

            expect(res).toBe(true)
            expect(calls).toEqual(['delete', 'stop', 'select route', 'set start settings', 'select workout'])
            expect(routeList.select).toHaveBeenCalledWith(route)
            expect(routeList.setStartSettings).toHaveBeenCalledWith(startSettings)
            expect(workoutList.select).toHaveBeenCalledWith(workout)
        })

        test('free ride: has no selected route, only the start settings are restored', async () => {
            const freeRideSettings = { type: 'Free-Ride', position: { lat: 1, lng: 2 }, option: { id: 'o1' } }
            routeList.getSelected.mockReturnValue(null)
            routeList.getStartSettings.mockReturnValue(freeRideSettings)
            workoutList.getSelected.mockReturnValue(undefined)

            const res = await service.discardSimulatedRide()

            expect(res).toBe(true)
            expect(routeList.select).not.toHaveBeenCalled()
            expect(routeList.setStartSettings).toHaveBeenCalledWith(freeRideSettings)
            expect(workoutList.select).not.toHaveBeenCalled()
        })

        test('workout without a route: only the workout is restored', async () => {
            routeList.getSelected.mockReturnValue(null)
            routeList.getStartSettings.mockReturnValue(null)

            await service.discardSimulatedRide()

            expect(routeList.select).not.toHaveBeenCalled()
            expect(routeList.setStartSettings).not.toHaveBeenCalled()
            expect(workoutList.select).toHaveBeenCalledWith(workout)
        })

        test('still stops and restores if the activity could not be deleted', async () => {
            activityRide.delete.mockRejectedValue(new Error('disk error'))

            const res = await service.discardSimulatedRide()

            expect(res).toBe(true)
            expect(service.stop).toHaveBeenCalled()
            expect(routeList.select).toHaveBeenCalledWith(route)
        })

        test('returns false if the selection could not be restored', async () => {
            routeList.select.mockImplementation(() => { throw new Error('boom') })

            const res = await service.discardSimulatedRide()

            expect(res).toBe(false)
            expect(service.stop).toHaveBeenCalled()
        })

        test('logs the discard', async () => {
            const logEvent = jest.spyOn(service, 'logEvent')

            await service.discardSimulatedRide()

            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'simulated ride discarded', restored: true }))
        })

        test('a second request while one is running is ignored (double click)', async () => {
            const [first, second] = await Promise.all([service.discardSimulatedRide(), service.discardSimulatedRide()])

            expect(first).toBe(true)
            expect(second).toBe(false)
            expect(activityRide.delete).toHaveBeenCalledTimes(1)
            expect(service.stop).toHaveBeenCalledTimes(1)
        })

        test('can be used again once finished', async () => {
            await service.discardSimulatedRide()
            service.simulated = true

            expect(await service.discardSimulatedRide()).toBe(true)
        })

        test('returns false if stopping fails', async () => {
            service.stop.mockRejectedValue(new Error('boom'))

            expect(await service.discardSimulatedRide()).toBe(false)
        })
    })

    describe('ride view restriction delegates', () => {
        let service: any
        let restriction: any

        beforeEach(() => {
            restriction = {
                onNoticeAction: jest.fn(),
                onNoticeClosed: jest.fn(),
                setReminderEnabled: jest.fn(),
                getDialogProps: jest.fn().mockReturnValue({ title: 'dialog' }),
            }
            Inject('RideViewRestriction', restriction)
            service = new RideDisplayService()
        })

        afterEach(() => {
            service?.reset()
            Inject('RideViewRestriction', null)
        })

        test('forwards notice actions and close', () => {
            service.onRideViewNoticeAction('how-to')
            service.onRideViewNoticeClosed()

            expect(restriction.onNoticeAction).toHaveBeenCalledWith('how-to')
            expect(restriction.onNoticeClosed).toHaveBeenCalled()
        })

        test('pushes the new display properties to the UI after a notice action or close', () => {
            const emit = jest.fn()
            service.observer = { emit }
            service.getDisplayProperties = jest.fn().mockReturnValue({ rideViewRestrictionNotice: undefined })

            service.onRideViewNoticeAction('dont-show-again')
            service.onRideViewNoticeClosed()

            expect(emit).toHaveBeenCalledTimes(2)
            expect(emit).toHaveBeenCalledWith('overlay-update', { rideViewRestrictionNotice: undefined })
        })

        test('forwards the reminder setting', () => {
            service.setRideViewReminder(false)

            expect(restriction.setReminderEnabled).toHaveBeenCalledWith(false)
        })

        test.each([
            ['Active', true, true],
            ['Paused', true, true],
            ['Started', true, true],
            ['Active', false, false],
            ['Finished', true, false],
        ])('dialog props in state %s (simulated=%s) -> inRide=%s', (state, simulated, inRide) => {
            service.state = state
            service.simulated = simulated

            const props = service.getRideViewRestrictionDialogProps()

            expect(props).toEqual({ title: 'dialog' })
            expect(restriction.getDialogProps).toHaveBeenCalledWith({ inRide })
        })

        test('does not throw if the restriction service fails', () => {
            restriction.onNoticeAction.mockImplementation(() => { throw new Error('boom') })

            expect(() => service.onRideViewNoticeAction('how-to')).not.toThrow()
        })
    })

    describe('start - pairing visit', () => {
        let service
        const tracker = { onRideStarted: jest.fn() }

        beforeEach(() => {
            Inject('PairingVisitTracker', tracker)
            service = new RideDisplayService()
            service.enforceSimulator = jest.fn()
            service.getRideModeService = jest.fn().mockReturnValue({ getLogProps: jest.fn().mockReturnValue({}) })
            service.getBike = jest.fn()
            service.getBikeInterface = jest.fn()
            service.getRideType = jest.fn().mockReturnValue('Free-Ride')
            service.startDevices = jest.fn()
            service.startRide = jest.fn()
            service.getCoaches = jest.fn().mockReturnValue({ startRide: jest.fn() })
            service.setState = jest.fn()
            service.logEvent = jest.fn()
        })

        afterEach(() => {
            Inject('PairingVisitTracker', null)
            jest.clearAllMocks()
        })

        test.each([
            [true, true],
            [false, false],
            [undefined, false],
        ])('start(%s) reports a ride with simulate:%s', (simulate, expected) => {
            service.start(simulate)
            expect(tracker.onRideStarted).toHaveBeenCalledWith({ simulate: expected })
        })

        test('a tracker failure does not stop the ride from starting', () => {
            tracker.onRideStarted.mockImplementationOnce(() => { throw new Error('X') })
            service.start(false)
            expect(service.startRide).toHaveBeenCalled()
        })
    })

    describe('device handler lifecycle across rides', () => {
        let service: any
        let devices: EventEmitter

        beforeEach(() => {
            devices = new EventEmitter()
            service = new RideDisplayService()
            service.getDeviceRide = jest.fn().mockReturnValue(devices)
        })

        const startAndStopRide = () => {
            service.initDeviceHandlers()
            service.resetDeviceHandlers()
        }

        test('a ride leaves no listeners on the device service after it was stopped', () => {
            startAndStopRide()

            for (const event of devices.eventNames())
                expect({ event, count: devices.listenerCount(event) }).toEqual({ event, count: 0 })
        })

        test('a controller key press is handled once, no matter how many rides were started before', () => {
            service.onDeviceKeyPressed = jest.fn()

            startAndStopRide()
            startAndStopRide()
            service.initDeviceHandlers()

            devices.emit('key-pressed', { key: 'ShiftUp' }, 'udid')

            expect(service.onDeviceKeyPressed).toHaveBeenCalledTimes(1)
        })
    })

    describe('detectRideType', () => {
        const detect = (route: unknown, toggle: boolean) => {
            const service = new RideDisplayService()
            Inject('RouteList', { getSelected: jest.fn().mockReturnValue(route), getStartSettings: jest.fn().mockReturnValue({}) })
            Inject('WorkoutList', { getSelected: jest.fn().mockReturnValue(undefined) })
            Inject('AppState', { hasFeature: jest.fn().mockReturnValue(toggle) })
            return (service as unknown as { detectRideType: () => RideType }).detectRideType()
        }
        const worldRoute = { description: { hasWorld: true }, details: { world: {}, points: [] } }

        afterEach(() => {
            Inject('RouteList', null)
            Inject('WorkoutList', null)
            Inject('AppState', null)
        })

        test('world route with feature on', () => {
            expect(detect(worldRoute, true)).toBe('World')
        })
        test('world route with feature off is not a world ride', () => {
            expect(detect(worldRoute, false)).not.toBe('World')
        })
    })

})
