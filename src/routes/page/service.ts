import { EventLogger } from "gd-eventlog";
import { Injectable, Singleton } from "../../base/decorators";
import { IncyclistPageService } from "../../base/pages";
import { FileInfo, FolderInfo, ImportDisplayProps, IObserver, ParsedRoute, ScannedRoute } from "../../types";
import { useRouteList } from "../list";
import { SearchFilter, SearchState } from "../list/types";
import {
    AttachedWorkoutProps, DownloadRowDisplayProps, DownloadStatus, IRoutePageService, RouteDetailsProps,
    RouteItemProps, RoutePageDisplayProps, RouteVideoDisplayProps
} from "./types";
import { useUserSettings } from "../../settings";
import { Observer } from "../../base/types";
import { sleep } from "../../utils/sleep";
import { useDevicePairing } from "../../devices";
import { Route } from "../base/model/route";
import { DownloadObserver } from "../download/types";
import { useRouteDownload } from "../download/service";
import { useRouteLibraryScanner } from "../library/service";
import { useWorkoutList } from "../../workouts";
import { FolderAccessService, useFolderAccess } from "../../fileaccess/service";
import { PreviewStore, usePreviewStore } from "../previews";
import { RouteVideoAvailabilityService, useRouteVideoAvailability } from "../video-availability/service";
import { RouteVideoPageActions, useRouteVideoPageActions } from "../video-availability/pageActions";
import { RouteVideoState, VideoDownloadRow, VideoKeepChoice } from "../video-availability/types";
import { useLocalLinkClient } from "../../link/client/service";
import { useRouteSharingClient } from "../sharing/client/service";
import { useRouteVideoResolver } from "../sharing/client/resolver";
import type { LinkSnapshot, RouteAvailability } from "../sharing/client/types";
import type { ThumbnailLinkSource } from "../thumbnails/types";
import { scrubTokens } from '../../utils/scrub'

@Singleton
export class RoutesPageService extends IncyclistPageService implements IRoutePageService {

    protected serviceState: SearchState|undefined
    protected detailRouteId: string|undefined
    

    protected updateStateHandler    =  this.onStateUpdate.bind(this)
    protected syncStartHandler      = this.onSycncStart.bind(this)
    protected syncStopHandler       = this.onSyncStop.bind(this)
    protected updateSelectStateHandler  = this.onDialogClosed.bind(this)

    // Import Handlers
    protected showImportDialog: boolean = false
    protected importObserver: Observer|undefined

    // downloads
    protected downloadCache: Map<string, DownloadRowDisplayProps> 
    protected downloadHandlers: Map<string, {
        onProgress: (pct: number) => void
        onDone: () => void
        onError: () => void
        onStopped: () => void
    }>
    protected downloadObserver: Observer = new Observer()

    // routeId the details dialog has already had a video refresh() paid for, cleared
    // whenever the dialog closes so the next open pays for a fresh one.
    protected videoRefreshedForRouteId: string|undefined
    // first-seen timestamp per server download, used only to order the merged Downloads list -
    // never exposed on the row itself (server rows keep their existing shape unchanged).
    protected downloadFirstSeen: Map<string, number> = new Map()

    protected routeVideoUpdateHandler   = this.onRouteVideoUpdate.bind(this)
    protected downloadRowsUpdateHandler = this.emitDownloadUpdate.bind(this)
    protected accessChangedHandler      = this.updatePageDisplay.bind(this)
    protected linkStateHandler          = this.onLinkStateChanged.bind(this)

    // availability props per route, so that an unchanged route keeps its identity between renders
    protected availabilityCache: Map<string, {source:RouteItemProps, key:string, decorated:RouteItemProps}> = new Map()

    constructor()  {
        super('RoutesPage')

        this.downloadCache = new Map()
        this.downloadHandlers = new Map()
    }

    openPage(): IObserver {
        try {
            this.logEvent({message:'page shown', page:'Routes'})
            EventLogger.setGlobalConfig('page','Routes')

            super.openPage()
            this.retryLinks()

            try {
                const service = useRouteList()
                const filters = this.getSearchFilters()

                const start = ()=> {
                    this.serviceState = service.search(filters)
                    if (this.serviceState.observer) {
                        this.startEventListener()
                    }

                    // seed every card's videoPill: getDisplayProperties() otherwise never carries
                    // one until its first route-video-update (architecture.md §3.7.1)
                    const {routeCount,inICloudCount,downloadingCount} = this.refreshAllVideoPills()
                    if (routeCount>0)
                        this.logEvent({message:'video list pills', routeCount, inICloudCount, downloadingCount})

                    sleep(5).then( ()=>{
                            this.updatePageDisplay()
                    }).catch( err=>{ this.logError(err,'openPage') })

                    this.onRouteListLoaded()
                }

                if (service.isStillLoading()) {
                    service.once('load-done',()=> {
                        start()

                    })
                }
                else {
                    start()
                }


            }
            catch(err:any) {
                this.logError(err,'openPage')
            }
        }
        catch(err:any) {
            this.logError(err,'openPage')

        }
        return this.getPageObserver()
    }

