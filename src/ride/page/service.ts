import { EventLogger } from "gd-eventlog";
import { Injectable, Singleton } from "../../base/decorators";
import { IncyclistPageService } from "../../base/pages";
import { CurrentRideDisplayProps, CurrentRideState, GpxDisplayProps, IObserver, RideType, RLVDisplayProps } from "../../types";
import {
    AnyRidePageDisplayProps,
    GPXRidePageDisplayProps,
    IRidePageService,
    LoadBurstProps,
    LoadBurstState,
    StepBurstProps,
    StepBurstState,
    RideControlsHintContent,
    RideMenuActionId,
    SwipeLockProps,
    SwipeLockSource,
    PrevRidesRowProps,
    NearbyRiderRowProps,
    LoadControlButtonLabels,
    RideMenuProps,
    RidePageDisplayProps,
    StartGateProps,
    VideoRidePageDisplayProps,
    WorkoutDashboardLine,
    WorkoutGestureHint,
    WorkoutGraphActuals,
    WorkoutGraphPlan,
    WorkoutGraphPoint,
    WorkoutRideMenuProps,
    WorkoutRidePageDisplayProps,
    WorkoutStepDisplay,
    WorkoutUpcomingSteps
} from "./types";
import { useRideDisplay } from "../display";
import { useDeviceConfiguration } from "../../devices";
import { sleep } from "../../utils/sleep";
import { ISecretBinding } from "../../api/secret";
import { useOnlineStatusMonitoring } from "../../monitoring";
import { ActiveRideListDisplayItem, PrevRidesListDisplayProps, useActivityRide } from "../../activities";
import { useUserSettings } from "../../settings";
import { useWorkoutRide } from "../../workouts/ride/service";
import type { LoadButtonMode, PowerAdjustmentResult, StepCountdownTick, WorkoutDisplayProperties } from "../../workouts/ride/types";
import { getFlattenedSteps, getStepDuration, getStepTargetText, getWorkoutGraphSeries } from "../../workouts/base/graph";
import type { Workout } from "../../workouts/base/model";
import type { StepDefinition } from "../../workouts/base/model/types";
import { RouteVideoAvailabilityService, useRouteVideoAvailability } from "../../routes/video-availability/service";
import { RouteVideoPageActions, useRouteVideoPageActions } from "../../routes/video-availability/pageActions";
import { RouteListService, useRouteList } from "../../routes/list/service";
import { getNextVideoId } from "../../routes/base/utils/route";
import { isMobileApp, isTV } from "../../utils/platform";
import { getRemoteControlsHint, getRemoteMenuActions } from "./remote-controls";
import type { Route } from "../../routes/base/model/route";
import type { StartOverlayProps, VideoDisplayProps } from "../base/types";
import { useClock } from "../../clock";
import type { RouteVideoState } from "../../routes/video-availability/types";
import type { RideViewNoticeActionId, RideViewRestrictionDialogProps } from "../view-restriction/types";

const BACKGROUND_PAUSE_TIMEOUT_MS = 300000
const UPCOMING_STEPS_COUNT = 3
const DEFAULT_LOAD_INCREMENT = 1
// magnitude of the left/right swipe (and arrow keys) in a ride without a workout
const BIG_LOAD_INCREMENT = 5
const HINTS_WORKOUT_GESTURES_KEY = 'hints.workoutRideGestures'
// Same key mobile's useWorkoutRideGestures.ts already reads - do not introduce a
// second key for the same setting.
const LOAD_INCREMENT_SETTING_KEY = 'preferences.workouts.loadIncrement'
// Phone-fallback corner-widget toggle - which of the competing corner widgets (elevation graph,
// workout info, previous rides) a ride currently shows.
const CORNER_WIDGET_SETTING_KEY = 'preferences.workouts.rideCornerWidget'
// Fallback row count before the view has ever reported a value via setPrevRidesVisibleRows()
// (screen geometry the service has no visibility into).
const DEFAULT_PREV_RIDES_VISIBLE_ROWS = 1

// How long a burst of swipes (workout steps, load) can still be undone after its last swipe
const STEP_UNDO_WINDOW_MS = 4000
// Persisted lock of the swipe gestures (user preference, not a feature toggle)
const SWIPES_LOCKED_SETTING_KEY = 'preferences.ride.swipesLocked'
const LAST_STEP_LABEL = 'Last step - tap Stop to finish'

// Longest video chain walked when capturing a ride visit's route ids (selected route + next-video
// ids) - same convention/limit as RouteVideoAvailabilityService's own chain walk, as a guard
// against a cyclic `next`.
const MAX_VIDEO_CHAIN_LENGTH = 20

// How long after a non-transition closePage() the ride's active video paths are kept "in use"
// before being cleared - gives the ride's own teardown a moment to let go of the file first, so
// an eviction settled by RouteVideoAvailabilityService.onRideLeft() never races a still-mounted
// player.
const VIDEO_VISIT_EXIT_CLEAR_DELAY_MS = 2000

/**
 * Single page service for all ride types (Video/GPX/Workout) . Previously
 * split into RidePageService (Video/GPX) and WorkoutRidePageService (Workout) behind a shared
 * RidePageServiceBase; collapsed into one concrete class. Ride-type-specific methods are just plain methods
 * here - they're only ever invoked by UI that's already specific to that ride type, so there's
 * no need for instanceof checks, casts, or no-op overrides.
 */
@Singleton
export class RidePageService extends IncyclistPageService implements IRidePageService {

    protected eventHandler: Record<string, any> = {}
    protected workoutEventHandler: Record<string, any> = {}
    protected workoutObserverSubscribed = false
    protected workoutObserver: IObserver | undefined
    protected backgroundTimer: NodeJS.Timeout | undefined
    protected backgroundPausedByService: boolean = false
    protected menuProps: RideMenuProps | null = null
    protected isInitialized: boolean = false
    protected startGateProps: StartGateProps | null = null
    // Bound once so on()/off() target the exact same listener reference.
    protected onDeviceModeChangedBound = this.onDeviceModeChanged.bind(this)

    // prevRidesVisibleRows is reported by the mobile view (setPrevRidesVisibleRows());
    // prevRidesMode is flipped by the phone-only condensed/expanded toggle
    // (onExpandPrevRides()/onCollapsePrevRides()), or set directly by the view via
    // setPrevRidesMode(). Defaults to 'list' - phone-vs-tablet/expanded-vs-not is a view-layer
    // concern, so the view overrides this for the phone-collapsed default.
    protected prevRidesVisibleRows: number = DEFAULT_PREV_RIDES_VISIBLE_ROWS
    protected prevRidesMode: 'condensed' | 'list' = 'list'

    // this-ride-only suppression of the gesture-hint overlay (reset on every openPage()) -
    // distinct from the persisted hints.workoutRideGestures flag, which suppresses it forever.
    protected gestureHintDismissed = false
    /** content of the dialog that explains the ride view restriction, null while it is closed */
    protected rideViewRestrictionDialog: RideViewRestrictionDialogProps | null = null

    // Set once buildPrevRides() first returns a non-empty row set - closes the "prevRides stays
    // hidden until an unrelated page-update happens" gap (ActivityRideService's own list is
    // async and resolves some time after the ride starts) without forcing a full page-update on
    // every 'prev-rides-update' tick thereafter - see onPrevRidesTick(). Row VALUES still refresh
    // live after this, via getPrevRidesRows() + the mobile view's own <Dynamic> subscription.
    protected prevRidesShown = false

    // Live nearbyRiders snapshot, refreshed by subscribeToNearbyRiders()'s 'update' handler and
    // read by buildBaseDisplayProps() for the page-update path - the mobile view can derive map
    // markers from this same displayProps field, at page-update cadence, without needing a
    // separate per-tick subscription. Row VALUES also flow to the mobile view's <Dynamic>
    // subscription via the 'nearby-riders-update' event emitted alongside this assignment - see
    // subscribeToNearbyRiders().
    protected nearbyRiders?: RidePageDisplayProps['nearbyRiders']

    // Guards the ActiveRidesService-observer subscription so it only happens once per ride (mirrors
    // prevRidesShown's per-ride reset), not on every onDisplayStateUpdate() call. Needed because,
    // unlike prevRides (which piggybacks on rideObserver's own re-emitted 'prev-rides-update'
    // event), nearbyRiders is sourced from a second, independent Observer instance
    // (RouteDisplayService.getActiveRidesObserver()) that has to be actively subscribed to.
    protected nearbyRidersSubscribed = false

    // Set by onViewChanged() (route-ends-first mid-ride type flip), consumed by the
    // closePage()/openPage() pair that the resulting page-component swap triggers. Guards the
    // outgoing page's teardown from stopping a still-running ride, and the incoming page's mount
    // from re-running init()/start() against it.
    protected viewTransition = false

    // Read-only ride-visit tracker for RouteVideoAvailabilityService's "for this ride"
    // download/removal bookkeeping - never calls stop()/ensureFinalized() on the ride itself. Reset
    // on every non-transition openPage(); `started` latches true (once) on the first Started
    // state-update, capturing `routeIds` at that moment because a later stopRide() unselects the
    // route. `exitHandled` guards a non-transition closePage() firing onRideLeft() more than once
    // (End Ride, Cancel Start, and a Finished-ride menu close, or the mobile unmount, can all reach
    // closePage() for the same visit).
    protected videoVisit: { started: boolean, routeIds: Array<string>, exitHandled: boolean } | null = null

    // Latches which not-playable RouteVideoState has already been reported to a given video entry's
    // onLoadError(), keyed by the routeId the gate resolved for that entry - prevents
    // getVideoRideDisplayProps() from re-firing onLoadError() (which itself triggers a 'state-update'
    // that repaints the page and calls this method again) on every repaint while the state is
    // unchanged. Cleared per routeId once it stops being reported as not-playable, and reset
    // wholesale on every non-transition openPage().
    protected videoErrorReported: Record<string, RouteVideoState> = {}

    // The bursts of swipes that can still be undone. A burst is opened by the first swipe, extended
    // by every further swipe and closed once STEP_UNDO_WINDOW_MS passed without a swipe (or when the
    // ride is paused/closed)
    protected stepBurst: StepBurstState | null = null
    protected loadBurst: LoadBurstState | null = null
    // 'ride started' is logged once per ride (reset by openPage())
    protected rideStartLogged = false

    constructor() {
        super('RidePage')

        this.eventHandler['state-update'] = this.onDisplayStateUpdate.bind(this)
        this.eventHandler['route-update'] = this.onRouteUpdate.bind(this)
        this.eventHandler['view-changed'] = this.onViewChanged.bind(this)
        this.eventHandler['prev-rides-update'] = this.onPrevRidesTick.bind(this)

        this.workoutEventHandler['step-changed'] = this.onWorkoutStepChanged.bind(this)
        this.workoutEventHandler['step-countdown'] = this.onWorkoutStepCountdown.bind(this)
        this.workoutEventHandler['update'] = this.onWorkoutUpdate.bind(this)
        this.workoutEventHandler['forward'] = this.onWorkoutUpdate.bind(this)
        this.workoutEventHandler['backward'] = this.onWorkoutUpdate.bind(this)
        this.workoutEventHandler['restore'] = this.onWorkoutUpdate.bind(this)
        this.workoutEventHandler['completed'] = this.onWorkoutFinished.bind(this)
        this.workoutEventHandler['stopped'] = this.onWorkoutFinished.bind(this)
    }

    // ---- lifecycle -----------------------------------------------------------

