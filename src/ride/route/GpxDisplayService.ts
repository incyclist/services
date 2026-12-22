import { getBindings } from "../../api";
import { GoogleMapsService, useGoogleMaps } from "../../apps";
import { useAppState } from "../../appstate";
import { Injectable } from "../../base/decorators";
import { Observer } from "../../base/types";
import { getHeading } from "../../routes";
import { Route } from "../../routes/base/model/route";
import { useRideSettingsDisplay } from "../../settings/display";
import { RoutePoint } from "../../types";
import { CurrentPosition, CurrentRideDisplayProps, GpxDisplayProps, RideViewType, RouteDisplayProps, StartContentInfo } from "../base";
import { useRideViewRestriction } from "../view-restriction/service";
import { RouteDisplayService } from "./RouteDisplayService";
import { describeWorldError } from "../world/errors"
import { WorldController, WorldViewProps, WorldEvent, WorldLoad, pickTier, tiersOf } from "../world";
import { WorldTier } from "../../routes/base/api/types";
import { ActivityUpdate, CurrentActivityData } from "../../activities/ride/types";
import { SatelliteViewEvent, StreetViewEvent, SvFallbackCause, SvViewState } from "./types";

const SV_UPDATE_FREQ = 3000
const SV_MIN_READY = 1500
const SV_MIN_DELAY = 1000

/**
 * Maximum time the start overlay waits for Street View to resolve before falling back to Map
 * for this ride. Measured from release (see `release()`), not from page init. Overridable via
 * the `SV_START_TIMEOUT` user setting.
 */
const SV_START_TIMEOUT = 15000

/**
 * Anti-flicker window: the Street View row/heading only switch to "loading" once this much
 * time has passed since release with no resolution yet, so a fast load never shows a changed
 * heading at all. Overridable via the `SV_PHASE_DELAY` user setting.
 */
const SV_PHASE_DELAY = 400

/**
 * Time since release after which the Street View row switches to "Still loading ..." and the
 * "Start with Map" button appears. Overridable via the `SV_SLOW_THRESHOLD` user setting.
 */
const SV_SLOW_THRESHOLD = 5000

/**
 * How long an automatic (non-user) fallback keeps the amber "Unavailable - using Map" row
 * visible before the overlay is allowed to close, so the switch away from Street View isn't a
 * surprise. Overridable via the `SV_FALLBACK_HOLD` user setting.
 */
const SV_FALLBACK_HOLD = 1500

/**
 * Maximum time the start overlay waits for the Satellite View component to report 'Loaded'
 * before the ride is started anyway. Mirrors SV_START_TIMEOUT - see its comment for the
 * rationale. Overridable via the `SAT_START_TIMEOUT` user setting.
 */
const SAT_START_TIMEOUT = 15000
// preparing the scenery takes ~15 s on a good computer; the overlay says after 20 s that it takes longer
const WORLD_START_TIMEOUT = 90000
/** credits are shown this long after the ride has started */
const WORLD_ATTRIBUTION_DELAY = 5000

/**
 * Service for managing GPX-based route ride display with multiple view modes.
 *
 * Extends RouteDisplayService to add support for Street View, Satellite View, and
 * traditional Map views during route rides. This service manages:
 * - Street View with dynamic position updates and heading synchronization
 * - Satellite View for geographic visualization
 * - Map View as a fallback for mobile devices
 * - View-specific display properties and event handling
 * - Dynamic update frequency optimization for Street View based on performance
 *
 * Intelligently switches between view modes based on user preferences and device
 * capabilities (e.g., uses Map view on mobile devices). Includes sophisticated
 * Street View update throttling to respect API rate limits and improve performance.
 *
 * Street View panorama creation is deferred until the control device is ready to start -
 * see `release()`. The front-end only obeys `svInitAllowed`; this service owns when a
 * panorama may exist and what start phase the ride is in.
 */
export class GpxDisplayService extends RouteDisplayService {

    protected mapLoaded:boolean = false
    /** progress of the world while the ride starts */
    protected worldLoad: WorldLoad | undefined
    protected worldAttributionTimer: ReturnType<typeof setTimeout> | undefined
    protected mapError:string
    protected svObserver: Observer;
    protected mapObserver: Observer;
    protected svPosition: {lat:number, lng:number, heading:number}
    protected tsPrevSVUpdate: number
    protected tsLastSVEvent: number
    protected tsPositionUpdateConfirmed: number
    protected tsLastPovChanged: number
    protected povTimeout: NodeJS.Timeout
    protected updateDurations: Array<number> = []

    /** set once the start overlay stopped waiting for the Satellite View 'Loaded' event */
    protected satStartTimedOut: boolean = false
    protected satStartTimeout: NodeJS.Timeout

    // virtual world (3D) view
    protected worldObserver: Observer
    protected worldController: WorldController
    /** why the world cannot be shown. There is no fallback: the error is shown instead of the view */
    protected worldError: { code: string, message?: string }
    protected worldStartTimeout: NodeJS.Timeout
    protected riderSpeed: number = 0
    /** warning for the rider, read (and cleared) by getWorldViewProps() */
    protected worldNotice: { text: string, ts: number }
    protected tsWorldNotice: number = 0

    // --- Street View start sub-state machine ---

