import { ActivityDetails, ActivityUser } from "../../activities/base/model";
import { useActivityRide } from "../../activities/ride/service";
import { Observer, Singleton } from "../../base/types";
import { Injectable } from "../../base/decorators";
import { TimeAwareService } from "../../clock";
import { Segment, Step, useWorkoutList, useWorkoutRide, Workout } from "../../workouts";
import { useRouteList } from "../../routes";
import { Route } from "../../routes/base/model/route";
import { CurrentRideDeviceInfo, CurrentRideState, IRideModeService, RideType, StartContentInfo, StartDeviceState, StartPhase, StartReadyInfo } from "../base";
import { AdapterStateInfo, isVirtualShiftingEnabled as checkVirtualShiftingEnabled, useDeviceRide } from "../../devices/ride";
import { useDeviceConfiguration } from "../../devices/configuration";
import { usePairingVisitTracker } from "../../devices/page/base/visit-log-factory";
import { useDevicePairing } from "../../devices/pairing";
import { useUserSettings } from "../../settings";
import { CyclingMode, DeviceData, IncyclistCapability, UpdateRequest } from "incyclist-devices";
import { formatDateTime, getLegacyInterface, waitNextTick } from "../../utils";
import { RideModeService } from "../base/base";
import { FreeRideDisplayService } from "../route/FreeRideDisplayService";
import { FollowRouteDisplayService } from "../route/FollowRouteDisplayService";
import { WorldDisplayService } from "../route/WorldDisplayService";
import { useAppState } from "../../appstate";
import { WorkoutDisplayService } from "../workout/WorkoutDisplayService";
import { INativeUI } from "../../api/ui";
import { getBindings } from "../../api";
import { CurrentRideDisplayProps, ICurrentRideService, PrevRidesDisplayProps, StartOverlayProps } from "../base/types";
import { PowerAdjustmentResult, WorkoutPositionSnapshot } from "../../workouts/ride/types";
import { RouteSettings } from "../../routes/list/cards/types";
import { FreeRideOption } from "../../routes/list/types";
import { RLVDisplayService } from "../route/RLVDisplayService";
import { ActivityUpdate } from "../../activities/ride/types";
import { getCoachesService } from "../../coaches";
import { useRideViewRestriction } from "../view-restriction/service";
import { RideViewNoticeActionId, RideViewRestrictionDialogProps } from "../view-restriction/types";

/** a phase change of the start overlay is only reported after it has been stable for this long (ms) */
const MAX_SKIP_HISTORY = 50
const START_PHASE_DELAY = 400
/** the power based cycling modes of incyclist-devices ignore a change that would set less than this (W) */
const MIN_TARGET_POWER = 10

/** time (ms) after which a device, or the content, is reported as "taking longer than usual". Overridable via the `START_SLOW_THRESHOLD` user setting */
const START_SLOW_THRESHOLD = 10000

/** time (ms) the devices are given to stop when the rider cancels while a device is being retried */
const CANCEL_DEVICE_STOP_TIMEOUT = 5000

type StartSlowCause = 'devices' | 'content' | 'convert-stall' | 'streetview'

@Singleton
export class RideDisplayService extends TimeAwareService implements ICurrentRideService {

    protected observer: Observer
    protected type: RideType
    protected pauseReason: 'user' | 'device'
    protected state: CurrentRideState = 'Idle'
    protected prevRequestTS: number
    protected deviceInfo:CurrentRideDeviceInfo [] 
    protected displayService: IRideModeService
    protected deviceData: DeviceData
    protected actualWorkout: Workout
    /** the record of the ride (actualWorkout) as it was before each step skip, so that skips can be undone */
    protected actualWorkoutHistory: Array<{steps:Step[], duration:number}> = []
    protected hideAll: boolean = false
    /** one-shot: set when the activity could not be stored, cleared after being read by getDisplayProperties() */
    protected autosaveNotice: {ts:number}|undefined
    protected simulated: boolean = false
    /** the ride was resumed by the rider (Continue), not by pedalling: the ride mode is told when the ride is moving again */
    protected resumedByUser = false
    /** set when the app ended the ride (e.g. the 3D world cannot be shown any more) */
    protected endReason: string|undefined

    protected readonly onChangeState = this.setState.bind(this)
    protected startDeviceHandlers
    protected isResuming: boolean
    //protected prevRides: PrevRidesListDisplayProps
    protected stateUpdateHandler = this.onStateUpdate.bind(this)
    /** a discard is running: a second request (e.g. a double click) must not run it again */
    protected discarding = false
    /** guards the one-time RideModeService.onStartDevicesReady() call */
    protected controlDevicesReadyNotified: boolean = false

    // for the start overlay devices snapshot
    protected cntRidesStarted = 0
    protected tsLastRideStart: number|undefined
    protected tsLastRideStop: number|undefined

    // --- start overlay v2 ---

    protected tsStart: number
    /** the phase that is shown, and the phase that is waiting to be shown (see START_PHASE_DELAY) */
    protected reportedPhase: StartPhase
    protected pendingPhase: StartPhase
    protected startTimers = new Map<string,NodeJS.Timeout>()
    protected slowFlags = { devices:false, content:false, stall:false }
    protected slowLoggedPhases = new Set<StartPhase>()
    protected slowShown = false
    protected isCancellingStart = false
    protected convertProgressKey: string
    protected deviceAttempts = new Map<string,{slow:boolean}>()
    /** sensors that the rider stopped waiting for (udid -> time), valid for the current ride only */
    protected ignoredDevices = new Map<string,number>()
    protected deviceRetries = 0
    /** control devices that were restarted automatically after a failed start (once per ride start) */
    protected autoRetried = new Set<string>()
    /** control devices that are being restarted automatically right now */
    protected reconnecting = new Set<string>()
    protected startTrigger: 'auto' | 'start-button' = 'auto'
    /** the next start-request is the result of retryStart(): devices that are already started must be kept */
    protected fullRetryPending = false


    constructor() {
        super('RideDisplay')
        this.debug = this.isDebug()
    }

    
    async init() :Promise<Observer>{

        await this.closePrevRide();
        this.simulated = false            
        this.endReason = undefined
        this.observer = new Observer()
        this.controlDevicesReadyNotified = false

        try {
            this.displayService = this.getRideModeService(true)
               
            this.displayService.init(this)

            this.displayService.on('lap-completed',this.onLapCompleted.bind(this))
            this.displayService.on('route-completed',this.onRouteCompleted.bind(this))
            this.displayService.on('ride-failed',this.onRideFailed.bind(this))
            this.hideAll = false
            

        }
        catch(err) {
            this.logError(err,'init')    
            delete this.observer
        }
        return this.observer 
    }

    start(simulate?:boolean):void { 
        try {

            if(simulate) {
                this.enforceSimulator()
            }
            this.notifyPairingVisitRideStarted(simulate)
            this.resetStartTracking()
            this.logDevicesSnapshot(simulate)

            const rideProps =  this.getRideModeService().getLogProps()
            this.logEvent({ message: 'Start ride', ...rideProps,
                bike: this.getBike(),
                interface: this.getBikeInterface()            
            });

            if (!this.getRideType()) {
                this.observer?.emit('start-error',new Error('No active ride'))
                this.setState('Error')
            }


            // start devices and prepare ride ( load video/map/....)
            this.startDevices()
            this.startRide()
            this.getCoaches().startRide(this.route).catch( err=>{ this.logError(err,'start') })
            

            this.setState('Starting')
            this.logEvent({message:'overlay shown',overlay:'start overlay' })
            this.updateStartTracking()

        }
        catch(err) {
            this.logError(err,'start')
        }

    }

    isSimulated(): boolean {
        return this.simulated
    }

    // The state of the devices when the start overlay opens, before the ride start touches them. Adapter level
    // only: it shows what the Pairing page left behind.
    protected logDevicesSnapshot(simulate?:boolean) {
        try {
            const pairing = this.getDevicePairing()
            const activity = pairing.getActivity()
            const readyToStart = pairing.isReadyToStart()
            const lastExit = this.getPairingVisitTracker().getLastExit()
            const now = Date.now()

            // a Pairing exit that came after the previous ride start belongs to this start
            const exitIsNew = lastExit!==undefined && (this.tsLastRideStart===undefined || now-lastExit.ageMs>this.tsLastRideStart)
            let startFlow = 'unknown'
            if (simulate)
                startFlow = 'pairing-simulate'
            else if (exitIsNew && lastExit.via==='ok')
                startFlow = 'pairing-ok'
            else if (readyToStart)
                startFlow = 'direct'

            this.logEvent({
                message:'start overlay devices snapshot',
                ...this.getDeviceRide().getDeviceSnapshot(),
                readyToStart,
                pairingAttemptActive: activity.pairing!==undefined,
                pairingScanActive: activity.scanning!==undefined,
                startFlow,
                lastPairingExit: lastExit?.via ?? 'none',
                msSincePairingExit: lastExit?.ageMs ?? -1,
                ridesStartedInSession: this.cntRidesStarted,
                msSinceLastRideStop: this.tsLastRideStop===undefined ? -1 : now-this.tsLastRideStop,
            })
        }
        catch(err) {
            this.logError(err,'logDevicesSnapshot')
        }
        this.cntRidesStarted++
        this.tsLastRideStart = Date.now()
    }

    protected notifyPairingVisitRideStarted(simulate?:boolean) {
        try {
            this.getPairingVisitTracker().onRideStarted({simulate:simulate===true})
        }
        catch(err) {
            this.logError(err,'notifyPairingVisitRideStarted')
        }
    }