    /**
     * iCloud activation sequence: grants first (so a query for coverage answers
     * correctly), then legacy preview adoption (which itself listens for further `access-changed`
     * events), then the orphan sweep. Fire-and-forget - the route list is already showing, and
     * every step here is a no-op without the fileAccess binding.
     */
    protected onRouteListLoaded(): void {
        this.getFolderAccess().activateAll()
            .then(() => this.getPreviewStore().adoptPending())
            .then(() => this.getPreviewStore().sweepOrphans())
            .then(() => this.updatePageDisplay())
            .catch(err => this.logError(err, 'onRouteListLoaded'))
    }

    closePage(): void {
        try {
            EventLogger.setGlobalConfig('page',null)
            this.logEvent({message:'page closed', page:'Routes'})

            this.stopEventListener()
            this.downloadCache.clear()
            this.downloadFirstSeen.clear()
            this.downloadObserver.stop()
            super.closePage()
        }
        catch(err:any) {
            this.logError(err,'closePage')
        }
    }
    async pausePage(): Promise<void> {
        try {
            this.stopEventListener()
            return super.pausePage()
        }
        catch(err:any) {
            this.logError(err,'pausePage')
        }
    }

    async resumePage(): Promise<void>  {
        try {
            this.startEventListener()
            this.getVideoAvailability().onForeground()
                .catch(err => this.logError(err, 'resumePage'))
            return super.resumePage()
        }
        catch(err:any) {
            this.logError(err,'resumePage')
        }
    }

    getPageDisplayProps():RoutePageDisplayProps {
        try {
            const service = this.getRouteList()

            const loading = this.serviceState===undefined || service.isStillLoading()
            const displayType = service.getDisplayType()
            const filterVisible = this.getUserSettings().getValue('preferences.search.filterVisible',false);
            const filters = service.getFilters()

            if (loading) {
                return {loading,synchronizing:false, routes:[],displayType,
                        filters,filterVisible, 
                        downloadObserver:this.downloadObserver,
                        showImportDialog:false}
            }
            else {
                const synchronizing = false // TODO
                
                const routes = this.getRoutesDisplayProps()

                const filterOptions = service.getFilterOptions()
                
                const detailRouteId = this.detailRouteId
                
                return {loading,synchronizing, routes,displayType,
                        filters,filterVisible, filterOptions,
                        detailRouteId, 
                        downloadObserver:this.downloadObserver,
                        showImportDialog:this.showImportDialog}

            }
        }        
        catch(err:any) {
            this.logError(err,'getPageDisplayProps')
            return {} as RoutePageDisplayProps
        }
    }


    /**
     * To be called once all rows of the route list are rendered: sends the active ride counts again
     * that arrived before the rows were listening.
     */
    onListRendered():void {
        try {
            this.getRouteList().onListRendered()
        }
        catch(err:any) {
            this.logError(err,'onListRendered')
        }
    }

    onFilterChanged( filters:SearchFilter ) {
        try {
            this.serviceState = this.getRouteList().search(filters)

            this.updatePageDisplay()
        }
        catch(err:any) {
            this.logError(err,'onFilterChanged')
        }
    }

    onFilterVisibleChange(visible:boolean) {
        try {
            this.getUserSettings().set('preferences.search.filterVisible',visible);
        }
        catch(err:any) {
            this.logError(err,'onFilterVisibleChange')
        }
    }

    onImportClicked():void {
        // dialog is already open, avoid duplicate initialization
        if (this.showImportDialog)
            return;

        try {
            this.showImportDialog = true;
            this.getRouteLibraryScanner().prepare()
            this.updatePageDisplay()
        }
        catch(err:any) {
            this.logError(err,'onImportClicked')
        }
    }


    /**
     * 
     * Imports a single GPX or video route control file. 
     * 
     * Observer events:
     * 'parsing'
     * 'success' (routeName: string)
     * 'error' (reason: string)     * 
     * 
     * @param fileInfo file to import
     * @returns Observer that emits the events listed above
     */


    importSingleRoute(fileInfo: FileInfo): IObserver {
        try {
            const observer = this.getRouteLibraryScanner().importSingle(fileInfo)
            this.updatePageDisplay()
            return observer
        }
        catch(err) {
            this.logError(err, 'importSingleRoute')
        }

    }

    /**
     * Scans a folder tree for importable routes, streaming results as they are discovered.
     *
     * @param folderInfo Folder to scan (uri + displayName).
     * @returns Observer that emits `'discovered'`, `'scan-progress'`, and `'scan-complete'` events.
     */

    startLibraryScan(folderInfo: FolderInfo): IObserver {
        try {
            // fire-and-forget: the grant is stored best-effort, the scan never waits on it
            this.getFolderAccess().registerGrant(folderInfo.uri, folderInfo.grant, folderInfo.grantError, folderInfo.displayName)
                .catch(err => this.logError(err, 'startLibraryScan'))

            return this.getRouteLibraryScanner().scan(folderInfo)
        }
        catch(err) {
            this.logError(err, 'startLibraryScan')
        }
    }

    /**
     * Parses a list of discovered routes sequentially, streaming results as they are parsed.
     *
     * @param folderInfo Folder to scan (uri + displayName).
     * @returns Observer that emits `'parse-result'`, `'parse-complete'` events.
     */

    startLibraryParse(scannedRoutes: ScannedRoute[]): IObserver {
        try {
            
            return this.getRouteLibraryScanner().parse(scannedRoutes)
        }
        catch(err) {
            this.logError(err, 'startLibraryParse')
        }

    }