    protected tsInit: number
    /**
     * True for the rest of this ride once Street View becomes the active view - unlike
     * `getRideView()`, this is never flipped by a fallback, so `isStartRideCompleted()` and
     * `getStartOverlayProps()` can keep honouring the Street View state machine (including the
     * `SV_FALLBACK_HOLD`) even after `rideViewOverride` has switched the rendered view to Map.
     */
    protected svFlowActive: boolean = false
    /** current Street View start-phase state, only meaningful while svFlowActive */
    protected svViewState: SvViewState = 'waiting'
    /** monotonic: once true, a Street View panorama may exist for the rest of this page's life */
    protected svReleased: boolean = false
    protected tsSvReleased: number
    protected svInitTrigger: 'control-ready' | 'start-completed' | 'mid-ride' | 'eager'
    /** true once the rider actually saw the "loading"/"slow" phase (for the svPhaseVisible KPI) */
    protected svPhaseWasVisible: boolean = false
    protected svFallbackCause: SvFallbackCause
    /** this-ride-only override, never written back to preferences.rideView - see getRideView() */
    protected rideViewOverride: 'map'
    /** set once, right after an automatic fallback; read (and cleared) by getDisplayProperties() */
    protected rideViewNotice: {cause: SvFallbackCause}
    /** set on every no-coverage answer (start or mid-ride); read (and cleared) by getDisplayProperties() */
    protected svCoverageNotice: {ts: number}
    /** false while the current position has no imagery, true once imagery is shown again */
    protected svHasCoverage: boolean

    /**
     * Whether the ride view restriction (simulated ride without an active personal key) has been
     * evaluated for this ride. It can only be evaluated in start(): isSimulated() is still false
     * during init(), and start() is called again on retries.
     */
    protected restrictionEvaluated: boolean = false

    protected svPhaseDelayTimeout: NodeJS.Timeout
    protected svSlowTimeout: NodeJS.Timeout
    protected svStartTimeout: NodeJS.Timeout
    protected svFallbackHoldTimeout: NodeJS.Timeout



    constructor() {
        super()

    }

    protected initView() {
        try {
            this.tsInit = this.now()
            this.restrictionEvaluated = false

            const rideView = this.getRideView()
            if ( rideView==='sv') {
                this.svFlowActive = true

                const updateFreq = this.getDefaultUpdateFrequency();
                const minimalPause = this.getMinimalPause()
                const bestFreq = this.getBestCaseUpdateFrequency()
                this.logEvent({message:'init streetview', updateFreq, minimalPause, bestFreq})

                if (this.hasEagerInitKillSwitch())
                    this.release('eager')
            }
            else if ( rideView==='sat') {
                if (this.waitsForSatelliteView())
                    this.armSatelliteViewStartTimeout()
            }
            else if ( rideView==='world') {
                this.startWorld()
                this.armWorldStartTimeout()
            }


        }
        /* istanbul ignore catch */
        catch(err) {
            this.logError(err,'initView')
        }
    }


    /**
     * Gets Street View display properties for the current ride position.
     *
     * Provides Street View-specific configuration including position, heading, and
     * event callbacks. Manages side view panels (left/right views) and respects the
     * user's hideAll preference. Position updates are throttled to respect Street View
     * API rate limits (minimum 3 second intervals).
     *
     * @param rideProps - Current ride display properties with hideAll flag
     * @returns Street View configuration with position, observer, and event handlers
     */
    getStreetViewProps(rideProps: CurrentRideDisplayProps) {

        const sideViewsSupported = this.isSideViewsSupported()

        const sideViews = {
            enabled: sideViewsSupported,
            hide: rideProps.hideAll,
            left: sideViewsSupported && this.getUserSettings().get('preferences.sideViews.sv-left',false),
            right: sideViewsSupported && this.getUserSettings().get('preferences.sideViews.sv-right',false),
            
        }

        const props:any =  {
            onDisplayEvent: this.onStreetViewEvent.bind(this),

            // only hands out the live observer once released - a panorama that never resolves
            // must still get position updates, otherwise it would be stuck frozen after a
            // timeout fallback
            displayObserver: this.svReleased  ? this.getStreetViewObserver() : undefined,
            // always a real position, never (0,0) and never nulled out once the ride is
            // running: the view can become active for the first time well after the ride has
            // started (map/satellite -> Street View mid-ride), and it needs a real coordinate
            // to create its panorama from at that point too, not just at ride start
            displayPosition: this.position,
            sideViews
        }

        if ( this.isMobile()) {
            // The native Street View component needs a concrete start position (including a
            // heading) so it can load the first panorama while the start overlay is still
            // shown. `this.position` honours the ride's start offset - the route's first
            // point, which the mobile view used before, does not.
            props.displayPosition = this.getInitialStreetViewPosition()
        }

        return props
    }

    /**
     * Starts the ride and decides, once per ride, whether the ride view is restricted to the Map
     * (see RideViewRestrictionService). This is the earliest point where isSimulated() is known.
     */
    start(): void {
        super.start()
        this.startViewRestriction()
    }

    protected startViewRestriction() {
        if (this.restrictionEvaluated)
            return
        this.restrictionEvaluated = true

        try {
            const restriction = this.getRideViewRestriction()
            // Changes of the notice reach the UI through the ride display service (state-update at
            // start, overlay-update after the rider acted on it), so nothing is subscribed here.
            restriction.beginRide({
                simulated: this.service?.isSimulated()===true,
                preferredView: this.getRideSettingsDisplay().getRideView()
            })
        }
        /* istanbul ignore catch */
        catch(err) {
            this.logError(err,'startViewRestriction')
        }
    }

    protected endViewRestriction() {
        try {
            this.getRideViewRestriction().endRide()
        }
        /* istanbul ignore catch */
        catch(err) {
            this.logError(err,'endViewRestriction')
        }
    }

