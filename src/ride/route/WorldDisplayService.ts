import type { FeatureToggle } from '../../appstate/types'
import { worldsAllowed } from '../world/enabled'
import { Observer } from '../../base/types'
import { ActivityUpdate, CurrentActivityData } from '../../activities/ride/types'
import { Route } from '../../routes/base/model/route'
import { WorldTier } from '../../routes/base/api/types'
import { RoutePoint } from '../../routes/base/types'
import { CurrentPosition, CurrentRideDisplayProps, GpxDisplayProps, StartContentInfo } from '../base'
import { describeWorldError } from '../world/errors'
import { WorldController, WorldEvent, WorldLoad, WorldViewProps } from '../world'
import { FollowRouteDisplayService } from './FollowRouteDisplayService'

/** the ride does not start if the world is not ready after this time (ms); overridable by the `WORLD_START_TIMEOUT` setting */
const WORLD_START_TIMEOUT = 90000
/** credits are shown this long after the ride has started (ms) */
const WORLD_ATTRIBUTION_DELAY = 5000

/**
 * Ride on a virtual 3D world (a GPX route that has a world).
 *
 * The service decides what and when to show: it reads and checks the world package, plans which parts are
 * loaded, tells the start overlay how far the preparation is and keeps the view in sync with the rider.
 * The view (web-ui) only executes the commands that it gets through the display observer (see `world/contract.ts`).
 *
 * The map props of the parent class stay available, so that a later fallback to the map needs no new plumbing.
 */
export class WorldDisplayService extends FollowRouteDisplayService {

    protected worldObserver: Observer
    protected worldController: WorldController
    protected worldReady = false
    /** why the world cannot be shown. There is no fallback: the error is shown instead of the view */
    protected worldError: { code: string, message?: string }
    /** the reason why the ride cannot start (shown by the start overlay) */
    protected startError: string
    protected worldLoad: WorldLoad | undefined
    protected worldStartTimeout: NodeJS.Timeout
    protected worldAttributionTimer: ReturnType<typeof setTimeout> | undefined
    protected riderSpeed: number = 0
    /** changes when the view has to be re-created */
    protected viewKey = 0
    /** warning for the rider, read (and cleared) by getWorldViewProps() */
    protected worldNotice: { text: string, ts: number, canHide?: boolean }

    /**
     * Checks if a ride is a world ride: the toggles of this channel are on (see `worldsAllowed`) and the route has a world.
     *
     * @param route the selected route
     * @returns true if the ride is shown as a 3D world
     */
    static isWorldRoute(route: Route, hasFeature: (name: FeatureToggle) => boolean): boolean {
        try {
            if (!route?.description?.hasWorld || !route?.details?.world)
                return false
            return worldsAllowed(hasFeature)
        }
        catch {
            return false
        }
    }

    // ---- ride view ----

    protected getRideView() {
        return 'world' as const
    }

    protected getRideViewName(): string {
        return '3D World'
    }

    protected getContentKind(): StartContentInfo['kind'] {
        return 'world'
    }

    // no ride view restriction (it is about Google Maps keys)
    protected startViewRestriction() { /* not used by worlds */ }
    protected endViewRestriction() { /* not used by worlds */ }

    protected initView() {
        try {
            this.tsInit = this.now()
            this.startWorld()
            this.armWorldStartTimeout()
        }
        /* istanbul ignore catch */
        catch (err) {
            this.logError(err, 'initView')
        }
    }

    // ---- start ----

    getStartOverlayProps() {
        return {
            mapType: this.getRideViewName(),
            mapState: this.worldReady ? 'Loaded' : 'Loading',
            mapStateError: this.startError,
            mapStateRetry: this.canRetryStart() ? true : undefined
        }
    }

    protected isStreamed(): boolean {
        return !this.route?.details?.world?.baseUrl?.startsWith('file://')
    }

    /** only what can go away by itself (a slow disk or network) is worth another try: everything else would fail again */
    protected canRetryStart(): boolean {
        const code = this.worldError?.code
        return code === 'start-timeout' || (code === 'chunk-failed' && this.isStreamed())
    }

    /** `Try again` after a start timeout: reads and loads the world again */
    start(retry?: boolean): void {
        if (retry && this.worldError && !this.worldReady)
            this.resetWorld()
        super.start()
    }

