import { DeviceData, UpdateRequest } from "incyclist-devices"
import { ExtendedIncyclistCapability, HealthStatus } from "../../devices"
import { ActivityUpdate } from "../../activities/ride/types"
import { Observer } from "../../base/types"
import { RoutePoint } from "../../routes/base/types"
import { Route } from "../../routes/base/model/route"
import { EventEmitter } from "node:events"
import { ActiveRideListAvatar, ActivityDetails, PrevRidesListDisplayProps, ScreenShotInfo } from "../../activities"
import { Workout } from "../../workouts"
import { FreeRideOption } from "../../routes/list/types"
import { MapViewPort, StreetViewEvent, SvFallbackCause } from "../route/types"
import { LatLng } from "../../utils/geo"
import { Unit } from "../../i18n"
import { IObserver } from "../../types"
import type { WorldLoad } from "../world/contract"
import type { RideViewRestriction, RideViewRestrictionNoticeProps } from "../view-restriction/types"

export type RideType = 'Free-Ride' | 'GPX' | 'Video' | 'Workout' | 'World'


export type CurrentRideState = 'Idle' | 'Starting' | 'Started' | 'Active' | 'Paused'| 'Error'  | 'Finished' | 'Closing'
export type CurrentRideDeviceState = 'Starting' | 'Started' | 'Error'
export type CurrentRideViewState = 'Idle'| 'Starting' | 'Started' | 'Error'


export type CurrentRideDeviceInfo = {
    udid: string,
    name: string,
    isControl: boolean,
    status: CurrentRideDeviceState
    stateText?:string
    capabilities:Array<ExtendedIncyclistCapability>
    healthStatus?: HealthStatus
    /** only set when the start overlay v2 is active */
    startState?: StartDeviceState
    /** this device's current start attempt took longer than the slow threshold (v2 only) */
    slow?: boolean
    /** the start of this single device can be retried (v2 only) */
    canRetry?: boolean
    /** the rider can stop waiting for this device (v2 only) */
    canIgnore?: boolean
}

/** Phase of the start overlay */
export type StartPhase = 'devices' | 'content' | 'ready'

/**
 * Display state of a device row in the start overlay. 'failed' = control device, 'not-connected' = sensor,
 * 'reconnecting' = the control device is being restarted automatically after its start failed
 */
export type StartDeviceState = 'starting' | 'reconnecting' | 'uploading' | 'started' | 'not-connected' | 'failed' | 'ignored'

/** Describes the content row (video, map, satellite, street view) of the start overlay */
export type StartContentInfo = {
    kind: 'video' | 'map' | 'satellite' | 'streetview' | 'world'
    label: string
    state: 'waiting' | 'loading' | 'ready' | 'unavailable' | 'failed'
    /** AVI conversion only */
    progress?: { convertPct?: number, convertSeconds?: number }
    /** 3D world only: what the start waits for (phase and progress) */
    worldLoad?: WorldLoad
}

/** Details for the helper line of the 'ready' phase */
export type StartReadyInfo = {
    /** names of sensors that are still starting (not ignored) */
    pendingSensors: string[]
    /** names of sensors that could not be connected (not ignored) */
    notConnectedSensors: string[]
    /** Street View fell back to Map */
    viewFallback: boolean
}