    startWithMissingSensors() {
        try {
            const props = this.getStartOverlayProps()
            this.logEvent({message:'button clicked',overlay:'start overlay',button:'Ignore',state:props,eventSource:'user', })
            this.logEvent({message:'overlay closed',overlay:'start overlay' })
            this.startTrigger = 'start-button'
            this.onStartCompleted()
        }
        catch(err) {
            this.logError(err,'startWithMissingSensors')
        }
    }

    /**
     * Lets the rider skip a slow/failing Street View start and ride on the Map instead
     * (the rider pressing "Start with Map"). Unlike an automatic fallback, this is not
     * held for `SV_FALLBACK_HOLD` and doesn't raise the in-ride notice - the rider chose it.
     */
    startWithMapFallback() {
        try {
            const props = this.getStartOverlayProps()
            const rideProps =  this.getRideModeService().getLogProps()
            this.logEvent({message:'start ride maps fallback',...rideProps, state:props})
            this.getRideModeService()?.startWithMapFallback?.()
        }
        catch(err) {
            this.logError(err,'startWithMapFallback')
        }
    }

    retryStart() {
        try {
            const props = this.getStartOverlayProps()
            const rideProps =  this.getRideModeService().getLogProps()
            this.logger.logEvent({ message: 'Start ride retry', ...rideProps, state:props,
                bike: this.getBike(),
                interface: this.getBikeInterface()            
            });

            this.restartDeviceTracking()

            // start devices and prepare ride ( load video/map/....)
            this.startDevices(true)
            this.startRide(true)
        }
        catch(err) {
            this.logError(err,'retryStart')
        }
    }

    /**
     * Restarts a single device while the ride is still starting. All other devices and the
     * content of the ride are left alone. A sensor that was ignored is waited for again.
     *
     * @param udid the unique device id of the device
     */
    retryStartDevice(udid:string):void {
        try {
            const device = this.getStartingDevice(udid)
            if (!device || device.status==='Started')
                return

            this.logDeviceButton('Retry device', device)

            this.ignoredDevices.delete(udid)
            this.reconnecting.delete(udid)
            this.deviceRetries++
            device.status = 'Starting'
            delete device.stateText
            this.beginDeviceAttempt(udid)
            this.checkStartStatus()

            this.getDeviceRide().retryStartDevice(udid, this.getDeviceStartProps())
                .catch( err=>{ this.logError(err,'retryStartDevice') })
        }
        catch(err) {
            this.logError(err,'retryStartDevice')
        }
    }

    /**
     * Stops waiting for a sensor, for this ride only. The sensor is not stopped: if it connects
     * later, its data is used. If the sensor was the last thing the start was waiting for, the
     * start overlay closes.
     *
     * @param udid the unique device id of the sensor
     */
    ignoreStartDevice(udid:string):void {
        try {
            const device = this.getStartingDevice(udid)
            if (!device || device.isControl || device.status==='Started')
                return

            this.logDeviceButton('Ignore device', device)

            this.ignoredDevices.set(udid, this.now())
            this.clearStartTimer(this.getDeviceTimerKey(udid))
            this.deviceAttempts.delete(udid)
            this.checkStartStatus()
        }
        catch(err) {
            this.logError(err,'ignoreStartDevice')
        }
    }

    async cancelStart() {
        // a double click on "Cancel" must not run the cancel (and stop the ride) twice
        if (this.isCancellingStart || this.state==='Closing' || this.state==='Finished')
            return

        this.isCancellingStart = true
        try {
            const props = this.getStartOverlayProps()
            const rideProps =  this.getRideModeService().getLogProps()
            this.logEvent({message:'start ride cancel',reason: 'user cancel',...rideProps, state:props,
                startPhase: props.startPhase ?? this.derivePhase(),
                startElapsedMs: this.getStartElapsed(),
                slowShown: this.slowShown,
                deviceRetries: this.deviceRetries,
                deviceAutoRetries: this.autoRetried.size,
                controlStartState: this.getControlStartState()
            })
            await this.cancelDeviceRetries()
            await this.stopRide({noStateUpdates:true})

        }
        catch(err) {
            this.logError(err,'cancelStart')
        }
        finally {
            this.isCancellingStart = false
        }
    }

    pause(requester: 'user' | 'device'='user') {
        try {
            if (this.state!=='Active')
                return

            this.logEvent({ message: "pause activity request",activity: this.activity?.id, userRequested: requester === 'user'});

            this.state = 'Paused'
            this.setRunInBackground(false)
            this.getCoaches().pauseRide()
            if (requester==='user') {
                this.getActivityRide().pause(false)
                this.getDeviceRide().pauseLogging()
            }
            this.getWorkoutRide().pause()   
            this.displayService.pause()  

            this.observer?.emit('state-update',this.state, {pauseReason:requester})
            this.pauseReason = requester
        }
        catch(err) {
            this.logError(err,'pause')
        }
    }

    resume(requester: 'user' | 'device'='user') {
        try {
            if (this.state!=='Paused' || !this.getActivityRide().canContinue())
                return

            this.logEvent({ message: "continue activity request",activity: this.activity?.id,userRequested: requester === 'user'});

            this.isResuming = true
            this.resumedByUser = requester==='user'
            this.state = 'Active'
            this.setRunInBackground(true)
            this.getCoaches().resumeRide()
            
            if (requester==='user') {
                this.getActivityRide().resume('user')
                // This will cause that Activity is still in paused state (autoResume)
                // but display service is already on active state ( i.e. will close pause dialog)
                this.getDeviceRide().resumeLogging()
            }
            

            this.getWorkoutRide().resume()
            this.pauseReason = 'device'                
            this.observer?.emit('state-update',this.state)        
        }
        catch(err) {
            this.logError(err,'resume')
        }
    }

    backward() {
        try {
            if (this.getWorkoutRide().inUse()) { 
                this.getWorkoutRide()?.backward()
            }
        }
        catch(err) {
            this.logError(err,'forward')
        }
    }

    forward() {
        try {
            if (this.getWorkoutRide().inUse()) { 
                this.getWorkoutRide()?.forward()
            }
        }
        catch(err) {
            this.logError(err,'backward')
        }

    }

    /**
     * Captures the current workout position (undo of `forward()`/`backward()`)
     *
     * @returns the snapshot, or _undefined_ if no workout is in use
     */
    getWorkoutPosition():WorkoutPositionSnapshot|undefined {
        try {
            if (!this.getWorkoutRide().inUse())
                return undefined
            return this.getWorkoutRide().getPositionSnapshot()
        }
        catch(err) {
            this.logError(err,'getWorkoutPosition')
        }
    }

    /**
     * Moves the workout back to a position captured with `getWorkoutPosition()`
     *
     * @returns true if the position was restored
     */
    restoreWorkoutPosition(snapshot:WorkoutPositionSnapshot):boolean {
        try {
            if (!this.getWorkoutRide().inUse())
                return false
            return this.getWorkoutRide().restorePosition(snapshot)
        }
        catch(err) {
            this.logError(err,'restoreWorkoutPosition')
            return false
        }
    }

    /**
     * Tells if the current workout step is the last one (skipping forward would end the workout)
     */
    isLastWorkoutStep():boolean {
        try {
            return this.getWorkoutRide().isLastStep()
        }
        catch(err) {
            this.logError(err,'isLastWorkoutStep')
            return false
        }
    }

    async stop(exit:boolean = false) {

        this.getDeviceRide().enforceSimulator(false)
        this.getDeviceRide().pause()
        
        try {
            this.getRideModeService()?.onStopped()
        }
        catch(err) {
            this.logError(err,'stop')
        }

        await this.stopRide({exit,noStateUpdates:true})
        this.getActivityRide().cleanup().catch( err=>{ this.logError(err,'stop') })
        this.getCoaches().stopRide().catch( err=>{ this.logError(err,'stop') })

    }

    /**
     * Throws a simulated ride away: the activity is deleted (no summary, nothing was uploaded),
     * the ride is stopped and the route/start settings/workout of the ride are selected again, so
     * that the rider can continue with the Pairing screen for the same ride.
     *
     * Never touches a ride on a real device.
     *
     * @returns true if the ride was discarded and its selection restored. If false, the caller
     * should navigate to the page the ride was started from instead of Pairing.
     */
    async discardSimulatedRide(): Promise<boolean> {
        if (this.discarding)
            return false

        try {
            if (!this.isSimulated()) {
                this.logError(new Error('not a simulated ride'),'discardSimulatedRide')
                return false
            }
            this.discarding = true

            const selection = this.getRideSelection()

            // the activity has to be deleted first: stopping the ride would unselect route and
            // workout, and deleting a stopped ride is a no-op
            await this.deleteActivityOnDiscard()
            await this.stop()

            const restored = this.restoreRideSelection(selection)
            this.logEvent({ message: 'simulated ride discarded', restored })
            return restored
        }
        catch(err) {
            this.logError(err,'discardSimulatedRide')
            return false
        }
        finally {
            this.discarding = false
        }
    }

    /** The notice of a restricted ride was acted on */
    onRideViewNoticeAction(id:RideViewNoticeActionId):void {
        try {
            this.getRideViewRestriction().onNoticeAction(id)
            this.observer?.emit('overlay-update', this.getDisplayProperties())
        }
        catch(err) {
            this.logError(err,'onRideViewNoticeAction')
        }
    }

