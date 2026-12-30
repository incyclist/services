import { IPageService } from "../../base/pages"
import { Route } from "../../routes/base/model/route"
import { IObserver, RideType } from "../../types"
import { CurrentPosition, CurrentRideState, GPXStartOverlayProps, RideViewType, StartOverlayProps, StreetViewEvent, SvFallbackCause, VideoDisplayProps, VideoStartOverlayProps } from "../types"
import type { LoadButtonMode, PowerAdjustmentResult, WorkoutPositionSnapshot } from "../../workouts/ride/types"
import type { WorkoutGraphPlanBar } from "../../workouts/base/graph/types"
import type { Avatar } from "../../avatars"
import type { WorldViewProps } from "../world/contract"
import type { ActiveRideListAvatar } from "../../activities"
import type { RideViewNoticeActionId, RideViewRestriction, RideViewRestrictionDialogProps, RideViewRestrictionNoticeProps } from "../view-restriction/types"


export interface StartGateProps {
    title: string
    body: string
}

// Small/big two-tier magnitude labels for the menu's Load/Gear row (mirrors the swipe gesture's
// own small=up/down vs big=left/right split, matching WorkoutDisplayProperties['loadButtons']'s
// key names for a workout ride's real FTP/range-aware values).
export interface LoadControlButtonLabels {
    inc1: string
    dec1: string
    inc5: string
    dec5: string
}

export interface RideMenuProps {
    showResume?: boolean    // true = Resume button, false = Pause button
    finished?:boolean       // true = Activity is completed (finished)

    // Workout-only - present on a Workout ride's menu. Folded in here as optional (rather than a
    // separate WorkoutRideMenuProps branch) so RideMenuProps alone already covers every ride type -
    // see WorkoutRideMenuProps below for a variant that guarantees them.
    canStepBack?: boolean
    canStepForward?: boolean

    // Resolved menu-item state for the Load/Gear row - mobile must render this as-is, not branch
    // on LoadButtonMode itself (services drives *what*, mobile drives *how* - workspace
    // CLAUDE.md). `visible:false` (loadButtonMode==='hidden') means the row must not be rendered
    // at all; `label`/`buttons` are only meaningful when `visible` is true. Governed purely by
    // cycling mode (getLoadButtonMode()), NOT by whether a workout is attached - a plain route
    // ride in ERG mode still needs Load buttons, a plain SIM ride with virtual shifting still
    // needs Gear buttons, exactly like a workout ride does. Always populated whenever menuProps
    // itself is.
    loadControl?: { visible: boolean, label?: 'Load' | 'Gear', buttons?: LoadControlButtonLabels }

    // Whether the "Ride Settings" (Ride View / Street View selector) tile applies - true for any
    // ride with a route (GPX/Video, workout-attached or not), false for a route-less Workout-only
    // ride, which has no view to select. Always populated whenever menuProps is.
    showRideSettings?: boolean

    // Set only when this ride's video was downloaded just for this ride and is therefore due to
    // be removed again when the rider leaves. `kept` flips to true once the rider chose to keep
    // it instead. Absent means there is nothing to say - the normal case, and always the case on
    // platforms without the fileAccess binding.
    videoRemoval?: { pending: boolean, kept: boolean }

    // State of the "lock swipes" toggle row. Always populated whenever menuProps itself is, except on
    // a TV, which has no swipes to lock.
    swipeLock?: { locked: boolean }

    // Additional entries, to be shown in this order. Only on a TV: what can be tapped on the ride
    // screen elsewhere can't be reached with a remote. To be reported with onMenuAction().
    actions?: RideMenuAction[]
}

export type RideMenuActionId = 'toggle-corner-widget' | 'toggle-prev-rides' | 'stop-workout'

export interface RideMenuAction {
    id: RideMenuActionId
    label: string
    /** can't be undone: to be shown last and apart from the other entries */
    final?: boolean
}

/** Where a change of the swipe lock was requested: the Ride Menu toggle or the two-finger hold gesture */
export type SwipeLockSource = 'menu' | 'gesture'

/** The burst of workout step swipes that is currently open (see RidePageService.onUndoStepBurst()) */
export interface StepBurstProps {
    /** text for the toast, e.g. "Skipped 2 steps" or "Last step - tap Stop to finish" */
    label: string
    /** net number of steps skipped within the burst: positive forward, negative back */
    netSteps: number
    /** true if the UNDO button is to be shown */
    canUndo: boolean
}