    /**
     * Log properties for the Google Maps usage analysis: is the ride running on the rider's own
     * Maps API key (otherwise Incyclist's key is used)
     */
    protected getMapsLogProps(): object {
        try {
            return { personalMapsKey: this.getGoogleMaps().hasActivePersonalApiKey() }
        }
        /* istanbul ignore catch */
        catch(err) {
            this.logError(err,'getMapsLogProps')
            return {}
        }
    }

    isSideViewsSupported():boolean {
        return this.getGoogleMaps().hasPersonalApiKey() 
            || this.getGoogleMaps().hasDevelopmentApiKey()

    }

    /**
     * Start position for the native Street View component, enriched with the heading the
     * rider will be facing. Returns undefined while no position has been determined yet -
     * the mobile component must not be given a (0,0) fallback, which would request a
     * panorama in the middle of the Atlantic.
     */
    protected getInitialStreetViewPosition() {
        return this.enrichWithHeading(this.position, 'getInitialStreetViewPosition')
    }

    /** Current position enriched with heading, for the satellite camera to rotate with. */
    protected getSatelliteViewPosition() {
        return this.enrichWithHeading(this.position, 'getSatelliteViewPosition')
    }

    /**
     * Adds `heading` to a position if it is not already present, computed from the rider's
     * progress along the route. Returns undefined while no position has been determined yet -
     * the mobile component must not be given a (0,0) fallback, which would request/render
     * imagery in the middle of the Atlantic.
     */
    protected enrichWithHeading(position: CurrentPosition|undefined, logContext: string) {
        if (!position)
            return undefined
        if (position.heading !== undefined)
            return position

        try {
            return {...position, heading: getHeading(this.getOriginalRoute(), position)}
        }
        catch (err) {
            this.logError(err, logContext)
            return position
        }
    }

    /**
     * True when the start overlay has to wait for the Street View component to report
     * 'Loaded'. This is the case on both mobile and desktop.
     */
    protected waitsForStreetView(): boolean {
        return this.getRideView() === 'sv'
    }

    /**
     * True when the start overlay has to wait for the Satellite View component to report
     * 'Loaded'. Mirrors waitsForStreetView() - see its comment for the rationale.
     */
    protected waitsForSatelliteView(): boolean {
        return this.getRideView() === 'sat'
    }

    /**
     * Gets Satellite View display properties for the current ride position.
     *
     * Provides satellite/aerial imagery view of the route with the current position
     * marked. Satellite View allows users to see the actual terrain and surroundings
     * of the route they are riding on.
     *
     * @returns Satellite View configuration with position and event handlers
     */
    getSatelliteViewProps() {
        return {
            onDisplayEvent: this.onSatelliteViewEvent.bind(this),
            displayPosition: this.getSatelliteViewPosition()
        }
    }

    /**
     * Gets Map View display properties for the current ride position.
     *
     * Provides a traditional 2D map view of the route with the current position marked.
     * This is the default view on mobile devices and serves as a fallback when other
     * views are unavailable.
     *
     * @returns Map View configuration with position and event handlers
     */
    getMapViewProps() {
        return {
            onDisplayEvent: this.onMapViewEvent.bind(this),
            showMap:false,
            displayPosition: this.position
        }
    }



    /**
     * Gets start overlay properties showing the view type and loading status.
     *
     * Displays information about the currently loading map/view during ride start,
     * including the view type name and load status. Helps users understand what view
     * is being loaded and if there are any errors.
     *
     * For Street View, also exposes `viewState`/`viewFallbackCause`, the only signal
     * `StartRideOverlay` uses to render the Street View-specific header/row/button.
     * `mapStateError` is never set for Street View any more, so a Street View start can no
     * longer reach the Cancel-only map-error dead end.
     *
     * @returns Start overlay properties with map type and state information
     */
    getStartOverlayProps() {

        // checked first, and independent of getRideView(): a Street View fallback switches
        // getRideView() to 'map' (so the ride actually renders Map), but the overlay must keep
        // reporting the Street View row/state - including through the SV_FALLBACK_HOLD - rather
        // than falling into the generic (instant-complete) map branch below.
        // getRideView() is evaluated first because it may abandon a Street View flow that a
        // simulated ride made obsolete.
        const rideView = this.getRideView()

        if (this.svFlowActive) {
            const resolved = this.svViewState==='loaded' || this.svViewState==='unavailable'
            return {
                mapType: 'Street View',
                mapState: resolved ? 'Loaded' : 'Loading',
                viewState: this.svViewState,
                viewFallbackCause: this.svViewState==='unavailable' ? this.svFallbackCause : undefined
            }
        }

        if (rideView === 'map' || (this.isMobile() && !this.waitsForStreetView() && !this.waitsForSatelliteView())) {
            return {
                mapType: this.getRideViewName(),
                mapState: 'Loaded'
            }
        }

        return {
            mapType: this.getRideViewName(),
            mapState: this.mapLoaded ? 'Loaded' : 'Loading',
            mapStateError: this.mapError
        }
    }

    /**
     * Describes the content row of the start overlay (Street View, Satellite View or Map).
     *
     * @returns the kind, label and load state of the view that the ride waits for
     */
    getStartContentInfo(): StartContentInfo {
        const props = this.getStartOverlayProps() as {mapType:string, mapState:string, mapStateError?:string, viewState?:SvViewState}
        const label = props.mapType
        const kind = this.getContentKind()

        if (kind==='streetview') {
            const map: Record<SvViewState,StartContentInfo['state']> = {
                waiting:'waiting', loading:'loading', slow:'loading', loaded:'ready', unavailable:'unavailable'
            }
            return { kind, label, state: map[props.viewState] ?? 'loading' }
        }

        if (kind==='world') {
            const state: StartContentInfo['state'] = this.worldError ? 'failed' : (this.isStartRideCompleted() ? 'ready' : 'loading')
            const load = this.worldLoad
            return { kind, label: '3D World', state,
                ...(load && state==='loading' ? { progress: { worldPhase: load.phase, worldPercent: load.percent, worldSlow: load.slow } } : {}) }
        }

        if (props.mapStateError)
            return { kind, label, state:'failed' }

        return { kind, label, state: this.isStartRideCompleted() ? 'ready' : 'loading' }
    }