    /** The notice of a restricted ride was closed (✕ or timeout) */
    onRideViewNoticeClosed():void {
        try {
            this.getRideViewRestriction().onNoticeClosed()
            this.observer?.emit('overlay-update', this.getDisplayProperties())
        }
        catch(err) {
            this.logError(err,'onRideViewNoticeClosed')
        }
    }

    /** The rider asked not to see the credits of a 3D world at the start of a ride any more */
    hideWorldCredits():void {
        try {
            this.displayService?.hideWorldCredits?.()
        }
        catch(err) {
            this.logError(err,'hideWorldCredits')
        }
    }

    /** Switches the notice for restricted rides on or off */
    setRideViewReminder(enabled:boolean):void {
        try {
            this.getRideViewRestriction().setReminderEnabled(enabled)
        }
        catch(err) {
            this.logError(err,'setRideViewReminder')
        }
    }

    /** Content of the dialog that explains the restriction of the ride view */
    getRideViewRestrictionDialogProps():RideViewRestrictionDialogProps {
        const inRide = this.isSimulated() && (this.state==='Started' || this.state==='Active' || this.state==='Paused')
        return this.getRideViewRestriction().getDialogProps({inRide})
    }

    toggleCyclingMode() {
        try {
            if (!this.actualWorkout) {
                this.getWorkoutRide().toggleCyclingMode()
            }
            else {
                this.getDeviceRide().toggleCyclingMode().catch( err=>{ this.logError(err,'toggleCyclingMode') })

            }
        }
        catch(err) {
            this.logError(err,'toggleCyclingMode')
        }
    }

    async takeScreenshot() {
        try {

            const fileName = this.getScreenshotName()
        
            this.logEvent({ message: 'capture screen', fileName });   
            const fullPath = await this.getUIBinding().takeScreenshot({ fileName });
            const success = fullPath !== null && fullPath !== undefined;
            this.logEvent({ message: 'Screenshot done', result: { success, fileName: fullPath } });

            // add screenshot to activity
            this.addScreenshot(fullPath)
        }
        catch (err) {
            this.logError(err, 'takeScreenshot');
        }
    }

    toggleAllOverlays() {
        this.hideAll = !this.hideAll
        this.observer?.emit('overlay-update',this.getDisplayProperties())
                
    }

    toggleUpcomingElevation() {
        this.toggleOverlay('slope')
    }

    toggleTotalElevation() {
        this.toggleOverlay('elevation')
    }

    toggleMap() {
        this.toggleOverlay('map')
    }

    toggleLeftSideView() {
        this.toggleOverlay('sv-left')
    }
    
    toggleRightSideView() {
        this.toggleOverlay('sv-right')

    }

    isOverlayPinned(overlay:string):boolean {
        try {
            return this.getUserSettings().get(`preferences.rideOverlays.${overlay}.pinned`,false)
        }
        catch(err) {
            this.logError(err,'isOverlayPinned')
            return false
        }
    }

    setOverlayPinned(overlay:string, pinned:boolean) {
        try {
            this.getUserSettings().set(`preferences.rideOverlays.${overlay}.pinned`,pinned)
            this.observer?.emit('overlay-update', this.getDisplayProperties())
        }
        catch(err) {
            this.logError(err,'setOverlayPinned')
        }
    }

    onArrowKey(event) {
        try {
            const { key, shiftKey } = event;

            switch (key) {
                case 'ArrowLeft': 
                    this.backward();
                    return;
                case 'ArrowRight':
                    this.forward();
                    return
                case 'ArrowUp':
                case 'ArrowDown':
                    this.adjustPower(key==='ArrowUp', shiftKey)
                    return
            }
            
        }
        catch(err) {
            this.logError(err,'onHotKey')
        }
    }

    onSettingsChanged(area, settings) {
        if (area==='Ride' || area==='route') {
            this.getRideModeService().onRideSettingsChanged(settings)
        }

    }

    selectFreeRideOption(option:FreeRideOption|string) {
        const service = this.getRideModeService() as FreeRideDisplayService

        return service.selectOption(option)           
    }


    /**
     * Stops the current workout and continues the ride. 
     * This method should be called if the user decides to stop the workout - while the ride and workout are still valid.
     * 
     * It should not be called if the end of the ride or the workout have been reached
     */
    stopWorkout() {
        try {

            const workoutService = this.getWorkoutRide()
            workoutService.stop({clearFromList:true})
        }
        catch(err) {
            this.logError(err,'stopWorkout')
        }       
    }

    getPrevRidesProps():PrevRidesDisplayProps {
        const startSettings = this.getRouteList().getStartSettings() as RouteSettings
        const list = this.getActivityRide().getPrevRidesListDisplay()??[]
        const show = !!this.route && startSettings?.showPrev && list.length>0 && !this.hideAll 
        const showOverlay = this.getUserSettings().get('preferences.sideViews.prev-rides',true)
        return {show, minimized:!showOverlay, list}
    }

    getDisplayProperties():CurrentRideDisplayProps {
        try {
            const startOverlayProps = this.state==='Starting' ? this.getStartOverlayProps() : undefined

            if (this.state==='Finished') {
                return {state:this.state, ...(this.endReason ? {endReason:this.endReason} : {})}
            }
            const isStarting = this.state==='Starting' || this.state==='Idle'
            const showDashboard = !!this.activity && !this.hideAll
            const showWorkout = !!this.actualWorkout && !this.hideAll && !isStarting


            const virtualShiftingEnabled = this.isVirtualShiftingEnabled()
            const showShiftingButtons = virtualShiftingEnabled && !this.actualWorkout && !!this.activity

            const autosaveNotice = this.autosaveNotice
            delete this.autosaveNotice

            const props = {
                workout: this.actualWorkout, route: this.route, activity: this.activity,  state:this.state,
                autosaveNotice,
                startOverlayProps,
                prevRides: this.getPrevRidesProps(),
                hideAll: this.hideAll,
                showShiftingButtons,
                showDashboard,
                showWorkout,
                shiftingPinned: this.isOverlayPinned('shifting')
                }

            const childProps = this.getRideModeService()?.getDisplayProperties(props)??{}

            return { ...props, ...childProps }
        }
        catch(err) {
            this.logError(err,'getDisplayProperties',{state:this.state})
            return {state:this.state}
        }
    }

    getObserver():Observer {
        return this.observer
    }

    getRideType(overwrite?:boolean):RideType {
        const prev = this.type
        if (overwrite) {
            delete this.type
        }

        try {
            this.type = this.type??this.detectRideType()
        }
        catch(err) {
            this.logError(err,'getRideType')
            this.type = prev
        }
        
        return this.type
    }

    getState():CurrentRideState {
        return this.state
    }

    // Shortcuts to current actvity, workout and route


    get activity():ActivityDetails {
        return this.getActivityRide().getActivity()
    }

    get plannedWorkout():Workout {        
        return this.getWorkoutRide().getWorkout() ?? this.getWorkoutList().getSelected()
        
    }


    

    get route():Route {
        const route = this.getRouteList().getSelected()
        const settings = this.getRouteList().getStartSettings()

        // Free rides will have no selected route, but will actively manage a current (dynamic) route in the mode service
        if ( !route && settings?.type==='Free-Ride' ) {
            const svc = this.getRideModeService()
            return svc.getCurrentRoute() 
        }
        // Videos might change the route during the ride ( e.g. next video functionality)
        if ( route?.description?.hasVideo && settings?.type==='Route' ) {
            return this.getRideModeService().getCurrentRoute() ??route
        }

        return route
    }

    get user():ActivityUser {
        return useUserSettings().get('user',{})
    }


    // Protected

    protected async stopRide( props:{exit?:boolean, noStateUpdates?:boolean}={} ):Promise<void> {

        try {
            this.clearStartTimers()
            const prevState = this.state
            const isRedundantCall = prevState==='Finished' || prevState==='Idle' || prevState==='Closing'

            if ( !isRedundantCall && this.activity) {
                this.logEvent({ message: "activity stopped",activity: this.activity?.id, lastState:prevState});
            }

            this.state = prevState==='Starting' ? 'Closing' : 'Finished' // only update state internally, don't yet emit to UI

            this.observer?.stop({immediately:props.noStateUpdates})
            if (props.noStateUpdates)
                delete this.observer
            else {
                const observerToClear = this.observer
                waitNextTick().then( () => { if (this.observer === observerToClear) delete this.observer })
                    .catch( err=>{ this.logError(err,'stopRide') })
            }

            if (isRedundantCall) {
                this.state = 'Idle'
                return;
            }

            this.tsLastRideStop = Date.now()
            this.setRunInBackground(false)
            this.stopDevices(props.exit)
            this.displayService.stop().catch( err=>{ this.logError(err,'stopRide') })

            this.getActivityRide().stop().catch( err=>{ this.logError(err,'stopRide') })
            this.observer?.emit('state-update',this.state)         // emit fnished state to UI

            const workoutService = this.getWorkoutRide()
            workoutService.stop({clearFromList:true, completed:true})

            if (this.route) {
                this.getRouteList().unselect()
            }

            if (prevState!=='Starting')
                this.enableScreensaver()

            this.simulated = false
            //this.state = 'Idle'
        }
        catch(err) {
            this.logError(err,'stopRide')
        }

        delete this.displayService

    }

    protected async closePrevRide() {
        try {
            if (this.observer || (this.state !== 'Idle' && this.state!=='Finished')) {
                await this.stopRide({ noStateUpdates: true });
            }
            this.state ='Idle'

        }
        catch (err) {
            this.logError(err, 'init');
        }
    }