/** The burst of load swipes (ride without workout) that is currently open (see RidePageService.onUndoLoadBurst()) */
export interface LoadBurstProps {
    /** text for the toast, e.g. "+10 W" or "Gear +2" */
    label: string
    canUndo: boolean
}

/** Internal bookkeeping of RidePageService for the open burst of step swipes */
export interface StepBurstState {
    /** position before the first swipe of the burst. Undefined if the burst so far consists of refused swipes only */
    snapshot?: WorkoutPositionSnapshot
    netSteps: number
    /** number of swipes that moved the workout */
    swipes: number
    /** true if the last swipe was refused (last step) */
    refused: boolean
    startedAt: number
    lastSwipeAt: number
    timer?: ReturnType<typeof setTimeout>
}

/** Internal bookkeeping of RidePageService for the open burst of load swipes */
export interface LoadBurstState {
    loadType: 'targetPower' | 'gear'
    /** net change within the burst (Watt for targetPower, gears for gear) */
    delta: number
    startedAt: number
    timer?: ReturnType<typeof setTimeout>
}

/** State of the swipe lock, for the lock chip */
export interface SwipeLockProps {
    locked: boolean
    /** what the locked state holds, e.g. "Gear 12" or "180 W". Omitted in a workout (the graph shows it) */
    chipDetail?: string
}

// Base -- common to all ride types. Workout-only fields (graph/steps/dashboard/title/gestureHint/
// loadIncrement) are folded in here as optional, rather than kept on a separate
// WorkoutRidePageDisplayProps branch - so this one shape already covers every ride type, and
// AnyRidePageDisplayProps below no longer needs a dedicated Workout variant.
export interface RidePageDisplayProps {
    rideState:         CurrentRideState
    rideType:          RideType
    startOverlayProps: StartOverlayProps | GPXStartOverlayProps | VideoStartOverlayProps | null
    menuProps:         RideMenuProps | null
    route?:            Route
    startGateProps:    StartGateProps | null
    /** set once per ride, when the activity could not be saved because the storage is full. Cleared after being read. */
    autosaveNotice?:   { ts: number }

    graph?:            WorkoutGraphPlan
    steps?:            WorkoutUpcomingSteps
    dashboard?:        WorkoutDashboardLine
    title?:            string
    gestureHint?:       WorkoutGestureHint | null
    loadIncrement?:    number

    // Burst of step swipes (workout) / load swipes (ride without workout) that can still be undone.
    // null or undefined: no burst is open. Closed automatically 4s after the last swipe.
    stepBurst?:        StepBurstProps | null
    loadBurst?:        LoadBurstProps | null
    // persisted (preferences.ride.swipesLocked) lock for the swipe gestures. Absent on a TV
    swipeLock?:        SwipeLockProps

    // Always true for a 'Workout' ride; for 'Video'/'GPX' it is the combo flag the ride screen and
    // the Wave-3 overlay-arrangement hook branch on. Absent/false = render exactly as today.
    workoutAttached?:  boolean
    // needs it too. WorkoutRidePageDisplayProps keeps narrowing it to required.
    loadButtonMode?:   LoadButtonMode
    // which of the competing corner widgets (elevation graph, workout info) a ride currently
    // shows. Populated whenever there's more than one candidate to toggle between
    // (RidePageService.getCornerWidget()); undefined when there's nothing to toggle (default
    // 'workout' once populated). previous-rides is NOT part of this cycle - see prevRides
    // below, it renders as its own always-visible-when-eligible panel instead.
    cornerWidget?:     'elevation' | 'workout'

    // Built by RidePageService from ActivityRideService.getPrevRidesListDisplay() - see
    // PrevRidesRowProps below for row shape. 'hidden' when showPrev is off, there are no eligible
    // previous rides, or this is a route-less Workout ride (falls out naturally - a route-less
    // workout never has eligible previous rides to begin with).
    prevRides?: {
        mode:    'hidden' | 'condensed' | 'list'
        rows:    PrevRidesRowProps[]        // empty for 'hidden'
        hasMore: boolean                    // true when the eligible field was trimmed to fit rows
    }