export interface IRideModeServiceDisplayProps {
    dbColumns?: number
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface WorkoutDisplayProps extends IRideModeServiceDisplayProps {}

export interface CurrentPosition extends RoutePoint {
    lap?: number, 
    lapDistance?:number,
    heading?: number
}

export type RouteMarker = {
    lat?:number, 
    lng?:number,
    routeDistance: number,
    avatar:ActiveRideListAvatar
}

export interface NearbyDisplayProps extends OverlayDisplayProps {
    observer: Observer

}

export interface RouteDisplayProps extends IRideModeServiceDisplayProps {
    position: RoutePoint
    markers?: RouteMarker[],
    sideViews: SideViewsShown
    route: Route
    startPos: number,
    endPos: number|undefined,
    realityFactor: number
    nearbyRides: NearbyDisplayProps
    map?: MapOverlayDisplayProps    
    upcomingElevation?: OverlayDisplayProps
    totalElevation?: OverlayDisplayProps
    xScale?: { value:number, unit:Unit}
    yScale?: { value:number, unit:Unit}
}

export interface InfotextDisplayProps {
    routeDistance?: number,
    text?: string,
    timeout?: number,
}

/** Position of a video within a chain of route segments (used for diagnostics) */
export interface VideoSegmentProps {
    routeId?: string
    index: number
    count: number
    hasNext: boolean
}

/**
 * The computer a video is streamed from stopped delivering it during the ride. Present for a short
 * while only; observation only: the ride keeps being recorded and nothing else changes.
 */
export interface VideoSourceLostProps {
    computerName: string
}

export interface VideoDisplayProps  {
    src: any        // TODO
    playback: 'native' | 'converted',
    loop?: boolean,
    hidden?: boolean
    info?: InfotextDisplayProps
    sourceLost?: VideoSourceLostProps
    startTime?: number,
    observer: Observer,
    muted?: boolean
    autoConvert?: boolean,
    segment?: VideoSegmentProps
    onPlaybackUpdate?: (time:number, rate:number,e) => void
    onLoaded?: (bufferedTime: number) => void
    onPlaybackError?: (error:MediaError) => void
    onLoadError?: (error:MediaError) => void
    onStalled?,
    onWaiting?,
    onEnded?: () => void
    onConvertUpdate?: (progress:number) => void

}

export interface RLVDisplayProps extends RouteDisplayProps {
    video?: VideoDisplayProps
    videos?: Array<VideoDisplayProps>
    /** set once per ride, when the video lags behind the rider because of a slow connection. Cleared after being read. */
    slowConnectionNotice?: {ts: number}
}

export interface MapOverlayDisplayProps extends OverlayDisplayProps {
    viewport?: MapViewPort
    viewportOverwrite?: boolean
    center?: LatLng
    bounds?: number[][]
    onViewportChange?: (viewport: MapViewPort) => void
}

export type RideViewType = 'sv' | 'map' | 'sat' | 'world'

export interface GpxDisplayProps extends RouteDisplayProps {
    rideView: RideViewType,
    displayObserver?:IObserver
    /** initial position for the view, until displayObserver takes over */
    displayPosition?: CurrentPosition
    /** lets the view report its load state back to the service (Street View) */
    onDisplayEvent?: (event:StreetViewEvent, data?:any) => void
    /** true once the view may create Street View panoramas (main and side views). */
    svInitAllowed?: boolean
    /** set once, right after an automatic Street View start fallback. Cleared after being read. */
    rideViewNotice?: {cause: SvFallbackCause}
    /** why the ride is limited to the Map for the whole ride (simulated ride without an active personal
     *  key). Always present in the display props, undefined when there is no restriction. */
    rideViewRestriction?: RideViewRestriction
    /** one-time explanation of the restriction. Not consumed by reading - the app reports back when it
     *  was acted on or closed. Always present in the display props, undefined when nothing is to be shown. */
    rideViewRestrictionNotice?: RideViewRestrictionNoticeProps
    /** set every time Street View answers with no imagery at the current position (start or
     *  mid-ride) - never a fallback, just a transient "no coverage here" notice. Cleared after
     *  being read. */
    svCoverageNotice?: {ts: number}
    /** false while there is no imagery at the current position, true once imagery is back */
    svHasCoverage?: boolean
}

export interface RouteOptionDisplayProps { 
    optionsDelay?: number
    optionsId?: string
    onOptionsVisibleChanged: (visible: boolean, reason?: string) => void
    isNearby?: boolean
    distance?: {value:number, unit:Unit}
    turn?: boolean
    /** 'loading': options of the next junction not available yet; 'none': a single way on; 'failed': roads could not be loaded */
    optionsState?: 'loading' | 'ready' | 'none' | 'failed'
}

export interface FreeRideDisplayProps extends GpxDisplayProps {
    options?: FreeRideOption[]
    optionProps?: RouteOptionDisplayProps
}


/** What the start overlay tells about the swipe gestures: the legend of the gestures ('swipes') or the reminder that they are locked ('locked') */
export type GestureLegend = 'swipes' | 'locked'

export interface StartOverlayProps {
    mode: RideType,
    rideState: CurrentRideState,
    devices: Array<CurrentRideDeviceInfo>,
    readyToStart: boolean
    /** the following properties are only provided when the start overlay v2 is active */
    startPhase?: StartPhase
    startSlow?: boolean
    startContent?: StartContentInfo
    startReadyInfo?: StartReadyInfo
    /** provided by the ride page: legend of the swipe gestures, or the reminder that swipes are locked */
    gestureLegend?: GestureLegend
}

export interface OverlayDisplayProps {
    show?: boolean,
    minimized?: boolean
}

export interface PrevRidesDisplayProps extends OverlayDisplayProps{
    list: Array<PrevRidesListDisplayProps>
}

export interface CurrentRideDisplayProps extends IRideModeServiceDisplayProps {
    workout?: Workout,
    route?: Route,
    activity?: ActivityDetails,
    state: CurrentRideState,
    startOverlayProps?:StartOverlayProps,
    prevRides?: PrevRidesDisplayProps
    hideAll?: boolean
    shiftingPinned?: boolean
    /** set once per ride, when the activity could not be saved because the storage is full - the ride goes on, but
     *  the rider should free up space. Cleared after being read. */
    autosaveNotice?: {ts: number}
    /** why the ride was ended by the app (e.g. the 3D world cannot be shown any more); the ride is saved */
    endReason?: string

}

type SideView = 'slope' | 'previous' | 'elevation' | 'sv-right' | 'sv-left' | 'prev-rides' | 'map'

export type  SideViewsShown = Record<SideView,boolean>


export interface IRideModeService<T extends IRideModeServiceDisplayProps = IRideModeServiceDisplayProps> extends EventEmitter{
    init(service: ICurrentRideService)
    start(retry?:boolean): void
    isStartRideCompleted(): boolean
    getDeviceStartSettings()
    getStartOverlayProps()
    /** Describes the content row of the start overlay. Undefined if the ride has no content row (e.g. workout only) */
    getStartContentInfo?(): StartContentInfo|undefined