    protected getRideSelection() {
        const routeList = this.getRouteList()
        return {
            route: routeList.getSelected(),
            startSettings: routeList.getStartSettings(),
            workout: this.getWorkoutList().getSelected()
        }
    }

    protected async deleteActivityOnDiscard():Promise<void> {
        try {
            await this.getActivityRide().delete()
        }
        catch(err) {
            // the rider must not be trapped in the ride: a left-over activity can still be deleted from the list
            this.logError(err,'discardSimulatedRide')
        }
    }

    protected restoreRideSelection( selection:ReturnType<RideDisplayService['getRideSelection']> ):boolean {
        try {
            const { route, startSettings, workout } = selection
            const routeList = this.getRouteList()

            // a free ride has no selected route, only start settings
            if (route)
                routeList.select(route)
            if (startSettings)
                routeList.setStartSettings(startSettings)
            if (workout)
                this.getWorkoutList().select(workout)
            return true
        }
        catch(err) {
            this.logError(err,'discardSimulatedRide')
            return false
        }
    }

    protected setState(state:CurrentRideState) {        
        this.state = state
        this.observer?.emit('state-update',this.state)        
    }

    protected detectRideType():RideType { 

        const route = this.getRouteList().getSelected()
        const startSettings= this.getRouteList().getStartSettings()
        const workout = this.getWorkoutList().getSelected()

        if( startSettings?.type ==='Free-Ride') {
            return 'Free-Ride'
        }

        if (!route?.details && !!workout) {
            return 'Workout'
        }

        if (!route?.details) {
            return undefined
            //return 'Workout'  // TODO
            //throw new Error('unknown ride type')
        }

        if (WorldDisplayService.isWorldRoute(route, name => this.getAppState().hasFeature(name)))
            return 'World'

        return route?.description?.hasVideo ? 'Video' : 'GPX'
    }

    getRideModeService(overwrite?:boolean):IRideModeService {
        if (this.displayService && !overwrite)    
            return this.displayService

        const createService = ()=> {
            const type = this.getRideType(overwrite)
            switch(type) {
                case 'Free-Ride': return new FreeRideDisplayService()
                case 'GPX':return new FollowRouteDisplayService()
                case 'World': return new WorldDisplayService()
                case 'Video': return new RLVDisplayService()
                case 'Workout': return new WorkoutDisplayService()
                default:
                    return new RideModeService()
            }
        }

        this.displayService = createService();
        return this.displayService
    }

    protected checkStartStatus() {
        const devices = this.isStartDeviceReadyToStart()
        const sensors = this.isSensorsReadyToStart()

        if (devices && !this.controlDevicesReadyNotified) {
            this.controlDevicesReadyNotified = true
            this.getRideModeService().onStartDevicesReady()
        }

        const ride = this.getRideModeService().isStartRideCompleted()
        this.updateStartTracking()
        const props = this.getStartOverlayProps()

        this.logEvent({message:'start overlay update', ...props})

        if (devices && sensors && ride) {
            this.onStartCompleted()
        }
        else {
            // send  start status update, so that UI can refresh
            this.setState('Starting')
        }

    }

    protected createActivity() {

        const observer = this.getActivityRide().init()

        observer.once('started', ()=>{ this.onActivityWentActive()} )
        observer.on('paused', (autoResume)=>{ this.onActivityPaused(autoResume)} )
        observer.on('resumed', ()=>{ this.onActivityResumed()} )
        observer.on('data',this.onActivityUpdate.bind(this) )
        observer.on('prevRides', this.onPrevRidesUpdate.bind(this))
        observer.on('storage-full', this.onActivityStorageFull.bind(this))
    }

    /** The activity could not be saved because the storage is full: tells the user once, the ride itself goes on */
    protected onActivityStorageFull() {
        this.autosaveNotice = {ts:Date.now()}
        this.observer?.emit('state-update',this.state)
    }

    protected updateActivityWorkout() {
        this.activity.workout = this.actualWorkout
    }


    protected onActivityWentActive() {
        this.logEvent({ message: 'Activity went active', activity:this.activity?.id, interface: this.getBikeInterface() });

        this.setRunInBackground(true)
        this.getWorkoutRide().start()
        this.setState('Active')
    }

    protected onActivityPaused(autoResume) {
        if (this.state==='Paused')
            return        
        this.pause('device')
    }

    protected onActivityResumed() {
        if (this.state!=='Paused')
            return
        this.resume('device')
    }


    protected onActivityUpdate() {

        if (this.state==='Active' ) {
            const currentValues = this.getActivityRide().getCurrentValues()
            if (!currentValues)
                return

            if (currentValues.speed>0 && this.isResuming) {
                this.displayService.resume()  
                if (this.resumedByUser)
                    this.displayService.onResumedByUser?.()
                this.resumedByUser = false
                this.isResuming = false        
                delete this.pauseReason                
            }
            const {time,speed,routeDistance,distance} = currentValues
            const data:ActivityUpdate = {time,speed,routeDistance,distance}

            this.getRideModeService().onActivityUpdate(data,currentValues)
            this.observer?.emit('data-update',data,currentValues )
        }
    }

    /**
     * ActivityRideService emits 'prevRides' on every activity tick once showPrev is on (~once per
     * second, right after getPrevRideStats() has interpolated the comparison rows for the current
     * elapsed time/distance) - not once at fetch-resolution time. Re-emits on this service's own
     * observer on every tick: RidePageService uses this both to trigger a one-time page-update the
     * first time the list actually has data (closing the "stays hidden until an unrelated event"
     * gap), and as the live-refresh signal for the mobile view's <Dynamic> row rendering, which
     * pulls fresh rows on each tick without a full page re-render.
     */
    protected onPrevRidesUpdate() {
        this.observer?.emit('prev-rides-update')
    }

    protected onWorkoutStopped() {
        this.logEvent({message: 'Workout stopped by user', activity:this.activity?.id });

        const time = this.activity.time

        this.actualWorkout?.steps?.forEach( s=> {
            if (time<s.start) {
                delete s.power
                delete s.text               
            }
            else if (time>=s.start && time<s.end) {

                const newDuration = time-s.start
                this.adjustStepDuration(s, newDuration)
                delete s.text               
            }
        })
        this.updateActivityWorkout()
        this.checkCyclingModeToggle()
    }

    protected onWorkoutCompleted() {
        this.logEvent({message: 'Workout completed', activity:this.activity?.id });

        if (this.state!=='Active' && this.state!=='Paused')
            return

        if (this.getRideType()==='Workout') {
            this.stopRide().catch( err=>{ this.logError(err,'onWorkoutCompleted') })
        }
        this.checkCyclingModeToggle()
       
    }

    protected checkCyclingModeToggle() { 
        if (this.getRideType()!=='Workout') {

            this.getDeviceRide().resetCyclingMode(false).then( res=> {
                if (res?.changed) {
                    this.getRideModeService().sendUpdate()
                }

            }).catch( err=>{ this.logError(err,'checkCyclingModeToggle') })
        }
    }



    protected onLapCompleted(oldLap:number, newLap:number):void {
        //console.log('# lap completed', oldLap, newLap)
        // TODO:
        // add lap to activity
        // emit lap update to UI, so that Ui can display lap totals/stats
    }

    onRouteUpdated( route: Route ) {
        this.getActivityRide().onRouteUpdate(route.points)
    }

    /** the ride mode cannot go on (e.g. the 3D world is gone): the ride ends as for a normal stop, the rider is told why */
    protected onRideFailed(reason:string) {
        if (this.state!=='Active' && this.state!=='Paused')
            return
        this.logEvent({ message:'ride ended by app', reason })
        this.endReason = reason
        this.stopRide().catch( err=>{ this.logError(err,'onRideFailed') })
    }

    protected onRouteCompleted() {
        if (this.state!=='Active' && this.state!=='Paused')
            return

        // workout is not completed yet, continue in workout display mode
        if (this.getWorkoutRide().inUse()) { 

            this.getRouteList().unselect()

            this.type  = 'Workout'
            this.displayService = new WorkoutDisplayService()
            this.displayService.init(this)
            this.observer?.emit('view-changed')  
            
            return
        }



        this.stopRide().catch( err=>{ this.logError(err,'onRouteCompleted') })
    }

    protected onForward(workoutTime:number, remaining: number) {
        const time = Math.round(this.activity.time)

        const currentStep = this.actualWorkout.steps.find(s=>s.start<=time && s.end>time)
        if (!currentStep)
            return

        this.rememberActualWorkout()
        const newDuration = time-currentStep.start
        this.adjustCurrentStepDuration(time,newDuration )

        this.updateActivityWorkout()

    }

    // keeps the record of the ride as it was before a step skip, so that the skip can be undone
    protected rememberActualWorkout() {
        const steps = (this.actualWorkout.steps ?? []).map( s => new Step({...s}) )
        this.actualWorkoutHistory.push({steps, duration:this.actualWorkout.duration})
        if (this.actualWorkoutHistory.length>MAX_SKIP_HISTORY)
            this.actualWorkoutHistory.shift()
    }

    /**
     * The workout position was moved back (undo of step skips): the record of the ride has to be reverted
     * to what it was before the first of the undone skips, so that the display continues in the restored step
     */
    protected onRestore(workoutTime:number, diff:number, stepIndex:number, undone:number) {
        if (!this.actualWorkout || !undone || undone<0)
            return

        const entry = this.actualWorkoutHistory.splice(-undone,undone)[0]
        if (!entry)
            return

        this.actualWorkout.steps = entry.steps
        this.actualWorkout.duration = entry.duration
        this.updateActivityWorkout()
    }