    protected resetWorld() {
        this.clearWorldStartTimeout()
        this.worldController?.dispose()
        this.worldController = undefined
        this.worldError = undefined
        this.startError = undefined
        this.worldLoad = undefined
        this.viewKey++
        this.startWorld()
        this.armWorldStartTimeout()
        this.emit('state-update')
    }

    getStartContentInfo(): StartContentInfo {
        const label = this.getRideViewName()
        if (this.worldError)
            return { kind: 'world', label, state: 'failed' }
        if (this.worldReady)
            return { kind: 'world', label, state: 'ready' }
        return { kind: 'world', label, state: 'loading', ...(this.worldLoad ? { worldLoad: this.worldLoad } : {}) }
    }

    isStartRideCompleted(): boolean {
        return this.worldReady
    }

    onStarted(): void {
        this.clearWorldStartTimeout()
        super.onStarted()
    }

    protected armWorldStartTimeout() {
        this.clearWorldStartTimeout()
        const timeout = this.getNumSetting('WORLD_START_TIMEOUT') ?? WORLD_START_TIMEOUT
        this.worldStartTimeout = setTimeout(() => {
            this.worldStartTimeout = undefined
            if (!this.worldReady)
                this.setWorldError('start-timeout', 'the world did not get ready in time')
        }, timeout)
    }

    protected clearWorldStartTimeout() {
        if (this.worldStartTimeout) {
            clearTimeout(this.worldStartTimeout)
            this.worldStartTimeout = undefined
        }
    }

    // ---- world ----

    protected getWorldObserver() {
        this.worldObserver = this.worldObserver ?? new Observer()
        return this.worldObserver
    }

    /** how far ahead of the start position the content must be there before the ride starts (m) */
    protected getWorldStartAhead(): number | undefined {
        const v = Number(this.getUserSettings().get('preferences.world.startAhead', undefined))
        return Number.isFinite(v) && v > 0 ? v : undefined
    }

    /**
     * `auto` (default): the tier follows the graphics adapter; `high`, `mid` or `low` force a tier.
     * A forced tier is a test override: it is also used on a software renderer, which `auto` refuses.
     */
    protected getWorldWantedTier(): WorldTier | 'auto' {
        const quality = this.getUserSettings().get('preferences.world.quality', 'auto')
        return quality === 'high' || quality === 'mid' || quality === 'low' ? quality : 'auto'
    }

    /** creates the controller that reads the package and plans the loading; it drives the view through the observer */
    protected startWorld() {
        if (this.worldController)
            return
        const route = this.route
        const quality = this.getWorldWantedTier()

        this.worldController = new WorldController({
            world: route.details.world,
            routeId: route.description.id,
            routeHash: route.details.routeHash ?? route.description.routeHash,
            wantedTier: quality,
            qualitySetting: quality,
            start: this.position?.routeDistance ?? this.startSettings?.startPos ?? 0,
            loop: this.isLoop() && !this.startSettings?.loopOverwrite,
            startAhead: this.getWorldStartAhead(),
            emit: (cmd) => this.getWorldObserver().emit('command', cmd),
            onProgress: (load) => {
                this.worldLoad = load
                this.emit('state-update')
            },
            onReady: () => {
                this.worldReady = true
                this.clearWorldStartTimeout()
                this.scheduleWorldAttribution()
                this.emit('state-update')
            },
            onError: (code, message) => this.setWorldError(code, message),
            onWarning: (text, data) => this.warnWorld(text, data),
            onReload: () => { this.viewKey++; this.emit('state-update') },
            logEvent: (event) => this.logEvent(event as any)
        })
        this.worldController.prepare()
    }

    getDisplayProperties(props: CurrentRideDisplayProps): GpxDisplayProps {
        return { ...super.getDisplayProperties(props), rideView: 'world', ...this.getWorldViewProps() }
    }