    protected getContentKind(): StartContentInfo['kind'] {
        if (this.isWorldRide())
            return 'world'
        if (this.svFlowActive)
            return 'streetview'
        const rideView = this.getRideView()
        if (rideView==='sat')
            return 'satellite'
        return 'map'
    }

    /**
     * Checks if the ride start process has completed.
     *
     * Returns true when the map/view is fully loaded and ready. For map view on mobile,
     * this completes immediately. For Street View, waits for the view to resolve (loaded, or
     * fallen back to Map after `SV_FALLBACK_HOLD`). For Satellite View, waits for load or the
     * satellite timeout.
     *
     * @returns True if the view is loaded and ready, false if still loading
     */
    isStartRideCompleted(): boolean {
        // evaluated first: it may abandon a Street View flow that a simulated ride made obsolete
        const rideView = this.getRideView()

        // see getStartOverlayProps() for why this is checked ahead of the rideView
        if (this.svFlowActive) {
            return this.mapLoaded
        }

        if (rideView==='map' || (this.isMobile() && !this.waitsForStreetView() && !this.waitsForSatelliteView())) {
            this.mapLoaded = true
            return true;
        }

        // Satellite View: never block the rider indefinitely on a satellite image that may
        // never resolve.
        if (this.satStartTimedOut)
            return true

        return this.mapLoaded
    }



    /**
     * Gets complete display properties for the GPX ride with the selected view mode.
     *
     * Extends the parent RouteDisplayService properties by adding view-specific settings
     * for Street View, Satellite View, or Map View based on user preferences and device
     * capabilities. Combines all necessary display data for rendering the GPX ride UI.
     *
     * @param props - Current ride display properties controlling visibility and layout
     * @returns Complete GPX display properties including selected view mode and view-specific props
     */
    getDisplayProperties(props:CurrentRideDisplayProps):GpxDisplayProps {
        let routeProps:RouteDisplayProps = super.getDisplayProperties(props)
        const rideView = this.getRideView() as RideViewType

        if (rideView==='sv') {
            routeProps = {...routeProps, ...this.getStreetViewProps(props)}
        }
        else if (rideView==='sat') {
            routeProps = {...routeProps, ...this.getSatelliteViewProps()}
        }
        else if (rideView==='world') {
            routeProps = {...routeProps, ...this.getWorldViewProps()}
        }
        else {
            routeProps = {...routeProps, ...this.getMapViewProps()}
        }

        // read-once: the page renders it and the next call reports nothing new
        const rideViewNotice = this.rideViewNotice
        delete this.rideViewNotice
        const svCoverageNotice = this.svCoverageNotice
        delete this.svCoverageNotice
        const svHasCoverage = this.svHasCoverage

        // both keys are always present (undefined when not applicable), because the apps merge
        // the props into their state and would otherwise keep a stale value
        const restriction = this.getRideViewRestriction()
        const rideViewRestriction = restriction.getActiveRestriction()
        const rideViewRestrictionNotice = restriction.getNotice()

        return {
           rideView ,
           svInitAllowed: rideView==='sv' && this.svReleased,
           rideViewNotice,
           rideViewRestriction,
           rideViewRestrictionNotice,
           svCoverageNotice,
           svHasCoverage,
           ...routeProps
        }
    }

    /**
     * The ride view actually in effect. Every read of the ride view within this service must go
     * through here rather than `getRideSettingsDisplay().getRideView()` directly, so that a
     * Street View fallback is honoured everywhere - including side views - without ever
     * rewriting the user's `preferences.rideView`.
     */
    protected getRideView() {

        if (this.isWorldRide())
            return 'world'

        if (this.getRideViewRestriction().getActiveRestriction()) {
            this.rideViewOverride = 'map'
            this.abandonStreetViewFlow()
        }

        return this.rideViewOverride ?? this.getRideSettingsDisplay().getRideView()
    }

    /**
     * Called once the ride view has been switched to Map for a reason other than Street View
     * itself failing (simulated ride without personal API key). A Street View start that has
     * not resolved yet will then never resolve - no panorama is requested for a ride that is
     * rendering Map - so it must not keep gating `isStartRideCompleted()` until its own start
     * timeout runs out. Street View fallbacks (`fallbackToMap()`) resolve the state machine
     * first and are therefore left alone.
     */
    protected abandonStreetViewFlow() {
        if (!this.svFlowActive || this.svViewState==='loaded' || this.svViewState==='unavailable')
            return

        this.clearStreetViewPhaseTimers()
        this.svFlowActive = false
        this.emit('state-update')
    }

    /**
     * Clears a this-ride-only Street View fallback once the rider deliberately picks a ride
     * view in ride settings, on top of the inherited handling (reality-factor updates). Also
     * releases Street View immediately if the rider switches to it mid-ride and it was never
     * released during start (e.g. the ride started on Map/Satellite) - otherwise the view would
     * stay gated forever and never create a panorama.
     */
    onRideSettingsChanged(settings:{rideView?:string} = {}): void {
        super.onRideSettingsChanged(settings)

        // the restriction holds for the whole ride: picking a view must neither lift the Map
        // override nor start a Street View flow that getRideView() would abandon right away
        if (this.getRideViewRestriction().getActiveRestriction())
            return

        if (this.rideViewOverride && settings?.rideView) {
            delete this.rideViewOverride
        }

        if (settings?.rideView==='sv' && !this.svReleased) {
            this.svFlowActive = true
            this.release('mid-ride')
        }
    }