    adjustPower( increase:boolean, large:boolean, gearFallback:boolean = true  ) {
        try {
            if (this.getWorkoutRide().inUse()) {
                const inc = large ? 5:1
                this.adjustWorkout(increase,inc)
            }
            else {
                const sgn = increase ? 1:-1
                const inc = large ? sgn*50:sgn*5
                this.devicePowerUp(inc, gearFallback)
            }
        }
        catch(err) {
            this.logError(err,'adjustPower')
        }        
    }

    adjustWorkout( increase:boolean, inc:number) {
        if (this.getWorkoutRide().inUse()) {

            if (increase) this.getWorkoutRide().powerUp(inc) 
                else  this.getWorkoutRide().powerDown(inc)
        }

    }





    protected adjustCurrentStepDuration(time: number, newDuration: number) {

        let delta = 0;
        this.actualWorkout?.steps?.forEach( s=> {
            if (time>=s.start && time<s.end) {
                delta = (s.end - s.start) - newDuration
                this.adjustStepDuration(s, newDuration)
            }
            else if (time<s.start) {
                s.start-=delta
                s.end-=delta
            }
        })
        this.actualWorkout.duration -= delta

    }

    protected onBackward(workoutTime:number, duration: number, jumpType:'current'|'previous', jumpFrom:Step, jumpTo:Step) {           
        const time = Math.round(this.activity.time)

        const idx = this.actualWorkout.steps.findIndex(s=>s.start<=time && s.end>time)
        if (idx==-1)
            return

        this.rememberActualWorkout()
        const currentStep = this.actualWorkout.steps[idx]
        const currentCopy = new Step({...this.actualWorkout.steps[idx]})

        // shorten current stop
        const newDuration = time-currentStep.start
        this.adjustCurrentStepDuration(time,newDuration ) 

        let delta = 0
        let inserted = 0

        if (jumpType==='current' || currentStep.start===0 || idx===0) {
            const currDuration = currentCopy.duration ?? (currentCopy.end - currentCopy.start)
            currentCopy.start = currentStep.end
            currentCopy.duration = currDuration
            currentCopy.end = currentCopy.start + currDuration

            // insert current
            this.actualWorkout.steps.splice(idx+1,0,currentCopy)

            delta = currDuration
            inserted = 1
            
        }
        else if (jumpType==='previous') {

            const prevCopy = new Step({...jumpTo})

            const prevDuration = prevCopy.duration ?? (prevCopy.end - prevCopy.start)
            prevCopy.start = currentStep.end
            prevCopy.duration = prevDuration
            prevCopy.end = prevCopy.start + prevDuration

            const currDuration = currentCopy.duration ?? (currentCopy.end - currentCopy.start)
            currentCopy.start = prevCopy.end
            currentCopy.duration = currDuration
            currentCopy.end = currentCopy.start + currDuration

            // insert prev & current
            this.actualWorkout.steps.splice(idx+1,0,prevCopy, currentCopy)

            delta = prevDuration+currDuration
            inserted = 2
        }

        // adjust timings of following steps
        this.actualWorkout.steps.forEach( (s,i)=> {
            if (i>idx+inserted) {
                s.start+=delta
                s.end+=delta
            }
        })

        this.updateActivityWorkout()

    }


    protected adjustStepDuration(s:Step, newDuration) { 
        const oldDuration = s.end-s.start

        s.end = s.start+newDuration
        s.duration = newDuration

        if (!s.steady) {
            if (s.power?.max>(s.power?.min??0)) {
                s.power.max = (s.power.max-s.power.min)*newDuration/oldDuration+s.power.min
            }
        }


        
    }

    protected createActualWorkout() {
        const {type,id,name} = this.plannedWorkout
        
        const workout = new Workout({type,id,name})

        this.copyFlattenedWorkout(workout, this.plannedWorkout)
        return workout
        
    }

    protected copyFlattenedWorkout(target:Workout, source:Workout) {
        const {steps} = source
        steps?.forEach( s=> {
            this.addFlattenedStep(target, s)
        })
    }

    protected addFlattenedSegment(target:Workout, segment:Segment) {   
        for (let i=0; i<(segment.repeat??1); i++) {            
            segment.steps?.forEach( s=> {                
                this.addFlattenedStep(target, s  )
            })
        }
    }

    protected addFlattenedStep(target:Workout, step:Step) {

        try {
            if (step.type==='segment' && (step as Segment).steps ) 
                this.addFlattenedSegment(target, step as Segment)                                   
            else {
                target.addStep(this.cloneStep(step))
            }
                
        }
        catch (err){
            this.logError(err,'addFlattenedStep')
        }
           
    }

    protected cloneStep(step) {
        const def = {...step}
        
        def.duration = def.duration ?? (def.end-def.start)
        delete def.start
        delete def.end
        delete def.repeat
        return def
        
    }

    protected initWorkout() {
        try {
    
            const observer = this.getWorkoutRide().init()
            if (!observer)
                return;

            this.actualWorkout = this.createActualWorkout()
            this.actualWorkoutHistory = []

            observer
                .on( 'forward', this.onForward.bind(this) )
                .on( 'backward', this.onBackward.bind(this) )
                .on( 'restore', this.onRestore.bind(this) )
                .on( 'stopped', this.onWorkoutStopped.bind(this) )
//                .on( 'request-update', this.onWorkoutRequestUpdate.bind(this) )
                .once( 'completed', this.onWorkoutCompleted.bind(this) )    
        }
        catch(err) {
            this.logError(err,'initWorkouts')
        }
    }

    protected onStartCompleted() {
        // avoid double start due to parallel events
        if (this.state==='Started')
            return

        const logProps = this.getRideModeService().getLogProps()
        this.logEvent({message:'overlay closed',overlay:'start overlay' })        
        this.logEvent({ message: 'Start success',  ...logProps,
            startElapsedMs: this.getStartElapsed(),
            startTrigger: this.startTrigger,
            ignoredSensors: this.ignoredDevices.size,
            missingSensors: this.getMissingSensors().length,
            slowShown: this.slowShown,
            deviceRetries: this.deviceRetries
        })
        this.clearStartTimers()

        this.state = 'Started'
        this.displayService.off('state-update',this.stateUpdateHandler)

        this.disableScreensaver();
        this.createActivity()
        this.initWorkout()
        this.updateActivityWorkout()
        this.startListeningForDeviceData()
        this.getRideModeService().onStarted()
        this.setState('Started')

        this.logEvent({ message: 'Start activity', activityId: this.activity?.id, ...logProps,interface: this.getBikeInterface()});   
    }

    protected startRide(retry?:boolean) {
        this.getRideType(true)        
        this.displayService.start(retry)
        
        this.displayService.on('state-update',this.stateUpdateHandler)
        .on('route-updated', this.onRouteUpdated.bind(this) )

    }

    protected onStateUpdate() {

        this.checkStartStatus()
        this.updateStartOverlay()            
    }

    protected getDeviceStartProps() {
        const startSettings = this.getDeviceStartSettings()??{}
        return {
            user: this.user,
            route: this.route,

            ...startSettings,
        }
    }

    protected startDevices(retry?:boolean) {
        const devices = this.getDeviceRide()
        const props = this.getDeviceStartProps()

        const logError = (err:Error) => {
            this.logError(err,'startDevices')
        }

        this.initDeviceHandlers()
        if (retry)
            devices.startRetry( props ).catch(logError)
        else 
            devices.start( props ).catch(logError)

    }

    

    protected stopDevices(exit:boolean = false) {

        if (this.startDeviceHandlers?.deviceDataHandler)
            this.getDeviceRide().off('data',this.startDeviceHandlers?.deviceDataHandler)
        this.resetDeviceHandlers()

        if (exit)
            this.getDeviceRide().stop().catch( err=>{ this.logError(err,'stopDevices') })
        else {
            this.resetReadyToStartIfDisconnected()
            this.getDeviceRide().pause()
        }
    }

    // a ride that is left with its control device gone must not skip the Pairing page at the next start
    protected resetReadyToStartIfDisconnected() {
        try {
            const control = this.getDeviceRide().getDisconnectedControl()
            if (control)
                this.getDevicePairing().resetReadyToStart({controlName:control.name, controlAdapterStarted:control.started, controlAdapterStopped:control.stopped})
        }
        catch(err) {
            this.logError(err,'resetReadyToStartIfDisconnected')
        }
    }

    protected initDeviceHandlers() {
        if (this.startDeviceHandlers)
            return;

        this.startDeviceHandlers = {
            deviceStartHandler: this.onDeviceStartRequest.bind(this),
            deviceStartUpdateHandler: this.onDeviceStartStatusUpdate.bind(this),
            deviceStartOKHandler: this.onDeviceStartOK.bind(this),
            deviceStartNOKHandler:this.onDeviceStartError.bind(this),
            deviceDataHandler: this.onDeviceData.bind(this) ,
            toggleCyclingModeHandler: this.onCyclingModeToggled.bind(this),
            deviceKeyPressedHandler: this.onDeviceKeyPressed.bind(this)
        }

        const h = this.startDeviceHandlers
        const devices = this.getDeviceRide()    
        devices.on( 'start-request', h.deviceStartHandler)
        devices.on( 'start-success', h.deviceStartOKHandler)
        devices.on( 'start-update', h.deviceStartUpdateHandler)
        devices.on( 'start-error',   h.deviceStartNOKHandler)
        devices.on( 'cycling-mode-toggle', h.toggleCyclingModeHandler)
        devices.on( 'key-pressed', h.deviceKeyPressedHandler)
        
    }