    async initPage(): Promise<RideType | undefined> {
        try {
            const service = this.getRideDisplay()

            await service.init()
            this.isInitialized = true

            return service.getRideType()
        }
        catch (err: any) {
            this.logError(err, 'initPage')
        }
    }

    openPage(simulate?: boolean): IObserver {
        // Second half of a mid-ride view transition (onViewChanged()): the ride is
        // already running and the ride/workout observer handlers are still attached (closePage()
        // below was suppressed for the same flag). Re-emit so the incoming page paints itself
        // from current state, and return without touching init()/start() - see registerAndStart().
        if (this.viewTransition) {
            this.viewTransition = false
            this.logEvent({ message: 'page shown', page: this.getPageLogName(), viewTransition: true })
            EventLogger.setGlobalConfig('page', this.getPageLogName())
            this.subscribeToWorkoutObserver()
            this.updatePageDisplay()
            return this.getPageObserver()
        }

        try {
            const pageLogName = this.getPageLogName()
            this.logEvent({ message: 'page shown', page: pageLogName })
            EventLogger.setGlobalConfig('page', pageLogName)

            this.gestureHintDismissed = false
            this.rideViewRestrictionDialog = null
            this.closeBursts()
            this.rideStartLogged = false
            this.prevRidesShown = false
            this.nearbyRidersSubscribed = false
            this.videoVisit = { started: false, routeIds: [], exitHandled: false }
            this.videoErrorReported = {}
            super.openPage()

            try {
                const service = this.getRideDisplay()

                const registerAndStart = () => {
                    // registerHandlers() must run after init() has resolved: init() is what
                    // (re)creates RideDisplayService's observer instance (via closePrevRide() ->
                    // new Observer()), so registering earlier would attach the handlers to a stale
                    // (or, on the very first ride, undefined) observer that start() never emits on.
                    this.registerHandlers(this.rideObserver, this.eventHandler)
                    this.subscribeToWorkoutObserver()
                    this.getDeviceConfiguration().on('mode-changed', this.onDeviceModeChangedBound)

                    // Should be unreachable: openPage() returns early on a view transition (above),
                    // and every other openPage() path runs against an Idle/Finished ride. If this
                    // ever fires, a page mounted over an already-live ride without going through
                    // onViewChanged() - log it rather than restarting the ride underneath the rider.
                    const state = service.getState()
                    if (state === 'Started' || state === 'Active' || state === 'Paused') {
                        this.logError(
                            new Error(`start() requested while ride is ${state}`),
                            'openPage'
                        )
                        this.updatePageDisplay()
                        return
                    }

                    service.start(simulate)
                    if (this.isRideType('Video', 'GPX', 'World')) {
                        sleep(5).then(() => {
                            this.updatePageDisplay()
                        }).catch( err=>{ this.logError(err,'openPage') })
                    }
                }

                // RideDisplayService's own deferred-init dance is only needed for Video/GPX
                // rides: for a Workout ride, RideDisplayService is already fully initialized by
                // RidePage.tsx's top-level getRidePageService().initPage() call before a Workout
                // page can ever mount - redoing it here would race with start() and tear the ride
                // back down mid-connect (closePrevRide() sees the already-set observer and calls
                // stopRide()).
                if (this.requiresOwnInit() && !this.isInitialized) {
                    // init() is async (it awaits closePrevRide() before setting up the new
                    // observer/display service). start() depends on that state, so it must not
                    // run until init() has actually resolved - previously this was fire-and-forget,
                    // letting start() race ahead of init() and run against partially-initialized
                    // (or leftover previous-ride) state. openPage() itself stays synchronous -
                    // callers still get the IObserver immediately - only the start of the ride is
                    // deferred until init() completes.
                    service.init()
                        .then(() => {
                            this.isInitialized = true
                            registerAndStart()
                        })
                        .catch((err: any) => { this.logError(err, 'openPage') })
                }
                else {
                    registerAndStart()
                }
            }
            catch (err: any) {
                this.logError(err, 'openPage')
            }
            return this.getPageObserver()
        }
        catch (err: any) {
            this.logError(err, 'openPage')
        }
        return this.getPageObserver()
    }

    closePage(): void {
        // A mid-ride view transition (onViewChanged()) unmounts the outgoing ride page,
        // whose unmount effect calls closePage() - but the *ride* is still running and must not be
        // stopped or torn down. Swallow exactly that one close and leave the flag set for the
        // matching openPage() above. Any other closePage() (End Ride, navigate away, unmount for
        // real) behaves as before.
        if (this.viewTransition)
            return

        try {
            // a dialog of this ride must not show up at the start of the next one
            this.rideViewRestrictionDialog = null
            this.closeBursts()

            EventLogger.setGlobalConfig('page', null)
            this.logEvent({ message: 'page closed', page: this.getPageLogName() })

            this.handleVideoVisitExit()

            this.getRideDisplay().stop().catch( err=>{ this.logError(err,'closePage') })
            this.unregisterHandlers(this.rideObserver, this.eventHandler)
            this.unsubscribeFromWorkoutObserver()
            this.getDeviceConfiguration().off('mode-changed', this.onDeviceModeChangedBound)
            this.menuProps = null
            this.isInitialized = false
            super.closePage()
        }
        catch (err: any) {
            this.logError(err, 'closePage')
        }
    }

    async pausePage(): Promise<void> {
        try {
            // Idempotent: iOS fires both 'inactive' and 'background' for one app-switch, and
            // useRidePageBackgroundPause() calls pausePage() for each. Scheduling unconditionally
            // would overwrite the first timer's handle with the second, orphaning the first -
            // resumePage() would then only clear the second, leaving the first to fire on its own
            // and auto-pause the ride minutes after the rider already came back.
            if (!this.backgroundTimer) {
                this.backgroundTimer = setTimeout(() => {
                    // Cleared here too, not just in resumePage(): once fired, the handle is stale
                    // but stays truthy, which would make a later resumePage() wrongly think a
                    // pending pause was cancelled before it ran.
                    this.backgroundTimer = undefined
                    this.getRideDisplay().pause(this.getBackgroundPauseRequester())
                    this.backgroundPausedByService = true
                }, BACKGROUND_PAUSE_TIMEOUT_MS)
            }

            this.getRideDisplay().onBackground()
            this.isInitialized = false
            return super.pausePage()
        }
        catch (err: any) {
            this.logError(err, 'pausePage')
        }
    }

    async resumePage(): Promise<void> {
        try {
            if (this.backgroundTimer) {
                clearTimeout(this.backgroundTimer)
                this.backgroundTimer = undefined
            }
            this.getRideDisplay().onForeground()
            await this.getRouteVideoAvailability().onForeground()
            return super.resumePage()
        }
        catch (err: any) {
            this.logError(err, 'resumePage')
        }
    }

    getRideObserver(): IObserver | null {
        return this.rideObserver ?? null
    }

    getRideType(): RideType {
        return this.getRideDisplay().getRideType()
    }

    // ---- shared control callbacks ----------------------------------------------------

    onPause(): void {
        try {
            this.getRideDisplay().pause('user')
            this.closeBursts()
            this.menuProps = this.buildPausedMenuProps()
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onPause')
        }
    }

    onResume(): void {
        try {
            this.getRideDisplay().resume()
            this.menuProps = null
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onResume')
        }
    }

    onRetryStart(): void {
        try {
            this.getRideDisplay().retryStart()
        }
        catch (err: any) {
            this.logError(err, 'onRetryStart')
        }
    }

    onIgnoreStart(): void {
        try {
            this.getRideDisplay().startWithMissingSensors()
        }
        catch (err: any) {
            this.logError(err, 'onIgnoreStart')
        }
    }

    onRetryStartDevice(udid: string): void {
        try {
            this.getRideDisplay().retryStartDevice(udid)
        }
        catch (err: any) {
            this.logError(err, 'onRetryStartDevice')
        }
    }

    onIgnoreStartDevice(udid: string): void {
        try {
            this.getRideDisplay().ignoreStartDevice(udid)
        }
        catch (err: any) {
            this.logError(err, 'onIgnoreStartDevice')
        }
    }

    onStartWithMap(): void {
        try {
            this.getRideDisplay().startWithMapFallback()
        }
        catch (err: any) {
            this.logError(err, 'onStartWithMap')
        }
    }

    onCancelStart(): void {
        try {
            this.rideObserver?.stop()
            this.getRideDisplay().cancelStart()
                .then(() => {
                    this.moveToPreviousPage()
                    this.closePage()
                })
                .catch((err: any) => { this.logError(err, 'onCancelStart') })
        }
        catch (err: any) {
            this.logError(err, 'onCancelStart')
        }
    }

    // ---- menu callbacks ----------------------------------------------------------------
    //
    // onMenuOpen()/onMenuClose() genuinely diverge between Ride (Video/GPX) and Workout - this is
    // real, not accidental duplication . Ride's onMenuClose() has a
    // Finished-state special case (navigate away + close the page) that Workout's doesn't have -
    // both behaviors are preserved below, branched on ride type.

    onMenuOpen(): void {
        try {
            const state = this.getRideDisplay().getState()

            // a saved ride can't be resumed: show the summary, from where the rider leaves the ride
            if (state === 'Paused' && this.getActivityRide().getSaveState() === 'saved') {
                this.menuProps = this.buildFinishedMenuProps()
                this.updatePageDisplay()
                return
            }

            const loadControl = this.getLoadControlProps()
            const showRideSettings = !this.isRideType('Workout')
            const videoRemoval = this.buildVideoRemoval()
            const swipeLock = this.buildMenuSwipeLock()
            this.menuProps = this.isWorkoutAttached()
                ? { showResume: state === 'Paused', ...this.getStepFlags(), loadControl, showRideSettings, videoRemoval, swipeLock }
                : { showResume: state === 'Paused', loadControl, showRideSettings, videoRemoval, swipeLock }
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onMenuOpen')
        }
    }

    onMenuClose(): void {
        try {
            if (this.isRideType('Workout')) {
                this.menuProps = null
                this.updatePageDisplay()
                return
            }

            // Video/GPX only: a Finished ride navigates away and closes the page instead of just
            // clearing the menu
            const state = this.getRideDisplay().getState()
            if (state === 'Finished' || this.menuProps?.finished) {
                this.moveToPreviousPage()
                this.closePage()
                return
            }

            this.menuProps = null
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onMenuClose')
        }
    }

    // ---- ride-type dispatch ----------------------------------------------------------

    getPageDisplayProps(): AnyRidePageDisplayProps {
        const startOverlayProps = this.getRideDisplay().getStartOverlayProps()

        const noRideProps: RidePageDisplayProps = {
            rideState: 'Error',
            startOverlayProps: this.withGestureLegend(startOverlayProps),
            rideType: null as unknown as RideType,
            menuProps: null,
            startGateProps: null
        }

        try {
            const rideType = this.getRideDisplay().getRideType()

            switch (rideType) {
                case 'Video':   return this.getVideoRideDisplayProps()
                case 'GPX':
                case 'World':   return this.getGPXRideDisplayProps()
                case 'Workout': return this.getWorkoutRideDisplayProps()
                // case 'Free-Ride': return this.getFreeRideDisplayProps()
                default:
                    return noRideProps
            }
        }
        catch {
            return noRideProps
        }
    }

    // ---- Video/GPX ride methods --------------------------------------------------------

    onRefreshSecrets(): void {
        // Mobile will call initSecrets and then call this method when done.
        // Dismiss the gate and proceed.
        this.hideStartgate()
    }