    importSelected(routes: ParsedRoute[]): IObserver {
        
        try {
            return this.getRouteLibraryScanner().ingest(routes)            
        }
        catch(err) {
            this.logError(err, 'startLibraryParse')
        }
    }

    cancelLibraryImport(): void {
        try {
            return this.getRouteLibraryScanner().cancel()
        }
        catch(err) {
            this.logError(err, 'cancelLibraryImport')
        }

    }

    getImportDisplayProps(): ImportDisplayProps {
        return this.getRouteLibraryScanner().getDisplayProps()
    }
    onImportCancelled(): void  { 
        this.getRouteLibraryScanner().done()
    }

    onImportClosed(): void  {
        try {
            this.showImportDialog = false

            if (this.importObserver)
                this.importObserver.stop()

            this.getRouteLibraryScanner().done()

            this.importObserver = undefined
            this.getPageObserver()?.emit('import-closed')

            this.serviceState = this.getRouteList().search()

            // a route imported this session has a brand new card, whose videoPill has never
            // been set - nothing else triggers a check for it until some unrelated
            // video-availability event happens to reconcile the whole list (architecture.md §3.7.1)
            this.refreshAllVideoPills()

            this.updatePageDisplay()

        }
        catch(err:any) {
            this.logError(err,'onImportClosed')
        }
    }



    onSelect(id:string):void {
        try {
            this.detailRouteId = id;
            this.updatePageDisplay()
        }
        catch(err:any) {
            this.logError(err,'onSelect')
        }
    }

    onDelete(id:string):void {
        try {
            const service = this.getRouteList()
            const card = service.getCard(id)
            // a route that exists only because a computer shares it offers no delete (without a local copy)
            if (card?.canDelete()) {
                card.delete()
            }
        }
        catch(err:any) {
            this.logError(err,'onDelete')
        }
    }

    /**
     * Removes the copy of a route's video on this device and nothing else: the route stays in the
     * list, demoted from `local` to `fromLink`, `remote` or `unavailable`. Distinct from
     * {@link onDelete}, which removes the route itself. Nothing is told to any computer.
     *
     * @param routeKey the route's id (a route-server id or the `routeHash` of a local route)
     * @returns false if the route has no copy on this device
     */
    async deleteLocalCopy(routeKey: string): Promise<boolean> {
        try {
            const card = this.getRouteList().getCard(routeKey)
            if (!card?.hasLocalCopy()) {
                return false
            }
            await card.deleteDownload()
            this.updatePageDisplay()
            return true
        }
        catch(err:any) {
            this.logError(err,'deleteLocalCopy')
            return false
        }
    }

    start() {
        try {
            const selected = this.getRouteList().getSelected()
            if (selected?.description?.linkShared && !selected.details) {
                this.startWhenDetailsLoaded(selected)
                return
            }
            this.startRide()
        }
        catch(err:any) {
            this.logError(err,'start')
        }
    }

    /** The details of a route from a computer are loaded before the ride starts; the video is resolved afterwards. */
    protected startWhenDetailsLoaded(route:Route) {
        this.getSharingClient().loadDescriptor(route,'ride')
            .then( loaded=>{
                // without details (the computer did not hand them out) the ride does not start
                if (loaded?.details)
                    this.startRide()
                else
                    this.updatePageDisplay()
            })
            .catch( err=>{
                this.logError(err,'start')
                this.updatePageDisplay()
            })
    }

    protected startRide() {
        try {
            const service = this.getRouteList()
            const pairing = this.getDevicePairing()
            
            const setttings:any = service.getStartSettings()??{} as any
            const {id,title,videoUrl} = setttings
            this.logEvent( {message:'Attempting to start a ride',id,title,videoUrl:scrubTokens(videoUrl),readyToStart:pairing.isReadyToStart(), } )
            
            service.close()       
            const next =  pairing.isReadyToStart() ? '/rideDeviceOK'  : '/pairingStart' 
            this.moveTo(next)
        }
        catch(err:any) {
            this.logError(err,'start')
        }

    }



    /**
     * The workout currently paired with `routeId`, for the "Workout: <name>" row on the route
     * details dialog (HLD §4.2). Additive companion to `RouteCard.openSettings()` - see
     * mobile/internal/designs/workout-combo-service-design.md §3.5. Takes `routeId` (rather than
     * reading `this.detailRouteId`) so it stays a pure read for the route the dialog is actually
     * showing.
     */
    getRouteDetailsProps(routeId: string): RouteDetailsProps {
        try {
            return { routeId, attachedWorkout: this.getAttachedWorkoutProps(), video: this.getVideoDetailsProps(routeId), ...this.getAvailabilityProps(routeId) }
        }
        catch (err) {
            this.logError(err, 'getRouteDetailsProps')
            return { routeId, attachedWorkout: null }
        }
    }

    /**
     * The route details dialog's video state. Absent whenever the platform has no
     * `fileAccess` binding, in which case the dialog renders exactly as before.
     *
     * The first call for a newly opened dialog pays for a `refresh()` (the C9 reconcile); every
     * further call for the same open dialog just reads what is already cached, and re-renders are
     * driven by the `route-details-update` event once the refresh resolves.
     */
    protected getVideoDetailsProps(routeId: string): RouteVideoDisplayProps | undefined {
        const actions = this.getVideoPageActions()
        if (!routeId || !actions.isSupported())
            return undefined

        if (this.videoRefreshedForRouteId !== routeId) {
            this.videoRefreshedForRouteId = routeId
            this.getVideoAvailability().refresh(routeId)
                .catch(err => this.logError(err, 'getVideoDetailsProps'))
        }

        return actions.getDisplayProps(routeId)
    }