    protected getRideViewName( ):string {

        const rideView = this.getRideView()
        const map = {
            map: 'Map',
            sv: 'Street View',
            sat: 'Satellite View',
            world: '3D World'
        }
        return map?.[rideView]??rideView

    }

    protected onSatelliteViewEvent(state:SatelliteViewEvent,error?:string) {
        if (state==='Loaded') {
            this.mapLoaded = true
            this.clearSatelliteViewStartTimeout()
        }
        else if (state==='Error') {
            this.mapError = error
            this.logEvent({message:'sat view error', error:this.mapError})
        }
        this.emit('state-update')

    }
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    protected onMapViewEvent(state:SatelliteViewEvent,_error?:string) {
        if (state==='Loaded') {
            this.mapLoaded = true
        }
        this.emit('state-update')

    }

    protected onStreetViewEvent(event:StreetViewEvent,data:any) {

        if (event==='Loaded') {
            // 'Loaded' means Google confirmed the status is OK - not just that the panorama
            // object was constructed.
            this.setSvHasCoverage(true)
            this.mapLoaded = true
            this.resolveStreetViewStart('loaded')
            this.tsLastSVEvent = this.now()
        }
        else if (event==='NoPanorama') {
            this.onNoPanorama(data)
        }
        else if (event==='Error') {
            this.onStreetViewError(data)
        }
        else if ( event==='pano_changed') {
            this.onPanoChanged(data)
        }
        else if ( event==='pov_changed') {
            this.onPovChanged()
        }
        else if ( event==='status_changed' || event==='position_changed') {
            this.tsLastSVEvent = this.now()
        }

    }

    /**
     * No coverage at a position is a legitimate answer, not a failure - the first point on a
     * route is routinely outside Street View's coverage. It never blocks the start and never
     * falls back to Map, at start or mid-ride - the rider just gets a transient "no imagery
     * here" notice. Genuine failures (Maps API errors, a start that never gets any status) still
     * go through the 'Error' event and the start timeout fallback respectively.
     */
    protected onNoPanorama(status:string) {
        this.logEvent({message:'street view position update error', error:'NoPanorama'})
        if (this.svViewState!=='loaded' && this.svViewState!=='unavailable') {
            this.mapLoaded = true
            this.resolveStreetViewStart('no-imagery')
        }
        this.reportNoCoverage(status)
    }

    protected onStreetViewError(error:string) {
        this.mapError = error
        this.emit('state-update')
        this.logEvent({message:'street view position update error', error:this.mapError})
        this.clearPovTimeout()

        if (this.svViewState!=='loaded' && this.svViewState!=='unavailable')
            this.fallbackToMap('maps-api')
    }

    protected onPanoChanged(panorama:string) {
        this.logEvent({message:'street view panorama changed', panorama})
        this.tsLastSVEvent = this.now()
        this.setSvHasCoverage(true)

        // Mobile has no 'pov_changed' equivalent, so the round-trip measurement that feeds the
        // adaptive update delay is taken from the panorama change instead. Without this,
        // updateDurations never fills on mobile and getStreetViewUpdateDelay() stays pinned at
        // the default frequency no matter how slow the device actually is.
        if (this.isMobile())
            this.recordUpdateDuration()
    }

    protected onPovChanged() {
        if (!this.tsLastPovChanged) {
            this.tsLastPovChanged = this.now()
            return
        }

        this.tsLastPovChanged = this.now()
        this.tsLastSVEvent = this.now()

        this.clearPovTimeout()
        this.povTimeout = setTimeout(() => {
            this.povTimeout = undefined
            this.recordUpdateDuration()
        }, 100)
    }

    protected clearPovTimeout() {
        if (this.povTimeout) {
            clearTimeout(this.povTimeout)
            this.povTimeout = undefined
        }
    }

    /**
     * Records how long the last position update took to be acknowledged by the Street View
     * component. The samples drive getStreetViewUpdateDelay()'s adaptive back-off, so that
     * slow devices are not sent position updates faster than they can render them.
     */
    protected recordUpdateDuration() {
        if (!this.tsPrevSVUpdate)
            return

        const duration = this.now()-this.tsPrevSVUpdate
        if (duration<=250)
            return

        if (this.updateDurations.length==10) {
            this.updateDurations.shift()
        }
        this.updateDurations.push(duration)
        this.logEvent({message:'street view position update confirmed', duration})
    }

    // --- Street View start sub-state machine ---

    /**
     * Releases Street View panorama creation. Monotonic: once released, `svInitAllowed` stays
     * true for the rest of this page's life, including across Retry and across a later switch
     * away from and back to Street View.
     */
    protected release(trigger: 'control-ready' | 'start-completed' | 'mid-ride' | 'eager') {
        if (this.svReleased)
            return

        this.svReleased = true
        this.svInitTrigger = trigger
        this.tsSvReleased = this.now()

        const svInitDelay = this.tsSvReleased - (this.tsInit ?? this.tsSvReleased)
        this.logEvent({message:'streetview init released', svInitTrigger:trigger, svInitDelay})

        this.armStreetViewPhaseTimers()
        this.emit('state-update')
    }