    protected resetDeviceHandlers() {

        if (!this.startDeviceHandlers)
            return;

        const h = this.startDeviceHandlers
        const devices = this.getDeviceRide()    

        devices.off( 'start-request', h.deviceStartHandler)
        devices.off( 'start-success', h.deviceStartOKHandler)
        devices.off( 'start-update', h.deviceStartUpdateHandler)
        devices.off( 'start-error',   h.deviceStartNOKHandler)
        devices.off( 'cycling-mode-toggle', h.toggleCyclingModeHandler)
        devices.off( 'key-pressed', h.deviceKeyPressedHandler)

        delete this.startDeviceHandlers        
    }

    protected devicePowerUp(inc:number, gearFallback:boolean = true) {
        this.adjustDevicePower(inc, gearFallback)
    }

    /**
     * The actual ERG/Simulator/SIM+Resistance branching `devicePowerUp()` performs for a plain
     * (no workout in use) power/gear adjustment - `devicePowerUp()` itself just delegates here and
     * discards the result, since its existing callers (desktop keyboard shortcuts, gamepad) are
     * fire-and-forget with no feedback UI to update. This variant returns a `PowerAdjustmentResult`
     * for callers that do need to report what happened (mobile's swipe-feedback toast, wired up for
     * a plain GPX/Video ride via `RidePageService.adjustLoad()`).
     *
     * The resulting absolute target power isn't tracked synchronously for a real ERG device (only
     * the delta is sent; `sendUpdate()` doesn't wait for device confirmation), so `value` is `NaN`
     * for the `'targetPower'` case - the mobile-side formatter already treats a `NaN` value as
     * "unavailable" and omits the "(XXXW)" suffix rather than showing something inaccurate. The
     * `'gear'` case's value is exact (the actual `gearDelta` applied).
     *
     * @param inc the signed Watt delta to apply (already resolved to a nominal step by the caller,
     *            e.g. a 5W/50W step matching `WorkoutRideService.getPowerRangeDeltaVal()`'s convention)
     * @param gearFallback unused - kept for signature parity with `devicePowerUp()`
     */
    adjustDevicePower(inc:number, gearFallback:boolean = true): PowerAdjustmentResult | undefined {

        const device = this.getDeviceRide().getControlAdapter()
        if (!device )
            return undefined;

        const mode = this.getDeviceRide().getCyclingMode(device.udid) as CyclingMode;

        if (mode.getName()==='Simulator') {
            const applied = this.simulatorPowerUp(mode,inc)
            return { type: 'targetPower', value: Number.NaN, applied }
        }
        else if (mode.isERG()) {
            return { type: 'targetPower', value: Number.NaN, applied: this.changeTargetPower(inc) }
        }
        else if (mode.isSIM() || mode.isResistance()) {
            let gearDelta = inc/5
            if (Math.abs(gearDelta)>1) {
                gearDelta = Math.sign(gearDelta)*5
            }
            this.gearChange(gearDelta)
            return { type: 'gear', value: gearDelta }
        }

        return undefined
    }

    protected gearChange( gearDelta:number) {
        this.getRideModeService().sendUpdate({gearDelta} )
    }

    /**
     * The power based cycling modes ignore a change that would set less than MIN_TARGET_POWER
     * (`PowerBasedCyclingModeBase.checkForTempPowerAdjustments()` in incyclist-devices). Such a change
     * is not sent: changes requested in quick succession are sent as one, which would be ignored as a whole.
     *
     * @returns the change (W) that takes effect, or `undefined` if the current target is not known
     */
    protected changeTargetPower(inc:number):number|undefined {
        const rideMode = this.getRideModeService()
        const target = rideMode.getExpectedTargetPower()

        if (target!==undefined && target+inc<MIN_TARGET_POWER)
            return 0

        rideMode.sendUpdate({targetPowerDelta:inc} )
        return target===undefined ? undefined : inc
    }

    /** @returns the change (W) that took effect: neither power nor speed go below 0 */
    protected simulatorPowerUp(mode:CyclingMode, powerInc:number):number {

        const simMode = mode.getSetting('mode') as any as string // TODO: fix getSetting declaration
        let request
        let applied:number
        if (simMode==='Power') {
            const currentPowerTarget = mode.getSetting('power')
            
            const targetPower = Math.max(0,Number(currentPowerTarget)+powerInc)
            mode.setSetting('power', targetPower)
            request = {targetPower}
            applied = targetPower-Number(currentPowerTarget)
        }
        else {
            const currentSpeedTarget = mode.getSetting('speed')
            const speedInc = powerInc/5
            const speed = Math.max(0,Number(currentSpeedTarget)+speedInc,0)
            mode.setSetting('speed', speed)
            request = {speed}
            applied = (speed-Number(currentSpeedTarget))*5
        }
        
        this.getRideModeService().sendUpdate(request)
        return applied
    }


    protected onDeviceStartRequest(devices:AdapterStateInfo[]) {

        // a retry only restarts the devices that are not started yet: the others must not be shown as "Starting"
        const keepStarted = this.fullRetryPending
        this.fullRetryPending = false

        this.deviceInfo = devices.map( d=> ({
            name: d.name,
            udid: d.udid,
            isControl: d.isControl,
            capabilities: d.capabilities,
            status: keepStarted && d.isStarted ? 'Started' : 'Starting'
        }))
        this.deviceInfo.forEach( d=> {
            if (d.status==='Starting')
                this.beginDeviceAttempt(d.udid)
        })
        this.updateStartOverlay()
    }   

    protected updateStartOverlay() {
        this.observer?.emit('state-update',this.state)

    }
    
    protected async onDeviceStartOK(device:AdapterStateInfo) {
        this.reconnecting.delete(device.udid)
        this.onIgnoredDeviceStarted(device.udid)

        if (this.state!=='Starting')
            return

        const startDevice = this.deviceInfo?.find( d=> d.udid===device.udid)
        if (!startDevice)
            return;

        this.endDeviceAttempt(startDevice.udid)
        startDevice.status = 'Started'
        this.checkStartStatus()
    }

    protected onIgnoredDeviceStarted(udid:string) {
        const ts = this.ignoredDevices.get(udid)
        if (ts===undefined)
            return

        const device = this.deviceInfo?.find( d=> d.udid===udid)
        this.logEvent({ message:'ignored sensor connected', device:device?.name, ignoredForMs: this.now()-ts, afterStart: this.state!=='Starting' })
    }

    protected enforceSimulator() {
        this.simulated = true
        this.getDeviceRide().enforceSimulator()
        
    }

    protected getScreenshotName():string {
        const date = formatDateTime(new Date(), "%Y%m%d%H%M%S", false);
        const fileName = `screenshot-${date}.jpg`;
        return fileName
    }

    protected toggleOverlay(overlay:string) {   
        // state is managed in user settings
        try {     
            const show = this.getUserSettings().get(`preferences.sideViews.${overlay}`,true)

            this.getUserSettings().set(`preferences.sideViews.${overlay}`,!show)
            this.observer?.emit('overlay-update', this.getDisplayProperties());
        }
        catch(err) {
            this.logError(err,'toggleOverlay')
        }
    }


    protected addScreenshot(fileName:string) {   
        
        const time = this.activity.time 
        const info = this.getRideModeService().getScreenshotInfo(fileName,time)
        this.getActivityRide().addScreenshot(info)
        
    }


    protected disableScreensaver() {
        try {
            this.logEvent({ message: 'Screensaver disabled' });
            this.getUIBinding().disableScreensaver();
        }
        catch (err) {
            this.logError(err, 'disableScreensaver');
        }
    }

    protected enableScreensaver() {
        try {
            this.logEvent({ message: 'Screensaver enabled' });
            this.getUIBinding().enableScreensaver();
        }
        catch (err) {
            this.logError(err, 'enableScreensaver');
        }
    }

    /** the app was sent to the background: the ride continues, but its content is not visible */
    onBackground() {
        try {
            this.displayService?.onBackground?.()
        }
        catch (err) {
            this.logError(err, 'onBackground')
        }
    }

    onForeground() {
        try {
            this.displayService?.onForeground?.()
        }
        catch (err) {
            this.logError(err, 'onForeground')
        }
    }

    /** only while the rider is riding, as a hidden window needs much more CPU then */
    protected setRunInBackground(enabled:boolean) {
        try {
            this.getUIBinding()?.setRunInBackground?.(enabled)
        }
        catch (err) {
            this.logError(err, 'setRunInBackground')
        }
    }

    protected onDeviceStartError(device, err?:Error)  {
        if (this.state!=='Starting')
            return

        const startDevice = this.deviceInfo.find( d=> d.udid===device.udid)
        if (!startDevice)
            return;

        if (this.tryAutoRetry(startDevice, err))
            return

        this.reconnecting.delete(startDevice.udid)
        if (startDevice.status!=='Error') { 
            const key = startDevice.isControl ? 'Device' : 'Sensor'
            this.logEvent({ message: `${key} start error shown`, overlay: 'start overlay', device: startDevice.name, });
        }

        this.endDeviceAttempt(startDevice.udid)
        startDevice.status = 'Error'
        this.checkStartStatus()

    }