    // Built by RidePageService from the ActiveRidesService observer RouteDisplayService already
    // owns (RouteDisplayService.getActiveRidesObserver()) - see NearbyRiderRowProps below for row
    // shape. Absent whenever there's no active ride to group by (no route hash - including a
    // route-less Workout ride - or the ride hasn't started the subscription yet); no separate
    // 'hidden' mode, unlike prevRides - ActiveRidesService already sorts/caps server-side, so an
    // empty/absent nearbyRiders is simply "nothing to show", not a distinct display state.
    nearbyRiders?: {
        rows: NearbyRiderRowProps[]
    }
}

// One shape, both platforms. RidePageService always populates every field it has
// (avatar/speed/power/heartrate included) regardless of tablet/phone tier; the mobile view
// decides which fields to actually render for the current tier.
export interface PrevRidesRowProps {
    position:     number
    label:        string              // phone: short date or "You". Tablet: full name/date (view formats further)
    timeGap:      string              // "+0:08", "-1:24", ...
    distanceGap?: string              // tablet only
    isCurrent:    boolean
    avatar?:      Avatar              // tablet only
    speed?:       number              // tablet only
    power?:       number              // tablet only
    heartrate?:   number              // tablet only
    // Live position, for map markers — undefined whenever the source
    // log entry didn't carry a position (e.g. before the rider started pedaling).
    lat?:         number
    lng?:         number
    // Stable per-rider key across ticks, for a map marker's React key/identity. Same source field
    // desktop's PastActivityLogEntry already carries.
    tsStart?:     number
}

// Mirrors web-ui's RiderInfo fields (ActiveRideListDisplayItem, services/src/activities/
// active-rides/types.ts) - deliberately NOT PrevRidesRowProps' shape. One row shape for both
// tablet and phone tiers - unlike PrevRidesRowProps, no tier-conditional fields here; every field
// renders in every tier, regardless of phone/tablet.
// distance/diffDistance/speed arrive already converted to the user's display preference (km/mi,
// km/h/mph) by ActiveRidesService.getDistance()/getDistanceDiff()/getSpeed() - {value,unit} carries
// that unit through unchanged instead of being unwrapped to a bare number (see Correction 2,
// nearby-riders-mobile-design.md §4). power/mpower stay plain numbers - confirmed NOT unit-converted.
export interface NearbyRiderRowProps {
    isUser:       boolean
    isPaused:     boolean
    isCoach:      boolean
    name:         string
    distance:     { value: number, unit: string }
    diffDistance: { value: number, unit: string }  // gap to current user - web's "time/distance gap" column
    power?:       number
    mpower?:      number          // avg/normalized power, mirrors web
    speed?:       { value: number, unit: string }
    avatar:       ActiveRideListAvatar   // shirt/helmet/gender - same shape FreeMap's marker avatar uses
    backgroundColor?: string
    textColor?:       string
    // Live position, for map markers (session 3.1's buildNearbyRiderMarkers()) - undefined
    // whenever the source ActiveRideListDisplayItem didn't carry a position.
    lat?:         number
    lng?:         number
}

// Video ride -- extends base with video-specific props
export interface VideoRidePageDisplayProps extends RidePageDisplayProps {
    video?:   VideoDisplayProps        // single video
    videos?:  VideoDisplayProps[]      // next-video chain (all loaded, hidden except active)
    /** set once per ride, when the video lags behind the rider because of a slow connection. Cleared after being read. */
    slowConnectionNotice?: { ts: number }
}

// Free-Ride -- to be defined when those pages are built
// interface  extends RidePageDisplayProps { ... }
// interface FreeRidePageDisplayProps extends RidePageDisplayProps { ... }