    protected armStreetViewPhaseTimers() {
        this.clearStreetViewPhaseTimers()

        const phaseDelay = this.getStreetViewPhaseDelay()
        this.svPhaseDelayTimeout = setTimeout(()=>{
            this.svPhaseDelayTimeout = undefined
            if (this.svViewState==='waiting') {
                this.svViewState = 'loading'
                this.svPhaseWasVisible = true
                this.emit('state-update')
            }
        }, phaseDelay)

        const slowThreshold = this.getStreetViewSlowThreshold()
        this.svSlowTimeout = setTimeout(()=>{
            this.svSlowTimeout = undefined
            if (this.svViewState==='waiting' || this.svViewState==='loading') {
                this.svViewState = 'slow'
                this.svPhaseWasVisible = true
                this.emit('state-update')
            }
        }, slowThreshold)

        const timeout = this.getStreetViewStartTimeout()
        this.svStartTimeout = setTimeout(()=>{
            this.svStartTimeout = undefined
            if (this.svViewState!=='loaded' && this.svViewState!=='unavailable') {
                this.logEvent({message:'street view start timeout', timeout, svInitTrigger:this.svInitTrigger})
                this.fallbackToMap('timeout')
            }
        }, timeout)
    }

    protected clearStreetViewPhaseTimers() {
        if (this.svPhaseDelayTimeout) {
            clearTimeout(this.svPhaseDelayTimeout)
            this.svPhaseDelayTimeout = undefined
        }
        if (this.svSlowTimeout) {
            clearTimeout(this.svSlowTimeout)
            this.svSlowTimeout = undefined
        }
        if (this.svStartTimeout) {
            clearTimeout(this.svStartTimeout)
            this.svStartTimeout = undefined
        }
    }

    /** Street View resolved OK ('loaded') or with no imagery at this point ('no-imagery'). */
    protected resolveStreetViewStart(svStartResult: 'loaded' | 'no-imagery') {
        if (this.svViewState==='loaded' || this.svViewState==='unavailable')
            return

        this.clearStreetViewPhaseTimers()
        this.svViewState = 'loaded'

        this.logEvent({message:'streetview start resolved', svStartResult, elapsed:this.getSvElapsed(), svPhaseVisible:this.svPhaseWasVisible})
        this.emit('state-update')
    }

    protected setSvHasCoverage(value: boolean) {
        if (this.svHasCoverage===value)
            return
        this.svHasCoverage = value
        this.emit('state-update')
    }

    /**
     * A coverage gap ('NoPanorama') is not a failure - the rider just gets a transient notice,
     * at start or mid-ride, and Street View keeps running. Fires every time, unlike
     * `rideViewNotice` (once per ride): the rider can ride through several gaps on one route.
     */
    protected reportNoCoverage(status?: string) {
        this.setSvHasCoverage(false)
        this.svCoverageNotice = {ts: Date.now()}
        this.logEvent({message:'streetview no coverage', status})
        this.emit('state-update')
    }

    /**
     * Street View is never a reason not to ride: any problem after release falls back to Map
     * for this ride only, never into the Cancel-only map-error dead end.
     */
    protected fallbackToMap(cause: SvFallbackCause) {
        if (this.svViewState==='loaded' || this.svViewState==='unavailable')
            return

        this.clearStreetViewPhaseTimers()
        this.svViewState = 'unavailable'
        this.svFallbackCause = cause
        this.rideViewOverride = 'map'

        const svStartResult = cause==='maps-api' ? 'maps-api' : cause
        this.logEvent({message:'streetview start resolved', svStartResult, elapsed:this.getSvElapsed(), svPhaseVisible:this.svPhaseWasVisible})

        if (cause==='user') {
            // the rider explicitly chose Start with Map - no hold, no in-ride notice
            this.mapLoaded = true
            this.emit('state-update')
            return
        }

        this.rideViewNotice = {cause}
        this.emit('state-update') // paints the amber row immediately

        this.svFallbackHoldTimeout = setTimeout(()=>{
            this.svFallbackHoldTimeout = undefined
            this.mapLoaded = true
            this.emit('state-update')
        }, this.getStreetViewFallbackHold())
    }

    protected getSvElapsed() {
        return this.now() - (this.tsSvReleased ?? this.tsInit ?? this.now())
    }

    /**
     * Lets the rider skip a slow/failing Street View start, called via
     * `RideDisplayService.startWithMapFallback()`.
     */
    startWithMapFallback() {
        this.fallbackToMap('user')
    }

    protected hasEagerInitKillSwitch(): boolean {
        try {
            return this.getAppState().hasFeature('SV_EAGER_INIT')
        }
        catch {
            return false
        }
    }

    protected getStreetViewPhaseDelay() {
        return this.getNumSetting('SV_PHASE_DELAY') ?? SV_PHASE_DELAY
    }

    protected getStreetViewSlowThreshold() {
        return this.getNumSetting('SV_SLOW_THRESHOLD') ?? SV_SLOW_THRESHOLD
    }

    protected getStreetViewFallbackHold() {
        return this.getNumSetting('SV_FALLBACK_HOLD') ?? SV_FALLBACK_HOLD
    }

    protected getStreetViewStartTimeout() {
        return this.getNumSetting('SV_START_TIMEOUT') ?? SV_START_TIMEOUT
    }

    /**
     * Called by `RideDisplayService.checkStartStatus()` the first time the control device(s)
     * become ready to start. Sensors never delay this.
     */
    onStartDevicesReady(): void {
        if (this.getRideView()==='sv' && !this.svReleased)
            this.release('control-ready')
    }

    protected armSatelliteViewStartTimeout() {
        this.clearSatelliteViewStartTimeout()

        const timeout = this.getSatelliteViewStartTimeout()
        this.satStartTimeout = setTimeout( ()=>{
            this.satStartTimeout = undefined
            if (this.mapLoaded)
                return

            this.satStartTimedOut = true
            this.logEvent({message:'satellite view start timeout', timeout})
            // re-trigger the start check, which now no longer waits for the view
            this.emit('state-update')
        }, timeout)
    }