    protected getAttachedWorkoutProps(): AttachedWorkoutProps | null {
        const workout = this.getWorkoutList().getSelected()
        if (!workout)
            return null
        return { id: workout.id, title: workout.name }
    }

    /**
     * '[x]' on the "Workout: <name>" row (HLD §4.2). Clears only the workout side of the
     * attachment. Deliberately does NOT clear the route selection - RoutesPageService subscribes
     * 'selected' on the route list observer and closes the details dialog on it (onDialogClosed);
     * clearing the route from inside the route dialog would close the dialog out from under the
     * user (design §3.5).
     */
    onClearWorkoutSelection(): void {
        try {
            this.getWorkoutList().unselect()
            this.updatePageDisplay()
        }
        catch (err) {
            this.logError(err, 'onClearWorkoutSelection')
        }
    }

    // ---- route video actions -------------------------------------------------
    //
    // Every handler just forwards to RouteVideoPageActions - the shared UI-state layer used by
    // every page service that shows a route's video (RoutesPageService route details,
    // ActivitiesPageService Ride Again) - and then lets the open details dialog re-read its props.
    // Harmless on platforms without the fileAccess binding: RouteVideoPageActions itself no-ops.

    onVideoDownloadPressed(routeId: string): void {
        try {
            this.getVideoPageActions().onVideoDownloadPressed(routeId)
            this.emitRouteDetailsUpdate(routeId)
        }
        catch (err) { this.logError(err, 'onVideoDownloadPressed') }
    }

    onVideoDownloadConfirmed(routeId: string, choice: VideoKeepChoice): void {
        try {
            this.getVideoPageActions().onVideoDownloadConfirmed(routeId, choice)
            this.emitRouteDetailsUpdate(routeId)
        }
        catch (err) { this.logError(err, 'onVideoDownloadConfirmed') }
    }

    onVideoDownloadDismissed(routeId: string): void {
        try {
            this.getVideoPageActions().onVideoDownloadDismissed(routeId)
            this.emitRouteDetailsUpdate(routeId)
        }
        catch (err) { this.logError(err, 'onVideoDownloadDismissed') }
    }

    onVideoStop(routeId: string): void {
        try {
            this.getVideoPageActions().onVideoStop(routeId)
            this.emitRouteDetailsUpdate(routeId)
        }
        catch (err) { this.logError(err, 'onVideoStop') }
    }

    onVideoRetry(routeId: string): void {
        try {
            this.getVideoPageActions().onVideoRetry(routeId)
            this.emitRouteDetailsUpdate(routeId)
        }
        catch (err) { this.logError(err, 'onVideoRetry') }
    }

    onVideoKeepInstead(routeId: string): void {
        try {
            this.getVideoPageActions().onVideoKeepInstead(routeId)
            this.emitRouteDetailsUpdate(routeId)
        }
        catch (err) { this.logError(err, 'onVideoKeepInstead') }
    }

    onVideoRemovePressed(routeId: string): void {
        try {
            this.getVideoPageActions().onVideoRemovePressed(routeId)
            this.emitRouteDetailsUpdate(routeId)
        }
        catch (err) { this.logError(err, 'onVideoRemovePressed') }
    }

    async onVideoRemoveConfirmed(routeId: string): Promise<void> {
        try {
            // The call's synchronous prefix (clearing the confirmation) has already run by the
            // time it returns a pending promise, so this first emit closes the dialog right away;
            // the second one, after the promise settles, is what surfaces a failure.
            const removed = this.getVideoPageActions().onVideoRemoveConfirmed(routeId)
            this.emitRouteDetailsUpdate(routeId)
            await removed
            this.emitRouteDetailsUpdate(routeId)
        }
        catch (err) { this.logError(err, 'onVideoRemoveConfirmed') }
    }

    onVideoRemoveDismissed(routeId: string): void {
        try {
            this.getVideoPageActions().onVideoRemoveDismissed(routeId)
            this.emitRouteDetailsUpdate(routeId)
        }
        catch (err) { this.logError(err, 'onVideoRemoveDismissed') }
    }

    /** Confirm Access: `access-changed` (emitted once the grant is stored) then drives
     *  preview adoption and state refresh on its own - this just relays the outcome back to the
     *  dialog that asked for it. */
    async onConfirmAccess(routeId: string): Promise<void> {
        try {
            await this.getVideoPageActions().onConfirmAccess(routeId)
            this.emitRouteDetailsUpdate(routeId)
            this.updatePageDisplay()
        }
        catch (err) {
            this.logError(err, 'onConfirmAccess')
        }
    }

    // ---- Downloads list rows -------------------------------------------------
    //
    // A server row (this.downloadCache) delegates to exactly the RouteCard calls mobile makes
    // today; an iCloud row (no matching server entry) delegates to RouteVideoAvailabilityService.