export interface GPXRidePageDisplayProps extends RidePageDisplayProps {
    rideView?:   RideViewType
    displayObserver?:IObserver
    /** initial position for the view, until displayObserver takes over */
    displayPosition?: CurrentPosition
    /** lets the view report its load state back to the service (Street View) */
    onDisplayEvent?: (event:StreetViewEvent, data?:any) => void
    /** true once the native Street View component may create a panorama. */
    svInitAllowed?: boolean
    /** set once, right after an automatic Street View start fallback. Cleared after being read. */
    rideViewNotice?: {cause: SvFallbackCause}
    /** set every time Street View answers with no imagery at the current position (start or
     *  mid-ride). Cleared after being read. */
    svCoverageNotice?: {ts: number}
    /** false while there is no imagery at the current position, true once imagery is back */
    svHasCoverage?: boolean
    /** why the ride is limited to the Map (simulated ride without an active personal key) */
    rideViewRestriction?: RideViewRestriction
    /** explanation of that restriction. Only present once nothing else (start overlay, gesture hint)
     *  is competing for attention, and not consumed by reading - report back through
     *  onRideViewNoticeAction() / onRideViewNoticeClosed(). */
    rideViewRestrictionNotice?: RideViewRestrictionNoticeProps
    /** content of the dialog that explains the restriction, null while it is closed */
    rideViewRestrictionDialog?: RideViewRestrictionDialogProps | null
    /** 3D world ride (rideView `world`): what the world view shows */
    world?: WorldViewProps
    /** one-time notice of the world view (credits, warnings). Cleared after being read. */
    worldNotice?: { text: string, ts: number }
}

// Union for consumers that need to handle all ride types. RidePageDisplayProps itself already
// covers a Workout ride (its workout-only fields are optional there) - Video/GPX get their own
// dedicated variants since they add required-shape fields RidePageDisplayProps doesn't carry.
export type AnyRidePageDisplayProps =
    | VideoRidePageDisplayProps
    | GPXRidePageDisplayProps
    | RidePageDisplayProps           // GPX/Workout/fallback/future types

interface RidePageCallbacks {
    onMenuOpen    (): void
    onMenuClose   (): void

    onPause       ():void
    onResume      ():void

    onRetryStart  ():void
    onIgnoreStart ():void
    /** start overlay v2: restart a single device while the ride is starting */
    onRetryStartDevice(udid:string):void
    /** start overlay v2: stop waiting for a single sensor (this ride only) */
    onIgnoreStartDevice(udid:string):void
    onCancelStart ():void
    /** Street View only: the rider skips a slow/failing Street View start. */
    onStartWithMap():void

    // Video/GPX ride callbacks
    onEndRide     ():void
    onRefreshSecrets(): void
    onContinueAnyway(): void

    // Simulated ride without personal Maps key: the ride view is limited to the Map
    onRideViewNoticeAction(id: RideViewNoticeActionId): void
    onRideViewNoticeClosed(): void
    /** opens the explanation dialog (e.g. from the link below the ride view selector) */
    onOpenRideViewRestrictionDialog(): void
    onCloseRideViewRestrictionDialog(): void
    onRideViewReminderChanged(enabled: boolean): void
    /** deletes the simulated ride and continues with the Pairing screen for the same ride */
    onDiscardSimulatedRide(): Promise<void>

    // Workout ride callbacks
    onStop        (): void

    // "Stop Workout, keep riding"  - Video/GPX+workout combo only;
    // detaches the workout, the ride itself keeps going. Distinct from onStop() above.
    onStopWorkout (): void

    onStepBack    (): void
    onStepForward (): void
    /** restores the workout position from before the currently open burst of step swipes */
    onUndoStepBurst(): void
    /** reverts the load change of the currently open burst of load swipes (ride without workout) */
    onUndoLoadBurst(): void
    /** toggles the swipe lock (persisted). `source` is only used for analytics */
    onToggleSwipeLock(source: SwipeLockSource): void
    onIncreaseLoad(): void
    onDecreaseLoad(): void
    onSetLoadIncrement(value: number): void
    onGestureHintDismissed(props: { dontShowAgain: boolean }): void

    onToggleCornerWidget(): void
    /** the rider chose one of the additional entries of the Ride Menu (RideMenuProps.actions) */
    onMenuAction(id: RideMenuActionId): void

    // Phone-only previous-rides panel's own collapse/expand chevron - independent of
    // cornerWidget/elevation/workout, which stay visible regardless (repo-owner review
    // 2026-08-25). No-op on tablet (its own prevRides list has no collapse/expand UI - always
    // shown when eligible).
    onExpandPrevRides?():   void
    onCollapsePrevRides?(): void
}