    /**
     * The start of the control device failed: restart it once, automatically, before the rider sees an error.
     * The device was started when the Pairing page was left, so the start of the ride only resumes it. If that fails,
     * the connection is gone, and a restart with a fresh connection is what the rider would do manually.
     *
     * @returns true if the device is being restarted, false if the failure is to be shown as it is
     */
    protected tryAutoRetry(startDevice:CurrentRideDeviceInfo, err?:Error):boolean {
        if (!startDevice.isControl || startDevice.udid.startsWith('Simulator:') || this.isCancellingStart)
            return false

        const skipReason = this.getAutoRetrySkipReason(startDevice)
        if (skipReason) {
            this.logEvent({ message:'start auto-retry skipped', device:startDevice.name, reason:skipReason })
            return false
        }

        this.startAutoRetry(startDevice, err)
        return true
    }

    protected getAutoRetrySkipReason(startDevice:CurrentRideDeviceInfo):string|undefined {
        if (this.autoRetried.has(startDevice.udid))
            return 'already retried'
        if (this.getDevicePairing()?.getActivity?.()?.pairing)
            return 'pairing attempt active'
        if (this.getDeviceRide().isDeviceReconnecting?.(startDevice.udid))
            return 'already reconnecting'
        return undefined
    }

    protected startAutoRetry(startDevice:CurrentRideDeviceInfo, err?:Error) {
        const udid = startDevice.udid

        this.logEvent({
            message:'start auto-retry',
            device: startDevice.name,
            deviceRole: 'trainer',
            controlInterface: this.getBikeInterface(),
            reason: err?.message,
            startElapsedMs: this.getStartElapsed()
        })

        this.autoRetried.add(udid)
        this.reconnecting.add(udid)
        // makes sure that a cancel stops the device that is being restarted
        this.deviceRetries++

        // the row stays on 'Starting': the failure is not shown, the slow timer starts again
        startDevice.status = 'Starting'
        delete startDevice.stateText
        this.beginDeviceAttempt(udid)
        this.checkStartStatus()

        this.getDeviceRide().retryStartDevice(udid, this.getDeviceStartProps(), { stopFirst:true, trigger:'auto' })
            .catch( retryErr=>{ this.logError(retryErr,'startAutoRetry') })
    }

    protected getControlStartState():string {
        const control = this.deviceInfo?.find( d=>d.isControl)
        return control ? this.getDeviceStartFields(control).startState : 'none'
    }

    protected onDeviceStartStatusUpdate(device,completed,total) { 
        if (this.state!=='Starting')
            return



        const startDevice = this.deviceInfo.find( d=> d.udid===device.udid)
        if (!startDevice)
            return;

        const pct = Math.round(completed/total*100);

        this.logEvent( {message:'onDeviceStartStatusUpdate', pct})            

        startDevice.stateText = `uploading (${pct}%)`;
        this.checkStartStatus() 
    }

    protected onDeviceData(data:DeviceData,udid:string) {

        this.deviceData = data
        if (this.state!=='Active') {
            return;
        }
        this.getRideModeService().onDeviceData(data,udid)
    }

    onCyclingModeToggled(mode:'SIM' | 'ERG', request:UpdateRequest) {
        this.observer.emit('cycling-mode-toggle', mode, request)
    }

    protected onDeviceKeyPressed( event /*: DeviceKeypressedEvent*/, udid:string) {
        const {key, /*deviceType,*/ duration} = event
        if (key==='up') this.adjustPower(true,duration>1000)
        else if (key==='down') this.adjustPower(false,duration>1000);
        else if (key=='r-shift-up') this.gearChange(1)
        else if (key=='r-shift-down') this.gearChange(-1)
        else if (key=='l-shift-up') this.gearChange(5)
        else if (key=='l-shift-down') this.gearChange(-5)
        else if (key=='y') this.adjustPower(true,duration>1000,false)
        else if (key=='b') this.adjustPower(false,duration>1000,false)
        else if (key=='a') this.forward()
        else if (key=='z') this.backward()


    }

    protected startListeningForDeviceData() {
        
        const { deviceDataHandler } = this.startDeviceHandlers??{}
        if (deviceDataHandler)
            this.getDeviceRide().on('data',deviceDataHandler)
    }    

    protected isStartDeviceCompleted() {
        if (!this.deviceInfo?.length)
            return false;

        const starting = this.deviceInfo.filter( d=> d.status !== 'Started')
        return !starting.length
    }

    protected isStartDeviceReadyToStart() {
        const devices = this.deviceInfo??[]
        if (devices.length===0) {
            return false;
        }

        const mandatory = devices?.filter( d=>d.isControl)??[]

        return !mandatory?.length || mandatory.filter(d=>d.status==='Started').length == mandatory.length
    }
    protected isSensorsReadyToStart() {
        // a simulated ride doesn't wait for sensors: those that connect later deliver their data during the ride
        if (this.simulated)
            return true

        const devices = this.deviceInfo??[]

        const mandatory = devices?.filter( d=>!d.isControl && !this.ignoredDevices.has(d.udid))??[]
        if (!mandatory.length)
            return true

        return mandatory.filter(d=>d.status==='Started').length == mandatory.length
    }

    public getStartOverlayProps = ():StartOverlayProps =>{
        const mode = this.getRideType()
        const readyToStart = this.isStartDeviceReadyToStart() && this.getRideModeService().isStartRideCompleted()
        const displayOverlayProps = this.getRideModeService().getStartOverlayProps()??{}

        return this.buildStartOverlayProps(mode, readyToStart, displayOverlayProps)
    }

    protected buildStartOverlayProps(mode:RideType, readyToStart:boolean, displayOverlayProps:Record<string,unknown>):StartOverlayProps {
        const startPhase = this.reportedPhase ?? this.derivePhase()
        const devices = (this.deviceInfo??[]).map( d => ({...d, ...this.getDeviceStartFields(d)}) )
        const startContent = this.getRideModeService().getStartContentInfo?.()
        const {slow:startSlow} = this.getStartSlow(startPhase, startContent, displayOverlayProps)

        const props:StartOverlayProps = {
            mode, rideState:this.state, devicesState:devices, devices, readyToStart, ...displayOverlayProps,
            startPhase, startSlow
        } as StartOverlayProps
        if (startContent)
            props.startContent = startContent
        if (startPhase==='ready')
            props.startReadyInfo = this.getStartReadyInfo(displayOverlayProps)
        return props
    }

    protected getStartReadyInfo(displayOverlayProps:Record<string,unknown>):StartReadyInfo {
        const sensors = (this.deviceInfo??[]).filter( d=>!d.isControl && !this.ignoredDevices.has(d.udid) )
        return {
            pendingSensors: sensors.filter( d=>d.status==='Starting').map( d=>d.name ),
            notConnectedSensors: sensors.filter( d=>d.status==='Error').map( d=>d.name ),
            viewFallback: displayOverlayProps.viewState==='unavailable'
        }
    }

    protected getDeviceStartFields(d:CurrentRideDeviceInfo):Pick<CurrentRideDeviceInfo,'startState'|'slow'|'canRetry'|'canIgnore'> {
        const ignored = !d.isControl && this.ignoredDevices.has(d.udid)
        const starting = d.status==='Starting'
        const slow = starting && !ignored && this.deviceAttempts.get(d.udid)?.slow===true

        // the progress of an upload takes precedence over the restart that it belongs to
        const reconnecting = starting && !d.stateText && this.reconnecting.has(d.udid)

        let startState:StartDeviceState = 'starting'
        if (d.status==='Started') startState = 'started'
        else if (ignored) startState = 'ignored'
        else if (d.stateText) startState = 'uploading'
        else if (reconnecting) startState = 'reconnecting'
        else if (d.status==='Error') startState = d.isControl ? 'failed' : 'not-connected'

        if (d.isControl) {
            return { startState, slow, canRetry: starting && slow && !d.stateText && !reconnecting, canIgnore: false }
        }

        const stuck = d.status==='Error' || (starting && slow)
        return {
            startState, slow,
            canRetry: stuck || (ignored && d.status!=='Started'),
            canIgnore: stuck && !ignored
        }
    }

    protected derivePhase():StartPhase {
        if (!this.isStartDeviceReadyToStart())
            return 'devices'
        if (!this.getRideModeService().isStartRideCompleted())
            return 'content'
        return 'ready'
    }

    protected getStartSlow(phase:StartPhase, content:StartContentInfo|undefined, displayOverlayProps:Record<string,unknown>):{slow:boolean, cause?:StartSlowCause} {
        if (phase==='devices') {
            const controls = (this.deviceInfo??[]).filter( d=>d.isControl )
            const slow = this.slowFlags.devices && controls.some( d=>d.status==='Starting') && !controls.some( d=>d.stateText )
            return { slow, cause: 'devices' }
        }
        if (phase==='content') {
            if (content?.kind==='streetview')
                return { slow: displayOverlayProps.viewState==='slow', cause:'streetview' }
            if (content?.progress)
                return { slow: this.slowFlags.stall, cause:'convert-stall' }
            return { slow: this.slowFlags.content, cause:'content' }
        }
        return { slow:false }
    }

    // ---- start overlay: phases, slow detection, anti-flicker ----

    protected getSlowThreshold():number {
        try {
            const val = Number(this.getUserSettings().get('START_SLOW_THRESHOLD',undefined))
            return (val>0 && !Number.isNaN(val)) ? val : START_SLOW_THRESHOLD
        }
        catch {
            return START_SLOW_THRESHOLD
        }
    }