    onDownloadStop(routeId: string): void {
        try {
            if (this.isServerDownloadRow(routeId)) {
                this.getRouteList().getCard(routeId)?.stopDownload()
                return
            }
            this.getVideoAvailability().stop(routeId).catch(err => this.logError(err, 'onDownloadStop'))
        }
        catch (err) {
            this.logError(err, 'onDownloadStop')
        }
    }

    onDownloadRetry(routeId: string): void {
        try {
            if (this.isServerDownloadRow(routeId)) {
                this.getRouteList().getCard(routeId)?.download()
                return
            }
            this.getVideoAvailability().retry(routeId).catch(err => this.logError(err, 'onDownloadRetry'))
        }
        catch (err) {
            this.logError(err, 'onDownloadRetry')
        }
    }

    onDownloadDelete(routeId: string): void {
        try {
            if (this.isServerDownloadRow(routeId))
                this.getRouteList().getCard(routeId)?.deleteDownload().catch(err => this.logError(err, 'onDownloadDelete'))
            // iCloud rows have no delete action here - removal is only ever explicit, via the
            // route details "Remove" flow (RouteVideoAvailabilityService.remove).
        }
        catch (err) {
            this.logError(err, 'onDownloadDelete')
        }
    }

    onDownloadKeepInstead(routeId: string): void {
        try {
            if (this.isServerDownloadRow(routeId))
                return
            this.getVideoAvailability().setChoice(routeId, 'keep').catch(err => this.logError(err, 'onDownloadKeepInstead'))
        }
        catch (err) {
            this.logError(err, 'onDownloadKeepInstead')
        }
    }

    protected isServerDownloadRow(routeId: string): boolean {
        return this.downloadCache.has(routeId)
    }

    protected emitRouteDetailsUpdate(routeId: string): void {
        this.getPageObserver()?.emit('route-details-update', routeId)
    }

    protected getDownloadDisplayProps(): DownloadRowDisplayProps[] {
        return Array.from(this.downloadCache.values())
    }



    protected updatePageDisplay() {
        this.getPageObserver()?.emit('page-update')
    }

    /**
     * `availability`, `sourceLabel` and `unavailableReason` of one route for Route Details; absent
     * when route sharing is not available and the route does not depend on it.
     */
    protected getAvailabilityProps(routeId:string):Partial<RouteAvailability> & {thumbnailLink?:ThumbnailLinkSource} {
        try {
            const card = this.getRouteList().getCard(routeId)
            const descr = card?.getData()?.description
            if (!card || (!descr?.linkShared && !this.getVideoResolver().isAvailable()))
                return {}
            const availability = card.getAvailability()
            return { ...this.toAvailabilityProps(availability), ...this.getThumbnailLinkProps(routeId, descr?.linkShared, availability.linkId) }
        }
        catch(err:any) {
            this.logError(err,'getAvailabilityProps')
            return {}
        }
    }

    /**
     * The list with `availability`, `sourceLabel` and `unavailableReason` on every route (on
     * `linkShared` routes only, while route sharing is not available). All from cached state; the
     * state of the computers is read once for the whole list.
     */
    protected getRoutesDisplayProps():Array<RouteItemProps> {
        const {routes=[]} = this.serviceState??{}

        // videoPill lives on the card itself (RouteCard.setVideoPill/getDisplayProperties,
        // architecture.md §3.7.1) - routeProps already carries it, absent whenever there is
        // nothing to show, which is always the case without the fileAccess binding.
        try {
            return this.addAvailability(routes)
        }
        catch(err:any) {
            this.logError(err,'getRoutesDisplayProps')
            return routes
        }
    }

    protected getThumbnailLinkProps(routeId:string, linkShared:boolean|undefined, linkId?:string):{thumbnailLink?:ThumbnailLinkSource} {
        if (!linkShared)
            return {}
        const thumbnailLink = this.getVideoResolver().getThumbnailLink?.(routeId, linkId)
        return thumbnailLink ? {thumbnailLink} : {}
    }

    protected toAvailabilityProps(a:RouteAvailability):Pick<RouteAvailability,'availability'|'sourceLabel'|'unavailableReason'> {
        const props:Pick<RouteAvailability,'availability'|'sourceLabel'|'unavailableReason'> = {availability:a.availability}
        if (a.sourceLabel!==undefined)
            props.sourceLabel = a.sourceLabel
        if (a.unavailableReason!==undefined)
            props.unavailableReason = a.unavailableReason
        return props
    }

    protected addAvailability(routes:Array<RouteItemProps>):Array<RouteItemProps> {
        const resolver = this.getVideoResolver()
        const all = resolver.isAvailable()
        if (!all && !routes.some(r=>r.linkShared)) {
            this.availabilityCache.clear()
            return routes
        }

        const links:LinkSnapshot = resolver.getLinkSnapshot()
        const previous = this.availabilityCache
        this.availabilityCache = new Map()
        return routes.map( route => {
            if (!all && !route.linkShared)
                return route
            const props = this.getRouteAvailabilityProps(route, resolver, links)
            const key = `${props.availability}|${props.sourceLabel??''}|${props.unavailableReason??''}|${props.thumbnailLink?.linkId??''}|${props.thumbnailLink?.thumbHandle??''}`
            const cached = previous.get(route.id)
            const decorated = cached?.source===route && cached.key===key ? cached.decorated : {...route,...props}
            this.availabilityCache.set(route.id,{source:route,key,decorated})

            // keep the card in step (silently), so that its own snapshot never contradicts the list
            this.getCardOf(route.id)?.setAvailabilityProps?.(props)
            return decorated
        })
    }