// Single merged interface, implemented in full by the single RidePageService
// class (src/ride/page/service.ts), which handles Video/GPX/Workout ride types internally - so
// getRidePageService() callers never need an instanceof check or cast.
export interface IRidePageService extends RidePageCallbacks, IPageService{
    initPage(): Promise<RideType|undefined>
    // Overrides IPageService's parameterless openPage() - RidePageService.openPage() accepts an
    // optional simulate flag (Video/GPX/Workout callers pass this through from their own props),
    // which the interface never declared even before the single-class merge (mobile previously
    // typed its refs against the concrete RidePageService class, which masked the gap).
    openPage(simulate?: boolean): IObserver
    getRideObserver(): IObserver|null
    getPageDisplayProps(): AnyRidePageDisplayProps
    getRideType(): RideType

    getGraphActuals(): WorkoutGraphActuals
    adjustLoad(deltaPct: number): PowerAdjustmentResult | undefined
    // callers (useRideGestures.ts's swipe handler, a future menu/settings
    // surface) must call this fresh at gesture/tap time - cycling mode can change mid-ride - rather
    // than caching a value read from getPageDisplayProps().loadButtonMode.
    getLoadButtonMode(): LoadButtonMode
    // True for a Workout ride, or a Video/GPX ride with a workout attached - useRideGestures.ts's
    // left/right swipe handler needs this fresh at gesture time (mirrors getLoadButtonMode() above)
    // to decide whether "step back/forward" is actually going to do anything, rather than showing
    // that feedback toast on a plain ride where it would be a silent, misleading no-op.
    isWorkoutAttached(): boolean

    // How many prevRides rows actually fit - screen geometry the service has no visibility into,
    // so the mobile view (tablet ear / phone corner-slot/panel) reports it here whenever the
    // relevant geometry changes.
    setPrevRidesVisibleRows(n: number): void
    // Companion setter to setPrevRidesVisibleRows() - the phone-vs-tablet / expanded-vs-not tier
    // decision, kept separate from the geometry report above. Lets the view set the
    // tier-appropriate mode directly on mount (both tiers currently default to 'list' - see
    // PrevRidesCornerPanel.tsx's own defaultExpanded for the phone panel's independent
    // collapse/expand state) without going through the chevron's onExpandPrevRides()/
    // onCollapsePrevRides() callbacks.
    setPrevRidesMode(mode: 'condensed' | 'list'): void
    // Live row values, called fresh on every tick (mirrors getGraphActuals()'s <Dynamic>
    // precedent) - independent of the page-update cycle prevRides.rows on RidePageDisplayProps
    // rides on, so the mobile view can refresh row content without a full page re-render.
    getPrevRidesRows(): PrevRidesRowProps[]

    // "Keep it" on the post-ride removal notice (RideMenuProps.videoRemoval): the video that was
    // downloaded for this ride only is kept instead of being removed again.
    onVideoKeepInstead(): void
}

// ---- Workout-specific display types 

// ---- graph -------------------------------------------------------------------

// x is ALWAYS "seconds of elapsed activity time", never distance - the plan bars (built from
// the CURRENT workout) and the recorded telemetry share this one axis.
export interface WorkoutGraphPoint {
    x: number   // elapsed activity time (s)
    y: number   // value - Watts for power, bpm for heartrate
}

export interface WorkoutGraphPlan {
    bars: WorkoutGraphPlanBar[]         // whole CURRENT workout, zone-colored, absolute Watts
    ftp: number                         // FTP the bars were resolved with (for the FTP reference line)
    ftpLine: number                     // W value of the FTP reference line (= ftp)
    domain: {
        x: [number, number]             // [0, maxX] - NOT [0, plannedDuration]; grows on skip-back/overrun
        y: [number, number]
    }
}

export interface WorkoutGraphActuals {
    power: WorkoutGraphPoint[]          // recorded power over the ridden span (grey filled area)
    heartrate: WorkoutGraphPoint[]      // recorded HR over the ridden span (line); may be empty
    position: number                    // current elapsed activity time (s) - marker x & plan/actual split
}

// ---- upcoming steps ------------------------------------------------------------

export interface WorkoutStepDisplay {
    label: string                       // full target description, Zwift-style - see getStepTargetText
                                         // (e.g. "260W", "260W at 100-120HR", "100-120 rpm", "Ramp 200-260W", "free")
    targetPower: number | null          // W at current FTP; null for a free-ride (no-limit) step
    duration: number                    // step duration (s)
    remaining: number | null            // s left in step - non-null ONLY for the current step
    isCurrent: boolean
}