    /**
     * Gets the display properties of the world view.
     *
     * @returns what to show (`world`), a one-time notice, and the observer, position and event handler of the view
     */
    getWorldViewProps() {
        const world = this.route.details.world
        const settings = this.getUserSettings()
        const worldProps: WorldViewProps = {
            id: world.id,
            build: world.build,
            formatVersion: world.formatVersion,
            baseUrl: world.baseUrl,
            viewKey: this.viewKey,
            tier: this.worldController?.tier ?? 'mid',
            attribution: world.attribution,
            showStats: settings.get('preferences.world.stats', false) === true,
            // while starting, the start overlay reports the error; the view only gets errors of a running ride
            error: this.worldReady ? this.worldError : undefined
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

    /** the credits of the world are shown once, shortly after the ride has started, unless the rider switched them off */
    protected scheduleWorldAttribution() {
        const credits = this.route?.details?.world?.attribution
        if (!credits?.length || this.worldAttributionTimer || this.creditsHidden())
            return
        this.worldAttributionTimer = setTimeout(() => {
            this.worldAttributionTimer = undefined
            this.worldNotice = { text: `Map data: ${credits.join(' · ')}`, ts: this.now(), canHide: true }
            this.emit('state-update')
        }, WORLD_ATTRIBUTION_DELAY)
    }

    /** ids of the routes for which the rider switched the credits notice off */
    protected hiddenCreditsRoutes(): Array<string> {
        const hidden = this.getUserSettings().get('preferences.world.hideCreditsFor', [])
        return Array.isArray(hidden) ? hidden : []
    }

    protected creditsHidden(): boolean {
        const id = this.route?.description?.id
        return id !== undefined && this.hiddenCreditsRoutes().includes(id)
    }

    /** the rider does not want to see the credits at the start of rides on this route any more */
    hideWorldCredits(): void {
        const id = this.route?.description?.id
        if (id !== undefined && !this.creditsHidden())
            this.getUserSettings().set('preferences.world.hideCreditsFor', [...this.hiddenCreditsRoutes(), id])
        if (this.worldAttributionTimer) {
            clearTimeout(this.worldAttributionTimer)
            this.worldAttributionTimer = undefined
        }
    }

    /** a notice on the ride page (the controller sends each of them once per ride) */
    protected warnWorld(text: string, data?: any) {
        this.worldNotice = { text, ts: this.now() }
        this.logEvent({ message: 'world warning', routeId: this.route?.description?.id, worldId: this.route?.details?.world?.id, routeDistance: Math.round(data?.routeDistance ?? 0) })
        this.emit('state-update')
    }

    /**
     * No fallback in this build.
     * - While the ride starts, the start overlay shows the reason and the ride does not start.
     * - The end of the world is the end of the route.
     * - Anything else ends the running ride, which is saved as for a normal stop.
     */
    protected setWorldError(code: string, message?: string) {
        if (this.worldError)
            return
        const phase = this.worldReady ? 'ride' : 'start'
        const text = describeWorldError(code, message, phase, this.isStreamed())
        this.worldError = { code, message: text }
        this.clearWorldStartTimeout()
        if (!this.worldReady)
            this.startError = text
        this.logEvent({ message: 'world error', routeId: this.route?.description?.id, worldId: this.route?.details?.world?.id, reason: code, phase, error: message })

        if (this.worldReady) {
            if (code === 'out-of-coverage')
                this.emit('route-completed')
            else
                this.emit('ride-failed', text)
            return
        }
        this.emit('state-update')
    }

    // ---- ride ----

    pause(): void {
        super.pause()
        this.worldController?.setPaused(true)
    }

    resume(): void {
        super.resume()
        this.worldController?.setPaused(false)
    }

    /** the credits are shown again after the rider pressed Continue (not when pedalling restarts by itself) */
    onResumedByUser(): void {
        this.scheduleWorldAttribution()
    }

    onActivityUpdate(activityPos: ActivityUpdate, data: CurrentActivityData): void {
        this.riderSpeed = (data?.speed ?? 0) / 3.6
        super.onActivityUpdate(activityPos, data)
    }

    protected onPositionUpdate(state: { route: Route, position: RoutePoint }) {
        const { routeDistance, lapDistance } = (state?.position ?? {}) as CurrentPosition
        if (routeDistance !== undefined)
            this.worldController?.onRiderUpdate(routeDistance, this.riderSpeed, lapDistance)
    }

    async stop(): Promise<void> {
        this.clearWorldStartTimeout()
        if (this.worldAttributionTimer) {
            clearTimeout(this.worldAttributionTimer)
            this.worldAttributionTimer = undefined
        }
        this.worldController?.dispose()
        this.worldController = undefined
        return super.stop()
    }
}