    protected getRouteAvailabilityProps(route:RouteItemProps, resolver:ReturnType<typeof useRouteVideoResolver>, links:LinkSnapshot) {
        const availability = resolver.getRouteAvailability(route,{hasDetails:route.loaded, links})
        return {...this.toAvailabilityProps(availability), ...this.getThumbnailLinkProps(route.id, route.linkShared, availability.linkId)}
    }

    protected getCardOf(routeId:string) {
        try {
            return this.getRouteList()?.getCard(routeId)
        }
        catch {
            return undefined
        }
    }

    /**
     * A computer came or went, or a catalog was synced: tell the cards of the routes whose
     * availability changed through their own observers. The list is not rendered again and the
     * routes that did not change get no update.
     */
    protected refreshLinkAvailability():void {
        const {routes=[]} = this.serviceState??{}
        const resolver = this.getVideoResolver()
        const all = resolver.isAvailable()
        if (!all && !routes.some(r=>r.linkShared))
            return

        const links:LinkSnapshot = resolver.getLinkSnapshot()
        for (const route of routes) {
            try {
                if (!all && !route.linkShared)
                    continue
                const card = this.getCardOf(route.id)
                // the markers of the description may have changed since the route was put in the page state
                const current = card?.getRouteDescription?.()
                const props = this.getRouteAvailabilityProps(current ? {...route, ...current, linkSources: current.linkSources} as RouteItemProps : route, resolver, links)
                if (card?.setAvailabilityProps?.(props))
                    card.emitUpdate()
            }
            catch (err:any) {
                this.logError(err,'refreshLinkAvailability')
            }
        }
    }

    protected getSearchFilters():SearchFilter {
        return this.getRouteList().getFilters()

    }

    protected startEventListener() {
        // Video pills, the Downloads list, and access recovery all drive a re-render - none
        // of this depends on the route list's own search observer, so it is wired independently
        // of the early return below (and is a no-op by itself without the fileAccess binding).
        this.getVideoAvailability().on('route-video-update', this.routeVideoUpdateHandler)
        this.getVideoAvailability().on('download-rows-update', this.downloadRowsUpdateHandler)
        this.getFolderAccess().on('access-changed', this.accessChangedHandler)

        // availability follows the cached state of the computers: a session opened or closed, a catalog synced
        this.getLocalLinkClient().on('session-changed', this.linkStateHandler)
        this.getLocalLinkClient().on('state-changed', this.linkStateHandler)
        this.getSharingClient().on('synced', this.linkStateHandler)
        this.getSharingClient().on('link-sources-changed', this.linkStateHandler)

        const {observer} = this.serviceState??{}
        if (!observer)
            return
        observer.on('updated', this.updateStateHandler)
        observer.on('loaded', this.updateStateHandler)
        observer.on('sync-start', this.syncStartHandler)
        observer.on('sync-done', this.syncStopHandler)
        observer.on('selected', this.updateSelectStateHandler)

        this.subscribeAllActiveDownloads()

        // subscribe to future downloads started while the page is open
        this.getRouteDownload().on('download-started', this.downloadStartedHandler)
    }

    protected stopEventListener(final?:boolean) {
        const {observer} = this.serviceState??{}

        this.getVideoAvailability().off('route-video-update', this.routeVideoUpdateHandler)
        this.getVideoAvailability().off('download-rows-update', this.downloadRowsUpdateHandler)
        this.getFolderAccess().off('access-changed', this.accessChangedHandler)
        this.getLocalLinkClient().off('session-changed', this.linkStateHandler)
        this.getLocalLinkClient().off('state-changed', this.linkStateHandler)
        this.getSharingClient().off('synced', this.linkStateHandler)
        this.getSharingClient().off('link-sources-changed', this.linkStateHandler)

        if (!observer)
            return

        if (final)
            observer.stop()
        observer.off('updated', this.updateStateHandler)
        observer.off('loaded', this.updateStateHandler)
        observer.off('sync-start', this.syncStartHandler)
        observer.off('sync-done', this.syncStopHandler)
        observer.off('selected', this.updateSelectStateHandler)

        this.unsubscribeAllActiveDownloads()

        this.getRouteDownload().off('download-started', this.downloadStartedHandler)
    }


    protected subscribeToActiveDownload(route: Route, observer: DownloadObserver) {
        const routeId = route?.description?.id
        const title = route?.description?.title??''

        if (!routeId)
            return

        // avoid double-registration
        if (this.downloadHandlers.has(routeId)) return

        this.markDownloadFirstSeen(routeId)

        const onProgress = (pct: number) => {
            this.downloadCache.set(routeId, { routeId, title, status: 'downloading', pct })
            this.emitDownloadUpdate()
        }
        const onDone = () => {
            this.downloadCache.set(routeId, { routeId, title, status: 'done' })
            this.downloadHandlers.delete(routeId)
            this.emitDownloadUpdate()
        }
        const onError = () => {
            this.downloadCache.set(routeId, { routeId, title, status: 'failed' })
            this.downloadHandlers.delete(routeId)
            this.emitDownloadUpdate()
        }

        const onStopped = () => {
            this.downloadCache.delete(routeId)
            this.downloadFirstSeen.delete(routeId)
            this.downloadHandlers.delete(routeId)
            this.emitDownloadUpdate()
        }

        this.downloadHandlers.set(routeId, { onProgress, onDone, onError,onStopped })
        this.downloadCache.set(routeId, { routeId, title, status: 'downloading' })

        observer.on('progress', onProgress)
        observer.on('done', onDone)
        observer.on('error', onError)
        observer.on('stopped', onStopped)

        this.updatePageDisplay()
    }    