    pause(): void
    resume(): void
    /** the rider pressed Continue and is riding again (not called when pedalling resumes by itself) */
    onResumedByUser?(): void
    /** the app was sent to the background / is visible again (mobile only) */
    onBackground?(): void
    onForeground?(): void
    /** the rider does not want to see the credits of a 3D world any more */
    hideWorldCredits?(): void
    stop(): Promise<void>
    onRideSettingsChanged(settings:object): void
    getDisplayProperties(props:CurrentRideDisplayProps):T

    onActivityUpdate(activityPos:ActivityUpdate, data):void
    onDeviceData(data:DeviceData,udid:string)
    onStarted(): void
    onStopped(): void
    /** Called the first time the control device(s) become ready to start. No-op by default. */
    onStartDevicesReady(): void
    /** Street View only: switch this ride to Map after the rider presses "Start with Map". */
    startWithMapFallback?(): void

    getScreenshotInfo(fileName:string, time:number):ScreenShotInfo
    sendUpdate(request?:UpdateRequest)
    /** The target power (W) once all requested power changes are processed. Undefined if it is not known */
    getExpectedTargetPower(): number|undefined
    getLogProps():object

    getCurrentRoute():Route
}
export interface ICurrentRideService {
    start(): void;
    startWithMissingSensors(): void;
    startWithMapFallback(): void;
    retryStart(): void;
    retryStartDevice(udid:string): void;
    ignoreStartDevice(udid:string): void;
    pause(requester: 'user' | 'device'): void;
    resume(): void;
    stop(exit: boolean): Promise<void>;
    toggleCyclingMode(): void;
    takeScreenshot(): Promise<void>;
    stopWorkout(): void;
    getDisplayProperties():CurrentRideDisplayProps;
    getObserver(): Observer;
    getRideType(): RideType;
    getState(): CurrentRideState;
    onRouteUpdated(route:Route): void
    isSimulated():boolean
}