    onContinueAnyway(): void {
        this.hideStartgate()
    }

    onEndRide(): void {
        try {
            this.getRideDisplay().stop().catch( err=>{ this.logError(err,'onEndRide') })
            this.moveToPreviousPage()
            this.closePage()
        }
        catch (err: any) {
            this.logError(err, 'onEndRide')
        }
    }

    protected getVideoRideDisplayProps(): VideoRidePageDisplayProps {
        const props = this.rideDisplayProps as CurrentRideDisplayProps & RLVDisplayProps & { showWorkout?: boolean }
        const base = this.buildBaseDisplayProps()

        const routeId = this.getRouteId(props.route)
        const video = this.gateVideoEntry(props.video, routeId)
        const videos = props.videos?.map(entry => this.gateVideoEntry(entry, this.getVideoEntryRouteId(entry) ?? routeId))

        this.getRouteVideoAvailability().setActiveRidePaths(this.getActiveVideoPaths(video, videos))

        const displayProps: VideoRidePageDisplayProps = {
            ...base,
            ...this.buildWorkoutOverlayProps(props),
            video,
            videos,
            route: props.route,
            autosaveNotice: props.autosaveNotice,
            slowConnectionNotice: props.slowConnectionNotice
        }
        return displayProps
    }

    /**
     * The ride-start playability gate for one video entry (`props.video`, or one element of
     * `props.videos`), per the ST-xx start-overlay reasons `RouteVideoAvailabilityService` already
     * produces. `routeId` unresolved, the platform unsupported, or the file not external all fold
     * into the same 'ready'/'unknown' no-op path there - this method never needs to know which.
     *
     * - `checking` (pending): the entry is returned without `src` - nothing to report yet.
     * - Anything else not-playable: the entry is returned without `src`, and its own `onLoadError()`
     *   is called once with the ST reason (segment-prefixed for a multi-video route) - latched via
     *   `videoErrorReported` so a repaint triggered by that very call (onVideoLoadError() emits its
     *   own 'state-update') does not re-fire it every tick while the state is unchanged.
     * - `ready`/`unknown`: the entry is returned unchanged, `src` included.
     */
    protected gateVideoEntry(entry: VideoDisplayProps | undefined, routeId?: string): VideoDisplayProps | undefined {
        if (!entry || !routeId)
            return entry

        try {
            const availability = this.getRouteVideoAvailability()
            const status = availability.getStatus(routeId)

            if (status.state === 'ready' || status.state === 'unknown') {
                delete this.videoErrorReported[routeId]
                return entry
            }

            if (status.state === 'checking')
                return { ...entry, src: undefined }

            if (this.videoErrorReported[routeId] !== status.state) {
                this.videoErrorReported[routeId] = status.state
                const message = availability.getStartOverlayReason(routeId) ?? 'Could not load video.'
                entry.onLoadError?.({ message } as unknown as MediaError)
            }

            return { ...entry, src: undefined }
        }
        catch (err: any) {
            this.logError(err, 'gateVideoEntry')
            return entry
        }
    }

    /** `props.route`'s own id, or undefined for the loosely-typed test fixtures that omit it. */
    protected getRouteId(route: Route | undefined): string | undefined {
        return route?.description?.id
    }

    /**
     * A `videos[]` chain entry already carries the id of the route it belongs to (set by
     * RLVDisplayService's own multi-video mapping) - it just isn't part of the public
     * `VideoDisplayProps` shape, so it's read back loosely rather than widening that shared type.
     */
    protected getVideoEntryRouteId(entry: VideoDisplayProps): string | undefined {
        return (entry as unknown as { id?: string }).id
    }

    /** The file paths a Video ride currently has mounted - never evicted while listed here. */
    protected getActiveVideoPaths(video: VideoDisplayProps | undefined, videos: Array<VideoDisplayProps> | undefined): Array<string> {
        try {
            if (video?.src)
                return [String(video.src)]

            return (videos ?? [])
                .filter(entry => !entry.hidden && entry.src)
                .map(entry => String(entry.src))
        }
        catch (err: any) {
            this.logError(err, 'getActiveVideoPaths')
            return []
        }
    }

    protected getGPXRideDisplayProps(): GPXRidePageDisplayProps {
        const props = this.rideDisplayProps as CurrentRideDisplayProps & GpxDisplayProps & Pick<GPXRidePageDisplayProps, 'world' | 'worldNotice'> & { showWorkout?: boolean }
        const base = this.buildBaseDisplayProps()

        const displayProps: GPXRidePageDisplayProps = {
            ...base,
            ...this.buildWorkoutOverlayProps(props),
            rideView: props.rideView,
            route: props.route,
            displayObserver: props.displayObserver,
            displayPosition: props.displayPosition,
            onDisplayEvent: props.onDisplayEvent,
            // Gates native Street View panorama creation the
            // same way `allowInit` does on web - see GpxDisplayService.getDisplayProperties().
            svInitAllowed: props.svInitAllowed,
            autosaveNotice: props.autosaveNotice,
            rideViewNotice: props.rideViewNotice,
            svCoverageNotice: props.svCoverageNotice,
            svHasCoverage: props.svHasCoverage,
            rideViewRestriction: props.rideViewRestriction,
            rideViewRestrictionNotice: this.canShowRideViewRestrictionNotice(base) ? props.rideViewRestrictionNotice : undefined,
            rideViewRestrictionDialog: this.rideViewRestrictionDialog,
            world: props.world,
            worldNotice: props.worldNotice
        }
        return displayProps
    }

    // At most one start-of-ride message at a time: the gesture hint goes first. The notice is not
    // consumed by reading, so it arrives intact once the hint is gone.
    protected canShowRideViewRestrictionNotice(base: ReturnType<RidePageService['buildBaseDisplayProps']>): boolean {
        return !base.startOverlayProps && !base.gestureHint
    }

    onRideViewNoticeAction(id: RideViewNoticeActionId): void {
        try {
            this.getRideDisplay().onRideViewNoticeAction(id)
            if (id === 'how-to' || id === 'change-this')
                this.openRideViewRestrictionDialog()
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onRideViewNoticeAction')
        }
    }

    onRideViewNoticeClosed(): void {
        try {
            this.getRideDisplay().onRideViewNoticeClosed()
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onRideViewNoticeClosed')
        }
    }

    onOpenRideViewRestrictionDialog(): void {
        try {
            this.openRideViewRestrictionDialog()
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onOpenRideViewRestrictionDialog')
        }
    }

    onCloseRideViewRestrictionDialog(): void {
        this.rideViewRestrictionDialog = null
        this.updatePageDisplay()
    }

    onRideViewReminderChanged(enabled: boolean): void {
        try {
            this.getRideDisplay().setRideViewReminder(enabled)
            // the dialog shows the stored value
            if (this.rideViewRestrictionDialog)
                this.openRideViewRestrictionDialog()
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onRideViewReminderChanged')
        }
    }

    async onDiscardSimulatedRide(): Promise<void> {
        try {
            this.rideViewRestrictionDialog = null
            const discarded = await this.getRideDisplay().discardSimulatedRide()
            // moveTo() also closes the page, which stops the (already stopped) ride like onEndRide() does
            this.moveTo(discarded ? '/pairingStart' : '$contentPage')
        }
        catch (err: any) {
            this.logError(err, 'onDiscardSimulatedRide')
        }
    }

    protected openRideViewRestrictionDialog(): void {
        this.rideViewRestrictionDialog = this.getRideDisplay().getRideViewRestrictionDialogProps()
    }

    /**
     * The workout half of a combo ride's display props (Video/GPX ride with an attached workout).
     * Mirrors getWorkoutRideDisplayProps()'s builders exactly (same graph/steps/dashboard sources)
     * so the two ride shapes can never drift apart - a combo ride's WorkoutDashboard must show what
     * a workout-only ride shows. gestureHint/loadIncrement/loadButtonMode are NOT computed here
     * (moved to buildBaseDisplayProps() - they apply to every ride type, not just a workout-attached
     * one) - see that method's comment.
     *
     * Also honours RideDisplayService's own `showWorkout` (already computed for every ride type,
     * and what desktop renders off): it adds the "not while the ride is still starting" and "not
     * while overlays are hidden" suppression that isWorkoutAttached() alone doesn't carry.
     *
     * `cornerWidget` (ride-overlay-layout-design.md §6.4) is computed independently of
     * `showWorkout` - it only needs isWorkoutAttached() - and is therefore included in every
     * branch below, not just the "workout visible" one.
     */
    protected buildWorkoutOverlayProps(
        props: CurrentRideDisplayProps & { showWorkout?: boolean }
    ): Partial<RidePageDisplayProps> {
        const cornerWidget = this.getCornerWidget()

        if (!this.isWorkoutAttached() || !props?.showWorkout)
            return { workoutAttached: false, cornerWidget }

        try {
            const wo = this.getWorkoutRide().getDashboardDisplayProperties()

            return {
                workoutAttached: true,
                cornerWidget,
                title:           wo.title ?? '',
                graph:           this.buildGraphPlan(props.workout, wo.ftp),
                steps:           this.buildUpcomingSteps(props.workout, wo.ftp),
                dashboard:       this.buildDashboardLine(wo)
            }
        }
        catch (err: any) {
            this.logError(err, 'buildWorkoutOverlayProps')
            return { workoutAttached: false, cornerWidget }
        }
    }

    /**
     * Phone-fallback corner-widget preference - which of the competing corner widgets (elevation
     * graph, workout info) a ride currently shows. 'elevation' is always eligible when this
     * method is reached at all; 'workout' only when a workout is attached. Undefined only when
     * there's nothing else to toggle to (no workout attached) - a plain route ride has nothing
     * here, same as today's plain-ride case. Only buildWorkoutOverlayProps() (Video/GPX) calls
     * this; a Workout-only ride goes through getWorkoutRideDisplayProps() instead and never
     * reaches it.
     *
     * previous-rides is deliberately NOT part of this cycle  - it
     * renders as its own always-visible-when-eligible panel, anchored below whichever of
     * elevation/workout this method picks, with its own independent collapse/expand affordance
     * (PrevRidesCornerPanel on the mobile side) rather than competing for the same slot.
     */
    protected getCornerWidget(): 'elevation' | 'workout' | undefined {
        try {
            const available = this.getCornerWidgetStates()
            if (available.length <= 1)
                return undefined

            const current = this.getUserSettings().get(CORNER_WIDGET_SETTING_KEY, 'workout')
            return available.includes(current) ? current : available[0]
        }
        catch (err: any) {
            this.logError(err, 'getCornerWidget')
            return undefined
        }
    }

    /**
     * The corner-widget states eligible for the current ride, in cycle order. 'elevation' is
     * always included - callers decide "nothing to toggle" by checking the list length, not by
     * elevation's presence/absence.
     */
    protected getCornerWidgetStates(): Array<'elevation' | 'workout'> {
        const states: Array<'elevation' | 'workout'> = ['elevation']
        if (this.isWorkoutAttached())
            states.push('workout')
        return states
    }

    /**
     * '[x]'-style toggle for the phone-fallback corner widget - advances through whichever states
     * are currently eligible (getCornerWidgetStates()), wrapping back to the start. Mirrors
     * onSetLoadIncrement(): write the setting via getUserSettings(), then updatePageDisplay().
     */
    onToggleCornerWidget(): void {
        try {
            const available = this.getCornerWidgetStates()
            const current = this.getUserSettings().get(CORNER_WIDGET_SETTING_KEY, 'workout')
            const next = available[(available.indexOf(current) + 1) % available.length]
            this.getUserSettings().set(CORNER_WIDGET_SETTING_KEY, next)
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onToggleCornerWidget')
        }
    }