    protected subscribeAllActiveDownloads() {
        // pick up any downloads already in progress when the page opens
        this.getRouteDownload().getActiveDownloads().forEach(({route, observer}) => {
            this.subscribeToActiveDownload(route, observer)
        })
    }

    protected unsubscribeAllActiveDownloads() {
        // unregister all download observer listeners
        const active = this.getRouteDownload().getActiveDownloads()
        for (const {route, observer} of active) {
            const routeId = route?.description?.id
            if (routeId) {
                const handlers = this.downloadHandlers.get(routeId)
                if (handlers) {
                    observer.off('progress', handlers.onProgress)
                    observer.off('done', handlers.onDone)
                    observer.off('error', handlers.onError)
                    observer.off('stopped', handlers.onStopped)
                }

            }
        }
        this.downloadHandlers.clear()        
    }

    protected downloadStartedHandler = (route: Route, observer: DownloadObserver) => {
        this.subscribeToActiveDownload(route, observer)
    }

    /**
     * The Downloads list: server rows exactly as before, plus the additive `source`/
     * `actions`, merged with the iCloud rows this session's app-started downloads produced.
     *
     * Server rows are golden-compared against their pre-existing shape - only `source` and `actions` may ever be added
     * to one, nothing existing may change. iCloud rows come from
     * `RouteVideoAvailabilityService.getDownloadRows()`, which is itself empty without the
     * fileAccess binding, so this whole merge is a plain pass-through of the server rows then.
     */
    protected emitDownloadUpdate() {
        const serverRows = this.buildServerDownloadRows()
        const icloudRows = this.buildICloudDownloadRows()

        const orderKey = (row: DownloadRowDisplayProps): number =>
            row.source === 'icloud' ? (row.startedAt ?? 0) : (this.downloadFirstSeen.get(row.routeId) ?? 0)

        const rows = [...serverRows, ...icloudRows].sort((a, b) => orderKey(a) - orderKey(b))

        const count =
            serverRows.filter(r => r.status === 'downloading').length +
            icloudRows.filter(r => r.status === 'downloading' || r.status === 'waiting').length

        this.downloadObserver.emit('download-update', { rows, count })
    }

    protected markDownloadFirstSeen(routeId: string): void {
        if (!this.downloadFirstSeen.has(routeId))
            this.downloadFirstSeen.set(routeId, Date.now())
    }

    /** Today's rows, unchanged, plus the additive `source`/`actions`. */
    protected buildServerDownloadRows(): DownloadRowDisplayProps[] {
        return this.getDownloadDisplayProps().map(row => ({
            ...row,
            source: 'server' as const,
            actions: this.buildServerRowActions(row.status)
        }))
    }

    protected buildServerRowActions(status: DownloadStatus): NonNullable<DownloadRowDisplayProps['actions']> {
        // exactly the buttons DownloadModalView renders today, by status
        return {
            stop: status === 'downloading',
            retry: status === 'failed',
            delete: status === 'done',
            download: status === 'required',
            keepInstead: false
        }
    }

    /**
     * Rows for the iCloud downloads this app started this session. `getDownloadRows()` is already
     * empty without the binding, but `isSupported()` is also checked here so the mapping below is
     * never asked to run against an empty array for the wrong reason.
     */
    protected buildICloudDownloadRows(): DownloadRowDisplayProps[] {
        if (!this.getVideoAvailability().isSupported())
            return []

        return this.getVideoAvailability().getDownloadRows()
            .map(row => this.toICloudRowProps(row))
            .filter((row): row is DownloadRowDisplayProps => !!row)
    }

    protected toICloudRowProps(row: VideoDownloadRow): DownloadRowDisplayProps | undefined {
        const status = this.mapICloudDownloadStatus(row.state)
        // downloading-external isn't listed: watched only, this app never started it
        if (!status)
            return undefined

        return {
            routeId: row.routeId,
            title: row.title,
            status,
            source: 'icloud',
            sizeBytes: row.sizeBytes,
            startedAt: row.startedAt,
            choice: row.choice,
            requiredBytes: row.requiredBytes,
            freeBytes: row.freeBytes,
            actions: this.buildICloudRowActions(status, row.choice)
        }
    }

    protected mapICloudDownloadStatus(state: RouteVideoState): DownloadStatus | undefined {
        switch (state) {
            case 'downloading': return 'downloading'
            case 'waiting-for-network': return 'waiting'
            case 'ready': return 'done'
            case 'cancelled': return 'required'
            case 'download-failed': return 'failed'
            case 'not-enough-storage': return 'not-enough-storage'
            default: return undefined
        }
    }

    protected buildICloudRowActions(
        status: DownloadStatus, choice?: VideoKeepChoice
    ): NonNullable<DownloadRowDisplayProps['actions']> {
        return {
            stop: status === 'downloading' || status === 'waiting',
            retry: status === 'failed',
            delete: false,
            download: status === 'required',
            keepInstead: status === 'done' && choice === 'this-ride'
        }
    }