export interface WorkoutUpcomingSteps {
    // Built from the FLATTENED, repeat-expanded step sequence (getFlattenedSteps) - a repeated
    // segment contributes one entry per repetition here, not one entry for the whole segment.
    previous: WorkoutStepDisplay | null  // the step immediately before `current`; null if this is the first step
    current: WorkoutStepDisplay | null   // the in-progress step (null before start / after completion)
    upcoming: WorkoutStepDisplay[]       // next 2-3 steps, plan order, empty near the end
    hasMore: boolean                     // true if flattened steps exist beyond `upcoming`'s last entry -
                                          // lets the UI distinguish "more to come" from "this is the end"
}

// ---- dashboard shoutout line ----------------------------------------------------

export interface WorkoutDashboardLine {
    // Fully composed, e.g. "260W at 100-120HR for 5min - VO2 max (3/5)" (getStepTargetText's
    // target description + getStepDuration's duration, then the step title/rep count). No
    // separate numeric power/duration/remaining fields - those are already shown live by
    // WorkoutStepsList's current-step row; 
    text: string
    mode: string | null                 // cycling-mode toggle text ('ERG'|'SIM') or null when not toggleable
}

// ---- menu ----------------------------------------------------------------------

// RideMenuProps (above) already carries canStepBack/canStepForward as optional, folded in as
// part of the RidePageService/WorkoutRidePageService merge - this alias just
// narrows them back to required for callers that specifically know they're dealing with a
// workout ride's menu.
export type WorkoutRideMenuProps = RideMenuProps & {
    canStepBack: boolean      // = WorkoutDisplayProperties.canShowBackward
    canStepForward: boolean   // = WorkoutDisplayProperties.canShowForward
    loadControl: { visible: boolean, label?: 'Load' | 'Gear', buttons?: LoadControlButtonLabels }
    showRideSettings: boolean
}

// ---- gesture discoverability overlay ----------------------------------------------

export interface RideControlsHintItem {
    symbol: string
    label: string
    description: string
}

export interface RideControlsHintContent {
    message: string
    legendIntro: string
    legend: RideControlsHintItem[]
}

export interface WorkoutGestureHint {
    visible: boolean
    /** what the keys of the remote do. Only on a TV, elsewhere the app explains its own gestures */
    remoteControls?: RideControlsHintContent
}

// ---- page display props ---------------------------------------------------------

// RidePageDisplayProps (above) already carries these fields as optional, folded in as part of
// the RidePageService/WorkoutRidePageService merge  - this alias just narrows
// them back to required for callers that specifically know they're dealing with a workout ride's
// display props (RidePageService.getWorkoutRideDisplayProps(), mobile's WorkoutRidePage/View).
export type WorkoutRidePageDisplayProps = RidePageDisplayProps & {
    menuProps:   WorkoutRideMenuProps | null
    graph:       WorkoutGraphPlan          // planned (low-frequency) series only; actuals via getGraphActuals()
    steps:       WorkoutUpcomingSteps      // compact upcoming-steps panel (WorkoutStepsList)
    dashboard:   WorkoutDashboardLine      // target/actual shoutout for RideDashboard's tablet 2nd line
    title:       string                    // step/segment/repeat title (from WorkoutRide dashboard props)
    // First-ride education overlay (WorkoutGestureHintOverlay). null = hidden. Non-null only when
    // the start/pairing overlay has fully cleared AND elapsed ride time is 0 AND cadence is 0 (no
    // pedaling has happened yet) AND the persisted `hints.workoutRideGestures` flag isn't set.
    // Computed entirely here - the mobile component must not independently inspect ride/activity
    // data to decide its own visibility.
    gestureHint: WorkoutGestureHint | null
    // Current `preferences.workouts.loadIncrement` setting (%) - the same key the swipe gesture
    // and the menu's Increase/Decrease Load buttons  already read via
    // their own DEFAULT_LOAD_INCREMENT-driven callbacks. Exposed here so WorkoutSettingsDialog
    // can display/edit the live value without a second settings key.
    loadIncrement: number
    // What a load-adjust action currently does - see
    // IRidePageService.getLoadButtonMode(), the live version of this callers must re-check
    // at gesture/tap time rather than caching. Mirrored here for UI that only re-renders on a
    // getPageDisplayProps() refresh (e.g. a future settings/menu surface).
    loadButtonMode: LoadButtonMode
}