    protected getStartElapsed():number {
        return this.now() - (this.tsStart ?? this.now())
    }

    protected getMissingSensors():CurrentRideDeviceInfo[] {
        return (this.deviceInfo??[]).filter( d=>!d.isControl && !this.ignoredDevices.has(d.udid) && d.status!=='Started')
    }

    protected resetStartTracking() {
        this.clearStartTimers()
        this.tsStart = this.now()
        this.reportedPhase = undefined
        this.pendingPhase = undefined
        this.slowFlags = { devices:false, content:false, stall:false }
        this.slowLoggedPhases.clear()
        this.slowShown = false
        this.convertProgressKey = undefined
        this.deviceAttempts.clear()
        this.ignoredDevices.clear()
        this.deviceRetries = 0
        this.autoRetried.clear()
        this.reconnecting.clear()
        this.startTrigger = 'auto'
        this.fullRetryPending = false

        this.armStartTimer('devices-slow', this.getSlowThreshold(), ()=>{ this.slowFlags.devices = true })
    }

    /** a full retry of all devices: the time that devices are given starts again */
    protected restartDeviceTracking() {
        this.fullRetryPending = true
        this.reconnecting.clear()
        this.slowFlags.devices = false
        this.armStartTimer('devices-slow', this.getSlowThreshold(), ()=>{ this.slowFlags.devices = true })
    }

    protected armStartTimer(key:string, ms:number, handler:()=>void) {
        this.clearStartTimer(key)
        const timer = setTimeout( ()=>{
            this.startTimers.delete(key)
            try {
                if (this.state!=='Starting')
                    return
                handler()
                this.checkStartStatus()
            }
            catch(err) {
                this.logError(err,'startTimer',{key})
            }
        }, ms)
        this.startTimers.set(key, timer)
    }

    protected clearStartTimer(key:string) {
        const timer = this.startTimers.get(key)
        if (timer) {
            clearTimeout(timer)
            this.startTimers.delete(key)
        }
    }

    protected clearStartTimers() {
        this.startTimers.forEach( t=>clearTimeout(t) )
        this.startTimers.clear()
    }

    protected getDeviceTimerKey(udid:string) {
        return `device:${udid}`
    }

    protected beginDeviceAttempt(udid:string) {
        const attempt = { slow:false }
        this.deviceAttempts.set(udid, attempt)
        this.armStartTimer(this.getDeviceTimerKey(udid), this.getSlowThreshold(), ()=>{ attempt.slow = true })
    }

    protected endDeviceAttempt(udid:string) {
        this.clearStartTimer(this.getDeviceTimerKey(udid))
        this.deviceAttempts.delete(udid)
    }

    protected updateStartTracking() {
        if (this.state!=='Starting' || !this.displayService)
            return

        try {
            this.trackPhase()
            const content = this.getRideModeService().getStartContentInfo?.()
            this.trackConvertProgress(content)
            this.trackSlowShown(content)
        }
        catch(err) {
            this.logError(err,'updateStartTracking')
        }
    }

    protected trackPhase() {
        const phase = this.derivePhase()

        if (this.reportedPhase===undefined) {
            this.enterPhase(phase)
            return
        }

        if (phase===this.pendingPhase)
            return

        this.pendingPhase = phase
        this.clearStartTimer('phase')
        if (phase!==this.reportedPhase) {
            this.armStartTimer('phase', START_PHASE_DELAY, ()=>{ this.enterPhase(this.pendingPhase) })
        }
    }

    protected enterPhase(phase:StartPhase) {
        this.reportedPhase = phase
        this.pendingPhase = phase

        if (phase==='content') {
            this.slowFlags.content = false
            this.armStartTimer('content-slow', this.getSlowThreshold(), ()=>{ this.slowFlags.content = true })
        }

        this.logEvent({ message:'start phase entered', mode:this.getLogRideMode(), startPhase:phase, startElapsedMs:this.getStartElapsed() })
    }

    /** the conversion of an AVI is stalled, if its progress did not change for the slow threshold */
    protected trackConvertProgress(content:StartContentInfo|undefined) {
        if (!content?.progress || content.state!=='loading') {
            this.clearStartTimer('stall')
            return
        }

        const key = `${content.progress.convertPct}|${content.progress.convertSeconds}`
        if (key===this.convertProgressKey)
            return

        this.convertProgressKey = key
        this.slowFlags.stall = false
        this.armStartTimer('stall', this.getSlowThreshold(), ()=>{ this.slowFlags.stall = true })
    }

    protected trackSlowShown(content:StartContentInfo|undefined) {
        const phase = this.reportedPhase
        if (!phase || this.slowLoggedPhases.has(phase))
            return

        const { slow, cause } = this.getStartSlow(phase, content, this.getRideModeService().getStartOverlayProps()??{})
        if (!slow)
            return

        this.slowLoggedPhases.add(phase)
        this.slowShown = true
        this.logEvent({ message:'start slow shown', startPhase:phase, slowCause:cause, startElapsedMs:this.getStartElapsed() })
    }

    protected getStartingDevice(udid:string):CurrentRideDeviceInfo|undefined {
        if (this.state!=='Starting')
            return undefined
        return this.deviceInfo?.find( d=>d.udid===udid)
    }

    protected logDeviceButton(button:'Retry device'|'Ignore device', device:CurrentRideDeviceInfo) {
        const props = this.getStartOverlayProps()
        const info = props.devices?.find( d=>d.udid===device.udid)
        this.logEvent({
            message:'button clicked', overlay:'start overlay', button,
            device: device.name,
            deviceRole: device.isControl ? 'trainer' : 'sensor',
            deviceStartState: info?.startState ?? this.getDeviceStartFields(device).startState,
            startPhase: props.startPhase ?? this.derivePhase(),
            eventSource:'user',
            state: props
        })
    }

    /** stops the devices that are being retried, so that they are not left running after the rider cancelled */
    protected async cancelDeviceRetries() {
        if (this.deviceRetries===0)
            return

        let timer:NodeJS.Timeout
        try {
            const timeout = new Promise<void>( resolve => { timer = setTimeout(resolve, CANCEL_DEVICE_STOP_TIMEOUT) })
            await Promise.race([ this.getDeviceRide().cancelStart(), timeout ])
        }
        catch(err) {
            this.logError(err,'cancelDeviceRetries')
        }
        finally {
            clearTimeout(timer)
        }
    }

    protected getDeviceStartSettings() {
        let forceErgMode = false
        if (this.getWorkoutList().getSelected()) {
             forceErgMode = this.getWorkoutList().getStartSettings()?.useErgMode
        }
        const settings =  this.getRideModeService().getDeviceStartSettings()??{}        
        return {...settings, forceErgMode}
    }                        

    protected   isSimulator() {
        const devices = this.getDeviceConfiguration()
        const adapter = devices.getSelected(IncyclistCapability.Control)
        return (adapter?.getInterface()==='simulator')        
    }

    protected getBike() {
        const devices = this.getDeviceConfiguration()
        const adapter = devices.getSelected(IncyclistCapability.Control) ?? devices.getSelected(IncyclistCapability.Power) ?? devices.getSelected(IncyclistCapability.Speed) 
        return adapter?.getUniqueName()
    }

    protected getBikeInterface() {        
        const devices = useDeviceConfiguration()
        const adapter = devices.getSelected(IncyclistCapability.Control) ?? devices.getSelected(IncyclistCapability.Power) ?? devices.getSelected(IncyclistCapability.Speed) 
        return getLegacyInterface(adapter)                
    }

    protected getLogRideMode() {
        const mode = this.getRideType()
        switch (mode) {
            case 'Free-Ride': return 'free-ride';
            case 'Workout': return 'workout';
            case 'Video': return 'video';   
            case 'GPX':
            case 'World': return 'follow-route';
        }
    }

    protected isDebug() {
        try {
            this.getUserSettings().get('debug',false)        
        }
        catch {
            return false
        }
    }

    protected isVirtualShiftingEnabled () {
        try {
            const mode = this.getDeviceRide().getCyclingMode() as CyclingMode
            return checkVirtualShiftingEnabled(mode)
        }
        catch(err) {
            this.logError(err,'isVirtualShiftingEnabled')
            return false
        }
    }
    
    


    @Injectable
    protected getActivityRide() {
        return useActivityRide()
    }

    @Injectable
    protected getWorkoutRide() {
        return useWorkoutRide()
    }

    @Injectable
    protected getWorkoutList() {
        return useWorkoutList()
    }

    @Injectable
    protected getRouteList() {
        return useRouteList()
    }

    @Injectable
    protected getDeviceRide() {
        return useDeviceRide() 
    }

    @Injectable
    protected getUserSettings() {
        return useUserSettings()
    }

    @Injectable
    protected getDeviceConfiguration() {
        return useDeviceConfiguration()
    }

    @Injectable
    protected getUIBinding(): INativeUI {
        return getBindings().ui
    }

    @Injectable
    protected getCoaches() {
        return getCoachesService()
    }

    @Injectable
    protected getRideViewRestriction() {
        return useRideViewRestriction()
    }

    @Injectable
    protected getDevicePairing() {
        return useDevicePairing()
    }

    @Injectable
    protected getAppState() {
        return useAppState()
    }

    @Injectable
    protected getPairingVisitTracker() {
        return usePairingVisitTracker()
    }

}

export const useRideDisplay= () => {
    return new RideDisplayService()
}