    protected onSycncStart() {
        this.updatePageDisplay()
    }

    protected onSyncStop() {
        this.updatePageDisplay()
    }

    /**
     * The route list changed ('updated'/'loaded'): the page renders from `serviceState`, so the
     * new routes must be taken over from the event payload, or searched again with the current
     * filters if the payload is not a search state. The observer the page subscribed to stays.
     */
    protected onStateUpdate(state?: unknown) {
        try {
            this.refreshServiceState(state)
        }
        catch (err: any) {
            this.logError(err, 'onStateUpdate')
        }
        this.updatePageDisplay()
    }

    /** a link event: the page and an open details dialog show where the route is available from */
    protected onLinkStateChanged() {
        try {
            this.refreshLinkAvailability()
            if (this.detailRouteId)
                this.emitRouteDetailsUpdate(this.detailRouteId)
        }
        catch (err: any) {
            this.logError(err, 'onLinkStateChanged')
        }
    }

    protected refreshServiceState(state?: unknown) {
        const current = this.serviceState
        if (!current)
            return
        const payload = state as Partial<SearchState> | undefined
        const next = Array.isArray(payload?.routes) ? payload as SearchState : this.getRouteList().searchRepo(current.filters)
        if (!Array.isArray(next?.routes))
            return
        this.serviceState = { ...next, filters: current.filters ?? next.filters, observer: current.observer ?? next.observer }
    }

    protected retryLinks() {
        try {
            this.getLocalLinkClient().retryNow()
        }
        catch (err: any) {
            this.logError(err, 'retryLinks')
        }
    }

    protected onDialogClosed() {
        this.detailRouteId = undefined
        // the next dialog open - even for the same route - pays for a fresh refresh()
        this.videoRefreshedForRouteId = undefined
        this.updatePageDisplay()
    }

    /**
     * `route-video-update`: recompute the affected route's video pill as real `RouteCard` state
     * (architecture.md §3.7.1) and push it through that route's own card observer rather than a
     * page-wide re-render - `RoutesTable` is memoized on the route id list alone, so a prop
     * change that leaves every id in place would never reach it that way. Also lets the route
     * details dialog re-read its props via `route-details-update`, if it's open on this route.
     *
     * An update with no routeId (a multi-route reconcile, e.g. access-changed or the journal
     * finishing its initial load) has no single card to target and refreshes every route's pill.
     */
    protected onRouteVideoUpdate(routeId?: string): void {
        if (routeId) {
            const videoPill = this.getVideoAvailability().getListPill(routeId)
            const card = this.getRouteList()?.getCard(routeId)

            if (!card)
                this.logEvent({ message: 'video pill card missing', routeId })
            else if (card.setVideoPill(videoPill))
                card.emitUpdate()
        }
        else {
            this.refreshAllVideoPills()
        }

        if (routeId && routeId === this.detailRouteId)
            this.emitRouteDetailsUpdate(routeId)
    }

    /**
     * Seeds/recomputes every route's video pill as real card state. Run once when the route list
     * has just loaded (a card's own display properties otherwise never carry a pill until its
     * first `route-video-update`), and again on a multi-route reconcile that has no single
     * routeId to target.
     */
    protected refreshAllVideoPills(): { routeCount: number, inICloudCount: number, downloadingCount: number } {
        const routeIds = (this.getRouteList()?.getAllRoutes() ?? [])
            .map(route => route?.description?.id)
            .filter((id): id is string => !!id)

        let inICloudCount = 0
        let downloadingCount = 0

        for (const routeId of routeIds) {
            const videoPill = this.getVideoAvailability().getListPill(routeId)
            if (videoPill === 'in-icloud') inICloudCount++
            else if (videoPill === 'downloading') downloadingCount++

            const card = this.getRouteList()?.getCard(routeId)
            if (card?.setVideoPill(videoPill))
                card.emitUpdate()
        }

        return { routeCount: routeIds.length, inICloudCount, downloadingCount }
    }

    @Injectable
    protected getRouteList() {
        return useRouteList()
    }

    @Injectable
    protected getDevicePairing() {
        return useDevicePairing()
    }

    @Injectable
    protected getUserSettings() {
        return useUserSettings()
    }

    @Injectable
    protected getRouteDownload() {
        return useRouteDownload()
    }

    @Injectable
    protected getRouteLibraryScanner() {
        return useRouteLibraryScanner()
    }

    @Injectable
    protected getWorkoutList() {
        return useWorkoutList()
    }

    @Injectable
    protected getFolderAccess(): FolderAccessService {
        return useFolderAccess()
    }

    @Injectable
    protected getPreviewStore(): PreviewStore {
        return usePreviewStore()
    }

    @Injectable
    protected getVideoAvailability(): RouteVideoAvailabilityService {
        return useRouteVideoAvailability()
    }

    @Injectable
    protected getVideoPageActions(): RouteVideoPageActions {
        return useRouteVideoPageActions()
    }

    @Injectable
    protected getLocalLinkClient() {
        return useLocalLinkClient()
    }

    @Injectable
    protected getSharingClient() {
        return useRouteSharingClient()
    }

    @Injectable
    protected getVideoResolver() {
        return useRouteVideoResolver()
    }

}


export const getRoutesPageService = ()=> new RoutesPageService()