    onMenuAction(id: RideMenuActionId): void {
        switch (id) {
            case 'toggle-corner-widget':
                this.onToggleCornerWidget()
                break
            case 'toggle-prev-rides':
                this.setPrevRidesMode(this.prevRidesMode === 'condensed' ? 'list' : 'condensed')
                break
            case 'stop-workout':
                this.onStopWorkout()
                break
        }
    }

    /**
     * Phone-only - the corner-slot chevron's expand/collapse. No-op on tablet callers
     * (prevRides.mode is always 'list' there via the view's own setPrevRidesMode() - see that
     * setter).
     */
    onExpandPrevRides(): void {
        this.setPrevRidesMode('list')
    }

    onCollapsePrevRides(): void {
        this.setPrevRidesMode('condensed')
    }

    /**
     * How many rows of prevRides actually fit (screen geometry the service has no visibility
     * into). Reported by the mobile view whenever the relevant geometry changes (ear resize,
     * rotation, panel open/close).
     */
    setPrevRidesVisibleRows(n: number): void {
        try {
            this.prevRidesVisibleRows = n
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'setPrevRidesVisibleRows')
        }
    }

    /**
     * Companion setter to setPrevRidesVisibleRows(), kept separate rather than folded into it:
     * this is a phone-vs-tablet/expanded-vs-not view
     * decision (an interaction/layout-tier concern), while setPrevRidesVisibleRows() is a pure
     * geometry report - mixing the two into one call would make either call ambiguous about which
     * concern it's actually reporting. onExpandPrevRides()/onCollapsePrevRides() already cover the
     * phone chevron's own toggle; this exists for the view to set the tier-appropriate mode
     * directly (e.g. phone defaulting to 'condensed' on mount, tablet always 'list').
     */
    setPrevRidesMode(mode: 'condensed' | 'list'): void {
        try {
            this.prevRidesMode = mode
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'setPrevRidesMode')
        }
    }

    protected async checkSecretValidity() {
        if (isMobileApp(this.getBindings()?.appInfo)) {
            const secretsStatus = this.getSecretBinding()?.getSecretsStatus?.()

            if (secretsStatus === 'stale' || secretsStatus === 'missing' || secretsStatus === undefined) {

                if (!this.getOnlineStatusMonitoring().onlineStatus)
                    this.showStartGate()
            }
        }
    }

    protected showStartGate(): void {
        this.startGateProps = {
            title: 'Session refresh needed',
            body: 'Please connect to the internet before starting your ride',
        }
        this.updatePageDisplay()
    }

    protected hideStartgate() {
        this.startGateProps = null;
        this.updatePageDisplay()
    }

    // protected getFreeRideDisplayProps() {
    //     // TODO
    // }

    protected onRouteUpdate() {
        this.updatePageDisplay()
    }

    /**
     * RideDisplayService switched the ride's own type mid-ride - today only ever Video/GPX ->
     * Workout, when the route completed while the workout was still running
     * (RideDisplayService.onRouteCompleted()). The route is already unselected and the display
     * service already replaced by the time this fires; the page layer's job is purely to move the
     * UI to the matching ride screen.
     *
     * Emits 'ride-type-update' on the page observer - the event all three mobile ride pages
     * already subscribe to (and which, before this, nothing in services ever emitted).
     */
    protected onViewChanged(): void {
        try {
            const rideType = this.getRideDisplay().getRideType()
            this.logEvent({ message: 'ride type changed', rideType })

            // The workout observer subscription survives - it is the same WorkoutRideService
            // instance and the same observer; only the route half went away.
            this.viewTransition = true
            this.getPageObserver()?.emit('ride-type-update', rideType)
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onViewChanged')
        }
    }

    protected get rideDisplayProps() {
        return this.getRideDisplay().getDisplayProperties()
    }

    protected getSecretBinding(): ISecretBinding | undefined {
        return this.getBindings().secret
    }

    // ---- ride-visit tracking (RouteVideoAvailabilityService "for this ride" downloads) --------
    //
    // Read-only: this tracker only ever observes state-update/openPage/closePage and reports to
    // RouteVideoAvailabilityService - it never calls stop()/ensureFinalized() on any ride or
    // download itself. It exists because RideDisplayService auto-finalizes on route/workout
    // completion, and a second stopRide() can reset state back to Idle and re-emit
    // 'state-update' - so exit is derived from closePage() (verified to fire exactly once per real
    // exit: onEndRide(), onCancelStart(), a Finished onMenuClose(), and the mobile inner-page
    // unmount), not from any particular ride state.

    /**
     * First 'Started' of a visit: latches so it only ever runs once, captures the routeIds this
     * visit covers (the selected route, plus every route its video chains to) before anything can
     * unselect it, and reports the visit's start onward.
     */
    protected latchVideoVisitStarted(): void {
        if (!this.videoVisit || this.videoVisit.started)
            return

        try {
            const routeIds = this.getVideoChainRouteIds()
            const props = this.rideDisplayProps as CurrentRideDisplayProps & RLVDisplayProps
            const activePaths = this.getActiveVideoPaths(props?.video, props?.videos)

            this.videoVisit = { started: true, routeIds, exitHandled: false }
            this.getRouteVideoAvailability().onRideStarted(routeIds, activePaths)
        }
        catch (err: any) {
            this.logError(err, 'latchVideoVisitStarted')
        }
    }

    /**
     * Runs once per non-transition closePage(), whichever of the several exit paths reaches it
     * first. Reports the visit's end only if it ever actually started (a cancelled/never-started
     * ride has nothing to hand back), then lets the ride's own teardown finish before the visit's
     * active paths stop being protected from eviction.
     */
    protected handleVideoVisitExit(): void {
        if (!this.videoVisit || this.videoVisit.exitHandled)
            return

        this.videoVisit.exitHandled = true

        if (!this.videoVisit.started)
            return

        this.getRouteVideoAvailability().onRideLeft()
            .catch(err => this.logError(err as Error, 'handleVideoVisitExit'))

        const timer = setTimeout(() => {
            try {
                this.getRouteVideoAvailability().setActiveRidePaths([])
            }
            catch (err: any) {
                this.logError(err, 'handleVideoVisitExit')
            }
        }, VIDEO_VISIT_EXIT_CLEAR_DELAY_MS)
        // a pending cleanup timer must never be a reason for the process to stay alive
        ;(timer as unknown as { unref?: () => void })?.unref?.()
    }

    /**
     * The selected route's id, followed by every route id its video chains to (`next`) - the same
     * chain RouteVideoAvailabilityService's own getVideoFiles() walks, just without needing the
     * file paths. Captured once, at ride start, because a later stopRide() unselects the route.
     */
    protected getVideoChainRouteIds(): Array<string> {
        try {
            const routeList = this.getRouteList()
            const selected = routeList?.getSelected()
            if (!selected?.description?.id)
                return []

            const ids: Array<string> = []
            const seen = new Set<string>()
            let current: Route | undefined = selected

            while (current?.description?.id && !seen.has(current.description.id) && ids.length < MAX_VIDEO_CHAIN_LENGTH) {
                const id = current.description.id
                seen.add(id)
                ids.push(id)

                const nextId = getNextVideoId(current)
                current = nextId ? routeList?.getCard(nextId)?.getData() : undefined
            }

            return ids
        }
        catch (err: any) {
            this.logError(err, 'getVideoChainRouteIds')
            return []
        }
    }

    // ---- Workout ride methods --------------------------------------------------------

    getGraphActuals(): WorkoutGraphActuals {
        try {
            if (!this.isWorkoutAttached())
                return { power: [], heartrate: [], position: 0 }

            const state = this.getRideDisplay().getState()
            if (state === 'Idle' || state === 'Starting' || state === 'Started') {
                return { power: [], heartrate: [], position: 0 }
            }

            const logs = this.getActivityRide().getActivity()?.logs ?? []
            const power: WorkoutGraphPoint[] = []
            const heartrate: WorkoutGraphPoint[] = []

            logs.forEach(log => {
                if (log.power !== undefined)
                    power.push({ x: log.time, y: log.power })
                if (log.heartrate !== undefined)
                    heartrate.push({ x: log.time, y: log.heartrate })
            })

            return { power, heartrate, position: this.getElapsedActivityTime() }
        }
        catch (err: any) {
            this.logError(err, 'getGraphActuals')
            return { power: [], heartrate: [], position: 0 }
        }
    }

    onStop(): void {
        try {
            this.finishRide()
        }
        catch (err: any) {
            this.logError(err, 'onStop')
        }
    }

    // "Stop Workout, keep riding" 
    //  - distinct from onStop() above, which ends the whole ride. This only detaches the
    // workout; the ride continues as a plain Video/GPX ride. isWorkoutAttached() flips false on
    // the next page-update as a side effect of RideDisplayService.stopWorkout() (WorkoutRide.stop()
    // clears WorkoutRide.inUse()), which is what actually drops the overlay - updatePageDisplay()
    // here just makes that visible immediately rather than waiting for the next unrelated tick.
    onStopWorkout(): void {
        try {
            if (!this.isWorkoutAttached())
                return
            this.getRideDisplay().stopWorkout()
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onStopWorkout')
        }
    }

    onStepBack(): void {
        try {
            if (!this.isWorkoutAttached())
                return
            this.skipStep(-1)
        }
        catch (err: any) {
            this.logError(err, 'onStepBack')
        }
    }

    /**
     * Skips to the next workout step (swipe or Ride Menu). The last step is never skipped: that would
     * end the workout - the rider has to stop it explicitly. The refusal is reported in `stepBurst`.
     */
    onStepForward(): void {
        try {
            if (!this.isWorkoutAttached())
                return

            if (this.getRideDisplay().isLastWorkoutStep()) {
                this.refuseStepForward()
                return
            }
            this.skipStep(1)
        }
        catch (err: any) {
            this.logError(err, 'onStepForward')
        }
    }

    /**
     * Restores the workout position from before the currently open burst of step swipes. The step is
     * resumed with the time that was ridden since the burst started.
     */
    onUndoStepBurst(): void {
        try {
            const burst = this.stepBurst
            if (!burst?.snapshot || burst.swipes === 0)
                return

            const restored = this.getRideDisplay().restoreWorkoutPosition(burst.snapshot)
            this.clearStepBurst()
            if (restored) {
                this.logEvent({
                    message: 'step burst undone',
                    steps: burst.netSteps,
                    elapsed: this.getElapsedInCurrentStep(),
                    burstDuration: burst.lastSwipeAt - burst.startedAt
                })
            }
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onUndoStepBurst')
        }
    }

    /**
     * Reverts the load change of the currently open burst of load swipes (ride without a workout)
     */
    onUndoLoadBurst(): void {
        try {
            const burst = this.loadBurst
            if (!burst || burst.delta === 0)
                return

            this.clearLoadBurst()
            if (burst.loadType === 'gear')
                this.applyLoad(-burst.delta, false)
            else
                this.getRideDisplay().adjustDevicePower(-burst.delta)

            this.logEvent({ message: 'load burst undone', loadType: burst.loadType, delta: burst.delta })
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onUndoLoadBurst')
        }
    }

    /**
     * Toggles the persisted swipe lock (`preferences.ride.swipesLocked`)
     *
     * @param source where the toggle was requested: the Ride Menu or the two-finger hold gesture
     */
    onToggleSwipeLock(source: SwipeLockSource): void {
        try {
            if (this.isTV())
                return

            const locked = !this.isSwipeLocked()
            this.getUserSettings().set(SWIPES_LOCKED_SETTING_KEY, locked)
            this.logEvent({ message: 'swipe lock changed', locked, source })

            if (this.menuProps)
                this.menuProps = { ...this.menuProps, swipeLock: this.buildMenuSwipeLock() }
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onToggleSwipeLock')
        }
    }

    /** Always false on a TV: there are no swipes to lock, and nothing to unlock them with */
    protected isSwipeLocked(): boolean {
        return !this.isTV() && this.getUserSettings().get(SWIPES_LOCKED_SETTING_KEY, false) === true
    }

    protected buildMenuSwipeLock(): { locked: boolean } | undefined {
        return this.isTV() ? undefined : { locked: this.isSwipeLocked() }
    }

    /** The start overlay tells the rider about the swipe gestures - or that they are locked */
    protected withGestureLegend<T extends StartOverlayProps | null | undefined>(props: T): T {
        if (!props || this.isTV())
            return props
        return { ...props, gestureLegend: this.isSwipeLocked() ? 'locked' : 'swipes' } as T
    }

    protected buildSwipeLockProps(): SwipeLockProps | undefined {
        if (this.isTV())
            return undefined

        const locked = this.isSwipeLocked()
        const chipDetail = locked ? this.getSwipeLockChipDetail() : undefined
        return chipDetail === undefined ? { locked } : { locked, chipDetail }
    }

    // What the locked state holds. In a workout the graph shows it. The target of an ERG ride is
    // not known to the services (the trainer is only sent deltas), so it is omitted there.
    protected getSwipeLockChipDetail(): string | undefined {
        try {
            if (this.isWorkoutAttached() || this.getLoadButtonMode() !== 'gear')
                return undefined

            const gear = this.getActivityRide().getCurrentValues?.()?.gear
            return gear ? `Gear ${gear}` : undefined
        }
        catch (err: any) {
            this.logError(err, 'getSwipeLockChipDetail')
            return undefined
        }
    }

    // ---- swipe bursts ----------------------------------------------------------------

    protected now(): number {
        return this.getClock().getElapsedMs()
    }

    protected skipStep(direction: 1 | -1): void {
        const display = this.getRideDisplay()
        const burst = this.stepBurst ?? this.openStepBurst()
        burst.snapshot ??= display.getWorkoutPosition()

        if (direction > 0)
            display.forward()
        else
            display.backward()

        burst.netSteps += direction
        burst.swipes++
        burst.refused = false
        this.touchStepBurst(burst)
        this.updatePageDisplay()
    }

    protected refuseStepForward(): void {
        const burst = this.stepBurst ?? this.openStepBurst()
        burst.refused = true
        this.touchStepBurst(burst)
        this.updatePageDisplay()
    }

    protected openStepBurst(): StepBurstState {
        const ts = this.now()
        this.stepBurst = { netSteps: 0, swipes: 0, refused: false, startedAt: ts, lastSwipeAt: ts }
        return this.stepBurst
    }

    // every swipe extends the window
    protected touchStepBurst(burst: StepBurstState): void {
        burst.lastSwipeAt = this.now()
        clearTimeout(burst.timer)
        burst.timer = setTimeout(() => this.onStepBurstExpired(burst), STEP_UNDO_WINDOW_MS)
    }

    protected onStepBurstExpired(burst: StepBurstState): void {
        try {
            if (this.stepBurst !== burst)
                return
            this.closeStepBurst()
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onStepBurstExpired')
        }
    }

    protected clearStepBurst(): void {
        clearTimeout(this.stepBurst?.timer)
        this.stepBurst = null
    }

    // closes a burst that was not undone
    protected closeStepBurst(): void {
        const burst = this.stepBurst
        if (!burst)
            return
        this.clearStepBurst()
        if (burst.swipes > 0)
            this.logEvent({ message: 'step burst closed', steps: burst.netSteps, burstDuration: burst.lastSwipeAt - burst.startedAt })
    }

    protected clearLoadBurst(): void {
        clearTimeout(this.loadBurst?.timer)
        this.loadBurst = null
    }

    /** Closes the open bursts (the ride was paused or closed): nothing can be undone anymore */
    protected closeBursts(): void {
        this.closeStepBurst()
        this.clearLoadBurst()
    }

    protected getElapsedInCurrentStep(): number {
        const limits = this.getWorkoutRide().getCurrentLimits()
        return limits ? Math.round(limits.duration - limits.remaining) : 0
    }

    protected trackLoadBurst(loadType: 'targetPower' | 'gear', delta: number): void {
        if (this.loadBurst?.loadType !== loadType)
            this.clearLoadBurst()

        const burst = this.loadBurst ?? { loadType, delta: 0, startedAt: this.now() }
        burst.delta += delta
        clearTimeout(burst.timer)
        burst.timer = setTimeout(() => this.onLoadBurstExpired(burst), STEP_UNDO_WINDOW_MS)
        this.loadBurst = burst
        this.updatePageDisplay()
    }

    protected onLoadBurstExpired(burst: LoadBurstState): void {
        try {
            if (this.loadBurst !== burst)
                return
            this.clearLoadBurst()
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onLoadBurstExpired')
        }
    }

    protected buildStepBurstProps(): StepBurstProps | null {
        const burst = this.stepBurst
        if (!burst)
            return null

        return {
            label: this.getStepBurstLabel(burst),
            netSteps: burst.netSteps,
            canUndo: burst.swipes > 0 && burst.snapshot !== undefined
        }
    }

    protected getStepBurstLabel(burst: StepBurstState): string {
        if (burst.refused)
            return LAST_STEP_LABEL

        const steps = Math.abs(burst.netSteps)
        if (steps === 0)
            return `Back to step ${(burst.snapshot?.stepIndex ?? 0) + 1}`

        const unit = steps === 1 ? 'step' : 'steps'
        return burst.netSteps > 0 ? `Skipped ${steps} ${unit}` : `Back ${steps} ${unit}`
    }

    protected buildLoadBurstProps(): LoadBurstProps | null {
        const burst = this.loadBurst
        if (!burst || burst.delta === 0)
            return null

        const sign = burst.delta > 0 ? '+' : '-'
        const amount = Math.abs(burst.delta)
        const label = burst.loadType === 'gear' ? `Gear ${sign}${amount}` : `${sign}${amount} W`
        return { label, canUndo: true }
    }

    // The menu 'Increase Load' action uses the same increment as the swipe gesture
    // - both must read the live, user-configurable preferences.workouts.loadIncrement setting, 
    // not a hardcoded default.
    onIncreaseLoad(): void {
        this.adjustLoad(this.getLoadIncrement())
    }

    onDecreaseLoad(): void {
        this.adjustLoad(-this.getLoadIncrement())
    }

    // WorkoutSettingsDialog- writes the same preferences.workouts.loadIncrement
    // key onIncreaseLoad/onDecreaseLoad and the swipe gesture already read from.
    onSetLoadIncrement(value: number): void {
        try {
            this.getUserSettings().set(LOAD_INCREMENT_SETTING_KEY, value)
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onSetLoadIncrement')
        }
    }

    onGestureHintDismissed({ dontShowAgain }: { dontShowAgain: boolean }): void {
        try {
            this.gestureHintDismissed = true
            if (dontShowAgain) {
                this.getUserSettings().set(HINTS_WORKOUT_GESTURES_KEY, true)
            }
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onGestureHintDismissed')
        }
    }

    /**
     * Adjusts the ride's load (intensity) by the given magnitude.
     *
     * kept this workout-independent for gear (and hidden) mode on purpose - gating it on
     * `isWorkoutAttached()`/`inUse()` would have broken gear shifting on a plain SIM-mode ride,
     * since `WorkoutRideService.powerUp()`/`powerDown()`'s gear branch (and its `'hidden'` no-op)
     * already touch no workout state at all and work correctly with no workout in use. Only a plain
     * (no-workout) **ERG-mode** adjustment was actually broken: with no workout, `WorkoutRideService.settings`
     * is `undefined`, so its FTP/targetPower branch throws internally, gets swallowed by its own
     * try/catch, and silently no-ops - nothing reaches the trainer. That specific case (and only
     * that one) is rerouted to `RideDisplayService.adjustDevicePower()`, mirroring the ERG branch of
     * `RideDisplayService.adjustPower()` (the existing web-ui/keyboard-shortcut equivalent for a
     * plain ride), just with a return value.
     *
     * @param deltaPct positive to increase, negative to decrease the load; while routed through the
     *        Workout this is the raw magnitude `powerUp()`/`powerDown()` expect (e.g. `1`/`5`,
     *        matching the configured `loadIncrement`); for the plain-ERG reroute it's resolved to a
     *        nominal 5W/50W step via the same `magnitude===1 ? 5 : 50` convention
     *        `getPowerRangeDeltaVal()` uses
     * @returns which quantity was adjusted and its resulting value (in Watt) - see
     *          `WorkoutRideService.powerUp()`/`powerDown()` and `RideDisplayService.adjustDevicePower()`;
     *          `undefined` if it could not be determined
     */
    adjustLoad(deltaPct: number): PowerAdjustmentResult | undefined {
        try {
            const workoutInUse = this.getWorkoutRide().inUse()
            const plainErgAdjustment = !workoutInUse && this.getLoadButtonMode()==='power'

            const result = this.applyLoad(deltaPct, plainErgAdjustment)

            // inside a workout the opposite swipe reverses a load change, only a plain ride gets an undo
            if (result && !workoutInUse)
                this.trackLoadBurst(...this.getLoadBurstChange(deltaPct, result, plainErgAdjustment))

            return result
        }
        catch (err: any) {
            this.logError(err, 'adjustLoad')
            return undefined
        }
    }

    protected applyLoad(deltaPct: number, plainErgAdjustment: boolean): PowerAdjustmentResult | undefined {
        if (plainErgAdjustment) {
            const sign = deltaPct >= 0 ? 1 : -1
            return this.getRideDisplay().adjustDevicePower(sign * this.getNominalErgWatts(deltaPct))
        }

        return deltaPct >= 0
            ? this.getWorkoutRide().powerUp(deltaPct)
            : this.getWorkoutRide().powerDown(-deltaPct)
    }

    // The quantity a load swipe changed (Watt for a plain ERG ride, gears for a gear shift) - the
    // result's own value is unknown (NaN) for ERG, as the trainer is only sent a delta
    protected getLoadBurstChange(deltaPct: number, result: PowerAdjustmentResult, plainErgAdjustment: boolean): ['targetPower' | 'gear', number] {
        if (result.type === 'gear')
            return ['gear', result.value]

        if (!plainErgAdjustment)
            return ['targetPower', 0]

        // at the lower limit, less than the nominal step took effect - undoing the nominal steps
        // would set a much higher load than before
        const sign = deltaPct >= 0 ? 1 : -1
        return ['targetPower', result.applied ?? sign * this.getNominalErgWatts(deltaPct)]
    }

    /**
     * What a load-adjust action (swipe gesture, menu "Increase/Decrease Load") currently does
     * - `'power'` (nudges targetPower/FTP, ERG mode), `'gear'` (performs a
     * gear shift, SIM/Resistance mode with virtual shifting enabled) or `'hidden'` (meaningless,
     * SIM/Resistance mode with virtual shifting disabled - callers should not surface a load-adjust
     * control at all in this mode). Callers must re-check this at the moment of the gesture/tap
     * (cycling mode can change mid-ride), not cache it - see `useWorkoutRideGestures.ts`.
     *
     * Single source of truth lives in `WorkoutRide.getLoadButtonMode()` (built on the same
     * SIM+virtshift-setting check `RideDisplayService.isVirtualShiftingEnabled()` uses) - this is a
     * thin passthrough so mobile only ever talks to the page service, never the domain service
     * directly.
     */
    getLoadButtonMode(): LoadButtonMode {
        try {
            return this.getWorkoutRide().getLoadButtonMode()
        }
        catch (err: any) {
            this.logError(err, 'getLoadButtonMode')
            return 'power'
        }
    }

    protected getWorkoutRideDisplayProps(): WorkoutRidePageDisplayProps {
        try {
            const rideType = this.getRideDisplay().getRideType()
            if (rideType !== 'Workout') {
                this.logError(new Error(`unexpected ride type '${rideType}' for WorkoutRidePage`), 'getWorkoutRideDisplayProps')
                return this.getEmptyWorkoutDisplayProps()
            }

            const base = this.buildBaseDisplayProps()
            const wo = this.getWorkoutRide().getDashboardDisplayProperties()
            // read once: the autosave notice is cleared by being read
            const rideProps = this.getRideDisplay().getDisplayProperties()
            const current = rideProps.workout

            return {
                ...base,
                autosaveNotice: rideProps.autosaveNotice,
                // base.menuProps is only ever populated here via this class's own
                // buildPausedMenuProps()/buildFinishedMenuProps()/onMenuOpen()/onMenuClose()
                // handling for a Workout ride, which always shapes it as WorkoutRideMenuProps -
                // buildBaseDisplayProps()'s field itself is typed to the wider (Video/GPX-
                // compatible) RideMenuProps.
                menuProps: base.menuProps as WorkoutRideMenuProps | null,
                workoutAttached: true,
                title: wo.title ?? '',
                graph: this.buildGraphPlan(current, wo.ftp),
                steps: this.buildUpcomingSteps(current, wo.ftp),
                dashboard: this.buildDashboardLine(wo)
            }
        }
        catch (err: any) {
            this.logError(err, 'getWorkoutRideDisplayProps')
            return this.getEmptyWorkoutDisplayProps()
        }
    }

    // ---- workout observer handling -----------------------------------------

    protected onWorkoutUpdate(): void {
        this.updatePageDisplay()
    }

    /**
     * 'step-changed' passthrough: still triggers the existing full page-display rebuild (unchanged
     * consumers depend on this), and additionally forwards the payload directly onto the page
     * observer under the same event name, for consumers (e.g. mobile's step-change audio/visual
     * signal) that only need the edge-triggered signal without paying for a full rebuild.
     */
    protected onWorkoutStepChanged(update?: WorkoutDisplayProperties): void {
        this.onWorkoutUpdate()
        this.getPageObserver()?.emit('step-changed', update)
    }

    /**
     * 'step-countdown' passthrough - forwarded as-is onto the page observer. Deliberately does not
     * go through updatePageDisplay()/'page-update': a once-per-second edge-triggered tick doesn't
     * fit the pull-model full-rebuild path, and firing a full rebuild at that frequency would be
     * wasteful.
     */
    protected onWorkoutStepCountdown(tick?: StepCountdownTick): void {
        this.getPageObserver()?.emit('step-countdown', tick)
    }

    /**
     * The workout ended (completed on its own, or stopped by the rider) - NOT necessarily the ride.
     *
     * A workout-only ride ends with its workout: it has no route to fall back to, so the menu flips
     * to its terminal 'finished' shape and the rider lands on the Activity Summary 
     *
     * A route ride does not: the workout dropping away just returns it to a plain GPX/Video ride,
     * still running. RideDisplayService.onWorkoutCompleted() already makes exactly this distinction
     * on the domain side (it only calls stopRide() when getRideType()==='Workout'); the page layer
     * has to mirror that branch here or a completing workout would navigate the rider off a
     * still-running route ride.
     *
     * Re-entrant by design: RideDisplayService.stop() re-emits the workout's own completed/stopped
     * event, so this can fire more than once per ride. Every branch is idempotent.
     */
    protected onWorkoutFinished(): void {
        try {
            if (this.isRideType('Workout'))
                this.menuProps = this.buildFinishedMenuProps()

            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onWorkoutFinished')
        }
    }

    /**
     * The *ride* ended - manual "End Ride" from a workout ride's menu (onStop()). Sets the finished
     * menu directly rather than routing through onWorkoutFinished(), which since Phase 2 only
     * speaks for the workout (above) and would no longer do it for a combo ride.
     */
    protected finishRide(): void {
        this.getRideDisplay().stop(true).catch( err=>{ this.logError(err,'finishRide') })
        this.menuProps = this.buildFinishedMenuProps()
        this.updatePageDisplay()
    }

    protected subscribeToWorkoutObserver(): void {
        if (this.workoutObserverSubscribed || !this.isWorkoutAttached())
            return

        const observer = this.getWorkoutRide().getObserver()
        if (!observer)
            return

        this.registerHandlers(observer, this.workoutEventHandler)
        this.workoutObserver = observer
        this.workoutObserverSubscribed = true
    }

    protected unsubscribeFromWorkoutObserver(): void {
        if (!this.workoutObserverSubscribed)
            return

        // Unregister from the instance we actually subscribed to. WorkoutRideService.getObserver()
        // returns undefined once its state is back to 'idle' (resetWorkout()), which happens a tick
        // after a workout ends - far more reachable on a combo ride, where the workout can finish
        // long before the page closes. Reading it fresh at close time would silently leave the
        // handlers attached and the flag stuck true.
        this.unregisterHandlers(this.workoutObserver, this.workoutEventHandler)
        this.workoutObserver = undefined
        this.workoutObserverSubscribed = false
    }

    // ---- workout display-props builders  --------------------------------------

    // Non-null only when the start overlay has fully cleared AND elapsed ride time is 0 AND
    // cadence is 0 (genuinely no pedaling yet - these two are checked separately from
    // "start overlay cleared" since they can diverge) AND the persisted hint flag isn't set.
    // Explicit-dismissal (onGestureHintDismissed) also suppresses it for the rest of this ride.
    protected buildGestureHint(startOverlayCleared: boolean): WorkoutGestureHint | null {
        if (this.gestureHintDismissed || !startOverlayCleared)
            return null

        if (this.getElapsedActivityTime() !== 0 || this.getCurrentCadence() !== 0)
            return null

        if (this.getUserSettings().get(HINTS_WORKOUT_GESTURES_KEY, false))
            return null

        return this.isTV() ? { visible: true, remoteControls: this.buildRemoteControlsHint() } : { visible: true }
    }

    protected buildRemoteControlsHint(): RideControlsHintContent {
        const loadIncrement = this.getLoadIncrement()
        return getRemoteControlsHint({
            workoutAttached: this.isWorkoutAttached(),
            loadButtonMode: this.getLoadButtonMode(),
            loadIncrement,
            bigIncrement: BIG_LOAD_INCREMENT,
            watts: { small: this.getNominalErgWatts(loadIncrement), big: this.getNominalErgWatts(BIG_LOAD_INCREMENT) }
        })
    }

    /** built on every read, as the labels depend on what the ride screen currently shows */
    protected withRemoteActions(menuProps: RideMenuProps | null, prevRides: RidePageDisplayProps['prevRides']): RideMenuProps | null {
        if (!menuProps || !this.isTV())
            return menuProps

        // a route-less workout has no other corner widget, and it ends together with its workout
        const hasRoute = !this.isRideType('Workout')
        const actions = getRemoteMenuActions({
            cornerWidget: hasRoute ? this.getCornerWidget() : undefined,
            prevRidesMode: prevRides?.mode,
            canStopWorkout: hasRoute && this.isWorkoutAttached()
        })
        return { ...menuProps, actions }
    }

    protected isTV(): boolean {
        return isTV(this.getBindings()?.appInfo)
    }

    protected getCurrentCadence(): number {
        return this.getActivityRide().getCurrentValues?.()?.cadence ?? 0
    }

    protected getLoadIncrement(): number {
        return this.getUserSettings().get(LOAD_INCREMENT_SETTING_KEY, DEFAULT_LOAD_INCREMENT)
    }

    protected buildGraphPlan(current: Workout | undefined, ftp: number): WorkoutGraphPlan {
        if (!current) {
            return { bars: [], ftp: ftp ?? 0, ftpLine: ftp ?? 0, domain: { x: [0, 0], y: [0, 0] } }
        }

        const bars = getWorkoutGraphSeries(current, { ftp, absValues: true })
        const lastBarX = bars.length ? bars.at(-1).x : 0
        // A malformed step (e.g. an imported workout with an unparseable duration) can leave
        // lastBarX/current.duration NaN, and Math.max propagates NaN from any argument - filter
        // non-finite candidates out rather than trusting each source individually, so a NaN
        // domain bound never reaches the mobile graph's <Path> "d" strings (fatal Android OOM).
        const maxXCandidates = [this.getLastLogTime(), lastBarX, current.duration ?? 0].filter(Number.isFinite)
        const maxX = maxXCandidates.length ? Math.max(...maxXCandidates) : 0
        const maxBarPower = bars.length ? Math.max(...bars.map(b => b.y)) : 0

        return {
            bars,
            ftp,
            ftpLine: ftp,
            domain: { x: [0, maxX], y: [0, maxBarPower * 1.1] }
        }
    }

    protected buildUpcomingSteps(current: Workout | undefined, ftp: number): WorkoutUpcomingSteps {
        const empty: WorkoutUpcomingSteps = { previous: null, current: null, upcoming: [], hasMore: false }
        if (!current)
            return empty

        const limits = this.getWorkoutRide().getCurrentLimits()
        if (!limits)
            return empty

        const currentStep: WorkoutStepDisplay = {
            label: getStepTargetText(limits.step ?? {}, ftp),
            targetPower: limits.targetPower ?? null,
            duration: limits.duration,
            remaining: limits.remaining,
            isCurrent: true
        }

        // Flattened (repeat-expanded) - a repeated segment contributes one entry per repetition
        // here, not one blob for the whole segment (§ getFlattenedSteps).
        const elapsedTime = this.getElapsedActivityTime()
        const flattened = getFlattenedSteps(current)
        const currentIndex = flattened.findIndex(s => s.start <= elapsedTime && s.end > elapsedTime)

        const toDisplay = (entry: { step: StepDefinition, duration: number }): WorkoutStepDisplay => ({
            label: getStepTargetText(entry.step, ftp),
            targetPower: this.getStepAbsolutePower(entry.step, ftp),
            duration: entry.duration,
            remaining: null,
            isCurrent: false
        })

        if (currentIndex === -1)
            return { previous: null, current: currentStep, upcoming: [], hasMore: false }

        const previous = currentIndex > 0 ? toDisplay(flattened[currentIndex - 1]) : null
        const upcomingEntries = flattened.slice(currentIndex + 1, currentIndex + 1 + UPCOMING_STEPS_COUNT)
        const upcoming = upcomingEntries.map(toDisplay)
        const hasMore = currentIndex + 1 + UPCOMING_STEPS_COUNT < flattened.length

        return { previous, current: currentStep, upcoming, hasMore }
    }

    // "260W at 100-120HR for 5min - VO2 max (3/5)" (getStepTargetText + getStepDuration + the step
    // title/rep count) - one composed phrase, Zwift-style, deliberately not split into separate
    // power/duration/remaining fields (those are already live on WorkoutStepsList's current-step
    // row - repeating them here was the pre-1.0 design and is now considered wrong, session 3.3).
    //
    // WorkoutRide.getStepTitle() (feeding wo.title) is platform-aware (FIXES_BACKLOG #13): on
    // mobile it never repeats the workout name (shown elsewhere on screen), and when neither the
    // segment nor the current step has its own text, it avoids duplicating the "<target> for
    // <duration>" text already built below:
    // - inside a (possibly nameless) repeating segment, it returns just the bare repeat suffix
    //   (e.g. "(1/3)"), which attaches directly here with no separator, not a standalone title
    // - outside any segment, it falls back to the same verbal description computed here too (no
    //   repeat context to show instead) - since it's identical, skip re-appending it
    protected buildDashboardLine(wo: WorkoutDisplayProperties): WorkoutDashboardLine {
        const limits = this.getWorkoutRide().getCurrentLimits()
        const title = wo.title ?? ''

        if (!limits)
            return { text: title, mode: wo.mode ?? null }

        const target = getStepTargetText(limits.step ?? {}, wo.ftp)
        const duration = getStepDuration({ duration: limits.duration })
        const base = `${target} for ${duration}`

        let text = base
        if (title && title !== base)
            text = title.startsWith('(') ? `${base}${title}` : `${base} - ${title}`

        return { text, mode: wo.mode ?? null }
    }

    protected getStepAbsolutePower(step: StepDefinition, ftp?: number): number | null {
        const p = step.power
        if (!p)
            return null

        const val = p.max ?? p.min
        if (val === undefined)
            return null

        if (p.type === 'watt')
            return Math.round(val)

        if (ftp === undefined)
            return null

        return Math.round(val / 100 * ftp)
    }

    protected getStepFlags(): { canStepBack: boolean, canStepForward: boolean } {
        const wo = this.getWorkoutRide().getDashboardDisplayProperties()
        return { canStepBack: !!wo.canShowBackward, canStepForward: !!wo.canShowForward }
    }

    // Resolves LoadButtonMode into the menu's Load/Gear row state - mobile renders this as-is
    // rather than branching on LoadButtonMode itself, matching the label convention
    // WorkoutRideService.getGearButtonLabels() already established for the dashboard. `buttons`
    // gives the menu the same small/big two-tier magnitude the swipe gesture already offers
    // (small = getLoadIncrement(), via onIncreaseLoad()/onDecreaseLoad(); big = the mobile
    // LARGE_LOAD_INCREMENT convention, via adjustLoad(±5) directly) - each button carries its own
    // resolved label rather than mobile deciding wording from the raw magnitude.
    protected getLoadControlProps(): { visible: boolean, label?: 'Load' | 'Gear', buttons?: LoadControlButtonLabels } {
        const mode = this.getLoadButtonMode()
        if (mode === 'hidden')
            return { visible: false }

        if (mode === 'gear')
            return { visible: true, label: 'Gear', buttons: { inc1: '+1', dec1: '-1', inc5: '+5', dec5: '-5' } }

        // 'power': reuse the dashboard's own FTP/range-aware labels for a workout ride (the exact
        // values getDashboardDisplayProperties() already computes for WorkoutDashboard elsewhere,
        // matching what powerUp()/powerDown() will actually do); a plain (no-workout) ride has no
        // FTP/step range to be aware of, so it gets the same nominal 5W/50W convention
        // adjustLoad()'s plain-ERG branch already applies.
        if (this.isWorkoutAttached()) {
            const buttons = this.getWorkoutRide().getDashboardDisplayProperties().loadButtons
            return { visible: true, label: 'Load', buttons }
        }

        const small = this.getNominalErgWatts(1)
        const big = this.getNominalErgWatts(5)
        return {
            visible: true,
            label: 'Load',
            buttons: { inc1: `+${small}W`, dec1: `-${small}W`, inc5: `+${big}W`, dec5: `-${big}W` }
        }
    }

    // Single source for the nominal Watt step a plain (no-workout) ERG-mode load adjustment
    // applies - shared by adjustLoad() (which applies it) and getLoadControlProps() (which labels
    // the menu buttons that trigger it), so the two can never drift apart.
    protected getNominalErgWatts(magnitude: number): number {
        return Math.abs(magnitude) === 1 ? 5 : 50
    }

    // Refreshes the Load/Gear row when the rider changes cycling mode via Gear Settings while the
    // Ride Menu stays open behind that dialog - menuProps is a cached snapshot (only rebuilt on
    // onMenuOpen()/pause/finish), so nothing else refreshes loadControl on a mid-menu mode change.
    //
    // The read is deferred one tick (confirmed via on-device log, 2 rounds): DeviceRideService's
    // own 'mode-changed' listener (devices/ride/service.ts, onCyclingModeChanged()) is what
    // actually applies the change to the live CyclingMode object (adapter.setCyclingMode(...) for
    // a mode-name change, currentMode.setSettings(...) for a same-mode settings change) - but
    // EventEmitter calls listeners in registration order, and DeviceRideService's registers lazily
    // (DeviceRideService.lazyInit(), triggered from ride-start/pairing paths) rather than
    // up front, so it is not guaranteed to run before this listener. Reading getLoadControlProps()
    // synchronously here was observed to always resolve the *previous* mode/settings, one event
    // behind, regardless of which mode/setting actually changed. A macrotask defer runs after the
    // full synchronous emit() call (every listener, including DeviceRideService's synchronous
    // mutation) has completed, independent of registration order.
    protected onDeviceModeChanged(): void {
        setTimeout(() => {
            try {
                if (!this.menuProps)
                    return
                this.menuProps = { ...this.menuProps, loadControl: this.getLoadControlProps() }
                this.updatePageDisplay()
            }
            catch (err: any) {
                this.logError(err, 'onDeviceModeChanged')
            }
        }, 0)
    }

    protected getLastLogTime(): number {
        const logs = this.getActivityRide().getActivity()?.logs
        if (!logs || logs.length === 0)
            return 0
        return logs.at(-1).time ?? 0
    }

    protected getElapsedActivityTime(): number {
        return this.getActivityRide().getActivity()?.time ?? 0
    }

    protected getEmptyWorkoutDisplayProps(): WorkoutRidePageDisplayProps {
        return {
            rideState: 'Error',
            rideType: null as unknown as RideType,
            startOverlayProps: null,
            menuProps: null,
            startGateProps: null,
            title: '',
            graph: { bars: [], ftp: 0, ftpLine: 0, domain: { x: [0, 0], y: [0, 0] } },
            steps: { previous: null, current: null, upcoming: [], hasMore: false },
            dashboard: { text: '', mode: null },
            gestureHint: null,
            loadIncrement: DEFAULT_LOAD_INCREMENT,
            loadButtonMode: 'power'
        }
    }

    // ---- shared internals ----------------------------------------------------------

    protected getPageLogName(): string {
        return this.isRideType('Workout') ? 'WorkoutRide' : 'Rides'
    }

    protected requiresOwnInit(): boolean {
        // RideDisplayService is already fully initialized by RidePage.tsx's
        // getRidePageService().initPage() call before a Workout page can ever mount - redoing it
        // here would race with start() (see openPage()). Video/GPX rides do need it.
        return !this.isRideType('Workout')
    }

    protected getBackgroundPauseRequester(): 'user' | 'device' {
        return this.isRideType('Workout') ? 'device' : 'user'
    }

    protected isRideType(...types: RideType[]): boolean {
        try {
            return types.includes(this.getRideDisplay().getRideType())
        }
        catch {
            return false
        }
    }

    /**
     * Whether this ride's workout surface (dashboard, graph, step/load controls, gesture hints) is
     * live. Distinct from getRideType(): a 'Workout' ride always has one; a 'Video'/'GPX' ride has
     * one only when the rider attached it.
     *
     * Uses WorkoutRideService.inUse() - the same predicate RideDisplayService.forward()/backward()
     * already guard on - rather than a selection read, so it goes false the moment the workout
     * completes or is stopped mid-ride and the ride reverts to a plain route ride.
     *
     * A 'Workout' ride short-circuits to true unconditionally - a workout-only ride is Phase 1,
     * already shipped, and doesn't go through WorkoutRideService.inUse() at all.
     *
     * Public (not protected) - part of IRidePageService, called live by useRideGestures.ts's
     * left/right swipe handler (see that interface method's comment).
     */
    isWorkoutAttached(): boolean {
        try {
            if (this.isRideType('Workout'))
                return true
            if (!this.isRideType('Video', 'GPX', 'World'))
                return false
            return this.getWorkoutRide().inUse()
        }
        catch (err: any) {
            this.logError(err, 'isWorkoutAttached')
            return false
        }
    }

    protected buildPausedMenuProps(): RideMenuProps | WorkoutRideMenuProps {
        const loadControl = this.getLoadControlProps()
        const showRideSettings = !this.isRideType('Workout')
        const videoRemoval = this.buildVideoRemoval()
        const swipeLock = this.buildMenuSwipeLock()
        return this.isWorkoutAttached()
            ? { showResume: true, ...this.getStepFlags(), loadControl, showRideSettings, videoRemoval, swipeLock }
            : { showResume: true, loadControl, showRideSettings, videoRemoval, swipeLock }
    }

    protected buildFinishedMenuProps(): RideMenuProps | WorkoutRideMenuProps {
        const loadControl = this.getLoadControlProps()
        const showRideSettings = !this.isRideType('Workout')
        const videoRemoval = this.buildVideoRemoval()
        const swipeLock = this.buildMenuSwipeLock()
        return this.isWorkoutAttached()
            ? { showResume: false, finished: true, canStepBack: false, canStepForward: false, loadControl, showRideSettings, videoRemoval, swipeLock }
            : { showResume: false, finished: true, loadControl, showRideSettings, videoRemoval, swipeLock }
    }

    /**
     * The ride summary's "removed when you leave" line (RideMenuProps.videoRemoval) - whether this
     * visit downloaded a video just for this ride, and whether the rider already chose to keep it.
     * Undefined whenever there's nothing to say (no visit routes yet, platform unsupported, or
     * nothing pending/kept for any of them).
     */
    protected buildVideoRemoval(): { pending: boolean, kept: boolean } | undefined {
        try {
            const routeIds = this.videoVisit?.routeIds ?? []
            if (!routeIds.length)
                return undefined

            return this.getRouteVideoAvailability().getRideRemovalNotice(routeIds)
        }
        catch (err: any) {
            this.logError(err, 'buildVideoRemoval')
            return undefined
        }
    }

    // gestureHint/loadIncrement/loadButtonMode live here (not in buildWorkoutOverlayProps()'s
    // workout-attached branch, where they used to be computed) because the swipe gesture itself
    // (RidePageService.adjustLoad()/onStepBack()/onStepForward()) already works correctly
    // on a plain, no-workout Video/GPX ride - mobile's gesture-hint overlay and its content
    // (getGestureHintContent(), incyclist-mobile) need these unconditionally too, or a plain ride
    // never gets a hint at all, even though the gesture underneath it is fully functional.
    protected buildBaseDisplayProps() {
        const state = this.getRideDisplay().getState()
        const isStarting = state === 'Idle' || state === 'Starting' || state === 'Error'
        const startOverlayProps = isStarting ? this.withGestureLegend(this.getRideDisplay().getStartOverlayProps()) : null
        const prevRides = this.buildPrevRides()

        return {
            rideState: state,
            rideType: this.getRideDisplay().getRideType(),
            startOverlayProps,
            menuProps: this.withRemoteActions(this.menuProps, prevRides),
            startGateProps: this.startGateProps,
            gestureHint: this.buildGestureHint(startOverlayProps === null),
            stepBurst: this.buildStepBurstProps(),
            loadBurst: this.buildLoadBurstProps(),
            swipeLock: this.buildSwipeLockProps(),
            loadIncrement: this.getLoadIncrement(),
            loadButtonMode: this.getLoadButtonMode(),
            prevRides,
            nearbyRiders: this.nearbyRiders
        }
    }

    /**
     * Built here (not buildWorkoutOverlayProps()) so it's present for every ride type, exactly
     * like gestureHint/loadIncrement/loadButtonMode above. For a route-less Workout ride this
     * naturally resolves to 'hidden': ActivityRideService never populates prevRidesLogs for one
     * (initPrevActivities() is gated on settings.type === 'Route'), so getPrevRidesListDisplay()
     * always returns an empty array there - no separate route-less-workout guard needed.
     */
    protected buildPrevRides(): RidePageDisplayProps['prevRides'] {
        try {
            const rows = this.getActivityRide().getPrevRidesListDisplay(this.prevRidesVisibleRows) ?? []
            if (rows.length === 0)
                return { mode: 'hidden', rows: [], hasMore: false }

            // Every row's `position` is assigned over the FULL sorted field before trimming
            // (ActivityRideService.getPrevRidesListDisplay()) - so the last (highest-position) row
            // exceeding the returned row count is exactly the "field was trimmed" signal, with no
            // second call (and no second 'PrevRides' log line) needed to learn the untrimmed size.
            const hasMore = (rows.at(-1)?.position ?? rows.length) > rows.length

            return {
                mode: this.prevRidesMode,
                rows: rows.map(row => this.mapPrevRidesRow(row)),
                hasMore
            }
        }
        catch (err: any) {
            this.logError(err, 'buildPrevRides')
            return { mode: 'hidden', rows: [], hasMore: false }
        }
    }

    /**
     * RideDisplayService re-emits 'prev-rides-update' on every activity tick once showPrev is on
     * (mirroring ActivityRideService's own ~1s 'prevRides' cadence) - this is the one-time
     * transition out of 'hidden' onto the normal page-update path; it does not fire on every tick
     * thereafter, that would mean a full page re-render at the same cadence <Dynamic> was built
     * specifically to avoid. Row VALUES keep refreshing live afterwards via getPrevRidesRows().
     */
    protected onPrevRidesTick(): void {
        try {
            if (this.prevRidesShown)
                return
            if (this.buildPrevRides().rows.length === 0)
                return
            this.prevRidesShown = true
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onPrevRidesTick')
        }
    }

    /**
     * Live row values for the mobile view's <Dynamic> subscription (getGraphActuals()'s
     * precedent) - called fresh on every 'prev-rides-update' tick, independent of the page-update
     * cycle onPrevRidesTick() above drives. mode/hasMore (rarer, discrete changes) stay on the
     * normal page-update path via buildPrevRides()/buildBaseDisplayProps().
     */
    getPrevRidesRows(): PrevRidesRowProps[] {
        try {
            return this.buildPrevRides()?.rows ?? []
        }
        catch (err: any) {
            this.logError(err, 'getPrevRidesRows')
            return []
        }
    }

    /**
     * "Keep it" on the post-ride video removal notice (RideMenuProps.videoRemoval): the video
     * downloaded for this ride only is kept instead of being removed again once the rider leaves.
     *
     * Delegates to RouteVideoPageActions' own onVideoKeepInstead(routeId) (which in turn calls
     * RouteVideoAvailabilityService.setChoice(routeId, 'keep')) for every route this visit
     * covers - a no-op for any route without a pending "for this ride" entry.
     */
    onVideoKeepInstead(): void {
        try {
            const routeIds = this.videoVisit?.routeIds ?? []
            routeIds.forEach(routeId => this.getRouteVideoPageActions().onVideoKeepInstead(routeId))
            this.updatePageDisplay()
        }
        catch (err: any) {
            this.logError(err, 'onVideoKeepInstead')
        }
    }

    protected mapPrevRidesRow(row: PrevRidesListDisplayProps): PrevRidesRowProps {
        const isCurrent = row.title === 'current'
        const speed = typeof row.speed === 'object' ? row.speed?.value : row.speed
        const distanceGap = typeof row.distanceGap === 'object'
            ? `${row.distanceGap.value}${row.distanceGap.unit}`
            : row.distanceGap

        return {
            position: row.position ?? 0,
            label: isCurrent ? 'You' : row.title,
            timeGap: row.timeGap,
            distanceGap,
            isCurrent,
            avatar: row.avatar,
            speed,
            power: row.power,
            heartrate: row.heartrate,
            lat: row.lat,
            lng: row.lng,
            tsStart: row.tsStart
        }
    }

    /**
     * Subscribes once per ride to the ActiveRidesService observer RouteDisplayService already owns
     * (RouteDisplayService.getActiveRidesObserver(), via prepareActiveRides()). Safe to call on
     * every state-update: no-ops once already subscribed, and simply retries next time if the
     * observer isn't available yet (no active ride, or RouteDisplayService.onStarted() hasn't run
     * yet - both naturally resolve to getActiveRidesObserver() returning undefined, no separate
     * route-hash/route-less-workout guard needed here).
     */
    protected subscribeToNearbyRiders(): void {
        try {
            if (this.nearbyRidersSubscribed)
                return

            const observer = this.getActiveRidesObserver()
            if (!observer)
                return

            observer.on('update', (rows: ActiveRideListDisplayItem[]) => {
                this.nearbyRiders = { rows: (rows ?? []).map(row => this.mapNearbyRiderRow(row)) }
                this.rideObserver?.emit('nearby-riders-update', this.nearbyRiders)
                this.updatePageDisplay()
            })
            this.nearbyRidersSubscribed = true
        }
        catch (err: any) {
            this.logError(err, 'subscribeToNearbyRiders')
        }
    }

    protected mapNearbyRiderRow(row: ActiveRideListDisplayItem): NearbyRiderRowProps {
        // distance/diffDistance/speed are already unit-converted {value,unit} objects
        // (ActiveRidesService.getDistance()/getDistanceDiff()/getSpeed()) - pass them through
        // unchanged, do not unwrap to a bare number (see Correction 2, nearby-riders-mobile-design.md §4).
        return {
            isUser: !!row.isUser,
            isPaused: !!row.isPaused,
            isCoach: !!row.isCoach,
            name: row.name,
            distance: (row.distance as { value: number, unit: string }) ?? { value: 0, unit: '' },
            diffDistance: (row.diffDistance as { value: number, unit: string }) ?? { value: 0, unit: '' },
            power: row.power,
            mpower: row.mpower,
            speed: row.speed as { value: number, unit: string } | undefined,
            avatar: row.avatar as NearbyRiderRowProps['avatar'],
            backgroundColor: row.backgroundColor,
            textColor: row.textColor,
            lat: row.lat,
            lng: row.lng
        }
    }

    /**
     * Bridges to the accessor RouteDisplayService/GpxDisplayService/RLVDisplayService expose for
     * the ActiveRidesService observer they already create in prepareActiveRides() (see
     * RouteDisplayService.getActiveRidesObserver()). getRideDisplay() only returns the ride-type-
     * agnostic RideDisplayService, so this reaches into its current mode service via
     * getRideModeService() - WorkoutDisplayService (route-less Workout rides) doesn't implement the
     * accessor, so the duck-typed call below naturally resolves to undefined there. That's the
     * correct "not eligible" outcome for a route-less ride (it has no route hash to group riders
     * by), so no separate guard is needed here.
     */
    protected getActiveRidesObserver(): IObserver | undefined {
        try {
            const modeService = this.getRideDisplay()?.getRideModeService?.() as
                Partial<{ getActiveRidesObserver(): IObserver | undefined }> | undefined
            return modeService?.getActiveRidesObserver?.()
        }
        catch (err: any) {
            this.logError(err, 'getActiveRidesObserver')
            return undefined
        }
    }

    protected onDisplayStateUpdate(state: CurrentRideState) {
        // a ride that ended by itself must not leave a dialog behind that offers to discard it
        if (this.rideViewRestrictionDialog && state !== 'Started' && state !== 'Active' && state !== 'Paused')
            this.rideViewRestrictionDialog = null

        // The workout observer may only become available once the ride is actually running -
        // (re-)subscribe here in addition to onRideHandlersRegistered's initial attempt.
        this.subscribeToWorkoutObserver()
        // Same reasoning as above, for the ActiveRidesService observer RouteDisplayService.
        // onStarted() creates - it may not exist yet the first time this fires.
        this.subscribeToNearbyRiders()

        switch (state) {
            case 'Started':
                this.latchVideoVisitStarted()
                this.logRideStarted()
                break
            case 'Paused':
                this.closeBursts()
                this.menuProps = this.buildPausedMenuProps()
                break
            case 'Finished':
                this.closeBursts()
                this.menuProps = this.buildFinishedMenuProps()
                this.updatePageDisplay()
                return
            case 'Active':
                this.menuProps = null
                break
        }
        this.updatePageDisplay()
    }

    protected logRideStarted(): void {
        if (this.rideStartLogged)
            return
        this.rideStartLogged = true
        this.logEvent({ message: 'ride started', swipesLocked: this.isSwipeLocked() })
    }

    protected updatePageDisplay() {
        this.getPageObserver()?.emit('page-update')
    }

    protected registerHandlers(observer: IObserver | null | undefined, map: Record<string, any>) {
        if (!observer)
            return
        Object.keys(map).forEach(event => { observer.on(event, map[event]) })
    }

    protected unregisterHandlers(observer: IObserver | null | undefined, map: Record<string, any>) {
        if (!observer)
            return
        Object.keys(map).forEach(event => { observer.off(event, map[event]) })
    }

    protected moveToPreviousPage() {
        this.moveTo('$contentPage')
    }

    protected get rideObserver(): IObserver | null {
        try {
            return this.getRideDisplay()?.getObserver()
        }
        catch (err: any) {
            this.logError(err, 'get rideObserver')
        }
        return null
    }

    @Injectable
    protected getRideDisplay() {
        return useRideDisplay()
    }

    @Injectable
    protected getWorkoutRide() {
        return useWorkoutRide()
    }

    @Injectable
    protected getActivityRide() {
        return useActivityRide()
    }

    @Injectable
    protected getClock() {
        return useClock()
    }

    @Injectable
    protected getUserSettings() {
        return useUserSettings()
    }

    @Injectable
    protected getOnlineStatusMonitoring() {
        return useOnlineStatusMonitoring()
    }

    @Injectable
    protected getDeviceConfiguration() {
        return useDeviceConfiguration()
    }

    @Injectable
    protected getRouteVideoAvailability(): RouteVideoAvailabilityService {
        return useRouteVideoAvailability()
    }

    @Injectable
    protected getRouteVideoPageActions(): RouteVideoPageActions {
        return useRouteVideoPageActions()
    }

    @Injectable
    protected getRouteList(): RouteListService {
        return useRouteList()
    }

}


/**
 * Single factory for the ride page service - RidePageService handles
 * Video/GPX/Workout ride types internally, so this is just the @Singleton-backed accessor, with
 * no ride-type branching or instanceof checks needed at any call site.
 */
export const getRidePageService = (): IRidePageService => {
    return new RidePageService()
}