    protected clearSatelliteViewStartTimeout() {
        if (this.satStartTimeout) {
            clearTimeout(this.satStartTimeout)
            this.satStartTimeout = undefined
        }
    }

    protected getSatelliteViewStartTimeout() {
        return this.getNumSetting('SAT_START_TIMEOUT') ?? SAT_START_TIMEOUT
    }

    onStarted(): void {
        // Safety net: if the user forced the start (Start/Ignore) before Street View was
        // released, release now so the view can still finish loading in the background.
        if (this.getRideView()==='sv' && !this.svReleased)
            this.release('start-completed')

        this.clearSatelliteViewStartTimeout()
        this.clearWorldStartTimeout()
        this.getRideViewRestriction().onRideStarted()
        super.onStarted()
    }

    async stop(): Promise<void> {
        this.endViewRestriction()
        this.clearStreetViewPhaseTimers()
        this.clearSatelliteViewStartTimeout()
        if (this.svFallbackHoldTimeout) {
            clearTimeout(this.svFallbackHoldTimeout)
            this.svFallbackHoldTimeout = undefined
        }
        this.clearWorldStartTimeout()
        if (this.worldAttributionTimer) {
            clearTimeout(this.worldAttributionTimer)
            this.worldAttributionTimer = undefined
        }
        this.worldController?.dispose()
        this.worldController = undefined
        return super.stop()
    }

    // ---- virtual world (3D) view ----

    /** the toggle is on and the route has a world */
    protected isWorldRide(): boolean {
        try {
            const route = this.route
            if (!route?.description?.hasWorld || !route?.details?.world)
                return false
            return !!this.getAppState().hasFeature('VIRTUAL_WORLDS')
        }
        catch {
            return false
        }
    }

    protected getWorldObserver() {
        this.worldObserver = this.worldObserver ?? new Observer()
        return this.worldObserver
    }

    /** how far ahead of the start position the content must be there before the ride starts (m) */
    protected getWorldStartAhead(): number | undefined {
        const v = Number(this.getUserSettings().get('ride.world.startAhead', undefined))
        return Number.isFinite(v) && v > 0 ? v : undefined
    }

    protected getWorldWantedTier(): WorldTier {
        return this.getUserSettings().get('ride.world.quality', 'high') as WorldTier
    }

    /** tier before the package is read: the one asked for, or the closest one the description lists */
    protected pickWorldTier(): WorldTier {
        try {
            return pickTier(tiersOf(this.route.details.world.tiers), this.getWorldWantedTier())
        }
        catch {
            return this.getWorldWantedTier()
        }
    }

    /** creates the controller that reads the package and plans the loading; it drives the view through the observer */
    protected startWorld() {
        if (this.worldController)
            return
        const route = this.route
        const world = route.details.world
        const quality = this.getWorldWantedTier()

        this.worldController = new WorldController({
            world,
            routeId: route.description.id,
            routeHash: route.details.routeHash ?? route.description.routeHash,
            wantedTier: quality,
            qualitySetting: quality,
            start: this.position?.routeDistance ?? this.startSettings?.startPos ?? 0,
            startAhead: this.getWorldStartAhead(),
            emit: (cmd) => this.getWorldObserver().emit('command', cmd),
            onProgress: (load) => {
                this.worldLoad = load
                this.emit('state-update')
            },
            onReady: () => {
                this.mapLoaded = true
                this.clearWorldStartTimeout()
                this.scheduleWorldAttribution()
                this.emit('state-update')
            },
            onError: (code, message) => this.setWorldError(code, message),
            onWarning: (text, data) => this.warnWorld(text, data),
            logEvent: (event) => this.logEvent(event as any)
        })
        this.worldController.prepare()
    }

    getWorldViewProps() {
        const world = this.route.details.world
        const worldProps: WorldViewProps = {
            id: world.id,
            build: world.build,
            formatVersion: world.formatVersion,
            baseUrl: world.baseUrl,
            tier: this.worldController?.tier ?? this.pickWorldTier(),
            attribution: world.attribution,
            showStats: this.getUserSettings().get('ride.world.stats', false) === true,
            governor: this.getUserSettings().get('ride.world.governor', true) !== false,
            // while starting, the start overlay reports the error; the view only gets errors of a running ride
            error: this.mapLoaded ? this.worldError : undefined
        }
        const worldNotice = this.worldNotice
        delete this.worldNotice
        return {
            world: worldProps,
            worldNotice,
            displayObserver: this.getWorldObserver(),
            displayPosition: this.position,
            onDisplayEvent: this.onWorldViewEvent.bind(this)
        }
    }

    /** events of the view (see world/contract.ts) */
    protected onWorldViewEvent(type: string, data?: any) {
        try {
            this.worldController?.onEvent({ ...data, type } as WorldEvent)
        }
        /* istanbul ignore catch */
        catch (err) {
            this.logError(err, 'onWorldViewEvent')
        }
    }

    /** a warning on the ride page (not more often than every 10 s) */
    /** the credits of the world are shown once, shortly after the ride has started (they are always in the route details) */
    protected scheduleWorldAttribution() {
        const credits = this.route?.details?.world?.attribution
        if (!credits?.length || this.worldAttributionTimer)
            return
        this.worldAttributionTimer = setTimeout(() => {
            this.worldAttributionTimer = undefined
            this.worldNotice = { text: credits.join(' · '), ts: this.now() }
            this.emit('state-update')
        }, WORLD_ATTRIBUTION_DELAY)
    }

    protected warnWorld(text: string, data?: any) {
        if (this.msSince(this.tsWorldNotice) < 10000)
            return
        this.tsWorldNotice = this.now()
        this.worldNotice = { text, ts: this.now() }
        this.logEvent({ message: 'world warning', routeId: this.route?.description?.id, worldId: this.route?.details?.world?.id, routeDistance: Math.round(data?.routeDistance ?? 0) })
        this.emit('state-update')
    }

    /** no fallback: the error is shown in the world view. The start is released, so that the rider sees it. */
    protected setWorldError(code: string, message?: string) {
        if (this.worldError)
            return
        const text = describeWorldError(code, message)
        this.worldError = { code, message: text }
        this.clearWorldStartTimeout()
        if (this.mapLoaded) {
            // riding already: the view shows the error and the ride goes on
        }
        else {
            // still starting: the ride does not start. The start overlay shows 'Start failed' with the reason and Cancel
            this.mapError = text
        }
        this.logEvent({ message: 'world error', routeId: this.route?.description?.id, worldId: this.route?.details?.world?.id, reason: code, error: message })
        this.emit('state-update')
    }

    protected armWorldStartTimeout() {
        this.clearWorldStartTimeout()
        const timeout = this.getNumSetting('WORLD_START_TIMEOUT') ?? WORLD_START_TIMEOUT
        this.worldStartTimeout = setTimeout(() => {
            this.worldStartTimeout = undefined
            if (!this.mapLoaded)
                this.setWorldError('start-timeout', 'the world did not get ready in time')
        }, timeout)
    }

    protected clearWorldStartTimeout() {
        if (this.worldStartTimeout) {
            clearTimeout(this.worldStartTimeout)
            this.worldStartTimeout = undefined
        }
    }

    pause(): void {
        super.pause()
        this.worldController?.setPaused(true)
    }

    resume(): void {
        super.resume()
        this.worldController?.setPaused(false)
    }

    onActivityUpdate(activityPos:ActivityUpdate, data:CurrentActivityData):void {
        this.riderSpeed = (data?.speed ?? 0) / 3.6
        super.onActivityUpdate(activityPos, data)
    }

    protected getStreetViewObserver () {
        this.svObserver = this.svObserver??new Observer()
        return this.svObserver
    }

    protected getStreetViewUpdateDelay() {
        const prefDelay = this.getUserSettings().getValue('preferences.sv.updateDelay',this.getDefaultUpdateFrequency())
        if (this.updateDurations.length>=10) {
            const avgDuration = this.updateDurations.reduce((a,b)=>a+b,0)/this.updateDurations.length
            let suggested = prefDelay
            if (avgDuration>800 && avgDuration<=1200)
                suggested = prefDelay+avgDuration
            else if (avgDuration>1200)
                suggested = SV_UPDATE_FREQ + avgDuration*1.5

            return Math.max(prefDelay, suggested)
        }
        return prefDelay
    }

    protected onPositionUpdate( state:{route:Route, position:RoutePoint}) {


        const {route,position} = state??{}

        const rideView = this.getRideView()

        if (rideView==='world') {
            if (position?.routeDistance !== undefined)
                this.worldController?.onRiderUpdate(position.routeDistance, this.riderSpeed)
        }
        else if (rideView==='sv') {
            const sincePrev = this.msSince(this.tsPrevSVUpdate)
            if (sincePrev>this.getStreetViewUpdateDelay()-25) {

                if (this.povTimeout) {
                    clearTimeout(this.povTimeout)
                    this.povTimeout = undefined
                }

                const freq = this.tsPrevSVUpdate ? sincePrev : undefined
                const {lat,lng,routeDistance} = position
                const heading = getHeading(route,position )
                this.getStreetViewObserver()?.emit('position-update',{lat,lng,heading})
                this.logEvent({message:'street view position update', lat,lng, routeDistance, heading, timeSinceLastUpdate:freq, timeSinceLastEvent:this.now()-this.tsLastSVEvent})
                this.tsPrevSVUpdate = this.now()
                delete this.tsPositionUpdateConfirmed
                delete this.tsLastSVEvent
                delete this.tsLastPovChanged
            }
        }

    }

    protected getDefaultUpdateFrequency() {
        return this.getNumSetting('SV_UPDATE_FREQ') ?? SV_UPDATE_FREQ
    }

    protected getMinimalPause() {
        return this.getNumSetting('SV_MIN_READY') ?? SV_MIN_READY
    }

    protected getBestCaseUpdateFrequency() {
        return this.getNumSetting('SV_MIN_DELAY') ?? SV_MIN_DELAY
    }

    protected getNumSetting(key:string):number|undefined {
        try {
            const ret = this.getUserSettings().get(key,undefined)
            if (!ret)
                return
            const val = Number(ret)
            if (Number.isNaN(val)) {
                this.logEvent({message:'invalid setting', key,ret})
                return
            }
            return val

        }
        catch {
            // intentionally empty
        }
    }

    protected isMobile() {
        return this.getBindings().appInfo?.getChannel()==='mobile'
    }

    protected isIOS():boolean {
        return this.getBindings().appInfo?.getOS().platform==='ios'
    }


    /* istanbul ignore next */
    @Injectable
    protected getGoogleMaps():GoogleMapsService {
        return useGoogleMaps()
    }

    /* istanbul ignore next */
    @Injectable
    protected getBindings() {
        return getBindings()
    }

    @Injectable
    protected getRideSettingsDisplay() {
        return useRideSettingsDisplay()
    }

    @Injectable
    protected getRideViewRestriction() {
        return useRideViewRestriction()
    }

    @Injectable
    protected getAppState() {
        return useAppState()
    }


}
