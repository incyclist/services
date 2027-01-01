import { FileInfo, getBindings} from "../../api";
import { worldsEnabled } from '../../ride/world/enabled'
import { Card, CardList } from "../../base/cardlist";
import { IncyclistService } from "../../base/service";
import { Observer, Singleton } from "../../base/types";
import { PromiseObserver } from "../../base/types/observer";
import { RouteApiDetail } from "../base/api/types";
import { fileUrlToPath } from "../base/parsers/utils";
import { Route } from "../base/model/route";
import { RouteInfo } from "../base/types";
import { analyseElevationNoise, applySmoothing, isSmoothingEligible } from "../base/utils/smoothing";
import { RoutesApiLoader } from "./loaders/api";
import { RouteImportCard } from "./cards/RouteImportCard";
import { FreeRideCard } from "./cards/FreeRideCard";
import { MyRoutes } from "./lists/myroutes";
import { RouteCard } from "./cards/RouteCard";
import { RouteSettings, SummaryCardDisplayProps } from "./cards/types";
import { ActiveRideCount, DisplayType, IRouteList, RouteDetailUIItem, RouteAddSource, RouteListLog, RouteListSortOrder, RouteStartSettings, SearchFilter, SearchFilterOptions, SearchState } from "./types";
import { RoutesDbLoader } from "./loaders/db";
import { isPositive, valid } from "../../utils/valid";
import { getCountries  } from "../../i18n/countries";
import { RouteListObserver } from "./RouteListObserver";
import { ActiveImportCard } from "./cards/ActiveImportCard";
import { SelectedRoutes, score } from "./lists/selected";
import { AlternativeRoutes } from "./lists/alternatives";
import { getRepoUpdates, updateRepoStats } from "./utils";
import { useUserSettings } from "../../settings";
import { Injectable } from "../../base/decorators";
import { RouteSyncFactory } from "../sync/factory";
import { sleep } from "../../utils/sleep";
import { settleWithLimit } from "../../utils/settleWithLimit";
import { RouteDetailsQueue } from "./detailsQueue";
import { useAppsService } from "../../apps";
import { useAppState } from "../../appstate";
import { useRouteDownload } from "../download/service";
import { useUnitConverter } from "../../i18n";
import clone from "../../utils/clone";
import { IObserver } from "../../types";
import { usePreviewStore } from "../previews/store";
import { useRouteShapeStore } from "../shapes/store";
import type { RouteShape } from "../shapes/types";
import { useRouteLibraryScanner } from "../library/service";
import { useRouteSharingClient } from "../sharing/client/service";
import type { DescriptorTrigger } from "../sharing/client/types";
import { useIncyclistRoutesApi } from "../base/api/factory";
import { pascalCase } from "../../utils";
import { isMobileApp } from "../../utils/platform";
import { useFreeRideService } from "../free-ride";
import { RouteServerValidationError } from "../servers/errors";
import { checkRouteServer } from "../servers/probe";
import { useRouteServerStatus } from "../servers/status";
import { toSourceKey, toSourceLabel, validateRouteServerName, validateRouteServerUrl } from "../servers/validator";
import { ROUTE_API as ROUTE_API_KEY, DEFAULT_DOMAIN } from "../base/api/consts";
import type { RouteServerDownloadInfo, RouteServerNameResult, RouteServerProbeResult, RouteServerUrlResult } from "../servers/types";
import { deleteDownloadedVideo } from "../download/delete";
import { getDownloadFolder } from "../download/folder";
import { useContainerPaths } from "../../fileaccess/container/service";
import { containerMigration } from "../../fileaccess/container/migration";

const isMissingFolderError = (err:any):boolean => 
    err?.code==='ENOENT' || /ENOENT|does not exist/i.test(err?.message ?? '')


const SYNC_INTERVAL = 5* 60*1000
// routes of a removed server that are deleted at the same time
const DELETE_ROUTES_CONCURRENCY = 4

/** keeps logged measurements readable - they are calibration input, not exact quantities */
const round = (value:number, digits:number):number => {
    if (!Number.isFinite(value))
        return value
    const factor = 10**digits
    return Math.round(value*factor)/factor
}
const PRELOAD_DESKTOP = 20
const PRELOAD_MOBILE = 10

@Singleton
export class RouteListService  extends IncyclistService implements IRouteList {

    protected myRoutes: MyRoutes
    protected selectedRoutes: CardList<Route> 
    protected alternatives: CardList<Route> 
    protected routes: Array<Route>
    protected custom: Array<CardList<Route>>

    protected preloadObserver: PromiseObserver<void>
    protected observer: RouteListObserver

    protected initialized: boolean
    protected selectedRoute: Route
    protected startSettings: RouteStartSettings
    /** elevation smoothing level for the running ride, captured when the ride is started */
    protected sessionSmoothingLevel: number
    /** the ride copy of the selected route, built once per ride - see getRideRoute() */
    protected rideRoute: { source: Route, route: Route, appliedLevel: number }
    protected screenProps;    
    protected language
    protected api : RoutesApiLoader
    protected db: RoutesDbLoader
    protected createPreviewQueue: Array< {descr:RouteInfo,done:(file:string)=>void}>
    protected previewProcessing: PromiseObserver<void>
    protected filters: SearchFilter
    protected prevFilters: SearchFilter
    protected listTop: Record<DisplayType,number> = { list:undefined, tiles:undefined }
    protected displayType: DisplayType
    protected sortOrder: RouteListSortOrder
    protected filtersExpanded: boolean
    protected syncInfo:  {iv?: NodeJS.Timeout, observer?: Observer} 
    protected folderChecked = new Set<string>()
    protected currentView: 'list'|'grid'|'routes'
    protected stats
    /** routes that have, or had earlier in this app session, active rides - see onListRendered() */
    protected routesWithActiveRides: Set<string> = new Set()
    protected isListUpdatePaused: boolean = false
    protected cardLookup: Record<string,{ card:RouteCard, list:CardList<Route>}> = {}
    /** getDisplayProperties() result per card id, refreshed from the card's own 'update'/'redraw'
     *  event payload rather than recomputed on every searchRepo() call - see getSortedSearchCards() */
    protected cardPropsCache: Map<string,SummaryCardDisplayProps> = new Map()
    /** cards already wired to keep cardPropsCache fresh - avoids re-subscribing on every call */
    protected cardPropsSubscribed: Set<RouteCard> = new Set()
    /** the sorted card order from the last searchRepo(), reused while neither the underlying
     *  card set nor the persisted sort order (not the filters) has changed - see
     *  getSortedSearchCards() */
    protected detailsQueue: RouteDetailsQueue<RouteDetailUIItem>
    protected sortedSearchCache: { allCards:Array<RouteCard>, sortOrder:RouteListSortOrder, sortedCards:Array<RouteCard> }

    constructor () {
        super('RouteList')

        this.myRoutes = new MyRoutes('myRoutes','My Routes')
        this.selectedRoutes = new SelectedRoutes('selected','Selected For Me')
        this.alternatives = new AlternativeRoutes('alternaties','Alternatives')
        this.initialized = false;
        this.language = 'en'
        
        this.myRoutes.add( new RouteImportCard())
        this.myRoutes.add( new FreeRideCard())
        this.api = new RoutesApiLoader()
        this.db = new RoutesDbLoader()
        this.createPreviewQueue = []
        this.routes = []
        this.filters = this.getFilters()

        this.syncInfo = {}

        this.getRouteSyncFactory().setRouteList(this)
        this.handleConfigChanges()
        this.custom = []
    }


    // Getters && Setters
    setLanguage(language:string) {this.language = language}
    getLanguage():string {return this.language}
    getStartSettings():RouteStartSettings { return this.startSettings; }
    setStartSettings(settings:RouteStartSettings) {
        this.startSettings = settings

        // this is the moment the ride is started, so this is where the elevation smoothing level
        // is locked for the whole ride: every later change to the route's stored settings is
        // ignored until the next start.
        this.sessionSmoothingLevel = this.readSmoothingLevel(settings)
        this.rideRoute = undefined
    }
    getSelected():Route { return this.selectedRoute }
    setScreenProps(props) {this.screenProps = props }
    getScreenProps() { return this.screenProps}
    

    open():{observer:RouteListObserver,lists:Array<CardList<Route>>} {

        this.currentView = 'routes'

        try {
            this.logEvent( {message:'open route list'})
            const hasLists = this.getLists()?.length>0

            const emitStartEvent = async()=> {
                process.nextTick( ()=>{   
                    this.observer?.emit('started')
                })
                
            }
            const emitLoadedEvent = async()=> {
                this.resetLists()
                process.nextTick( ()=>{
                    this.emitLists('loaded')
                })
            }

            this.myRoutes.removeActiveImports()
  
    
            // selection already ongoing, return existing observer
            if (!this.observer) {
                this.observer = new RouteListObserver(this)
                emitStartEvent().catch( err=>{ this.logError(err,'open') })
            }

            // if preload has not been started yet, load data
            if (this.isStillLoading()) {
                const preload = this.preload()
                preload.start().then( emitLoadedEvent ).catch( err=>{ this.logError(err,'open') })
            }
            // if we are re-opening the page, ensure that no route is selected
            else if (this.initialized ) {
                this.unselect()
            }

            if (this.initialized && !hasLists)
                emitLoadedEvent().catch( err=>{ this.logError(err,'open') })

            this.subscribeStats()
            this.emit('opened', this.observer, this.stats===undefined )

            this.subscribeUnits()

                
        }
        catch (err) {
            this.logError(err,'open')
        }

        this.resetLists()
        this.getAppState().setPersistedState('page','routes')
        return {observer: this.observer, lists:this.getLists() }
    }

    // enforce redraw of cards if units have changed by user (metric<->imperial)
    // search() runs on every filter change: removing the previous subscription keeps it to a single one
    protected subscribeUnits() {
        const settings = this.getUserSettings()
        settings.stopNotifyOnChange('routeList')
        settings.requestNotifyOnChange('routeList','preferences.units').on('changed',this.redrawCards.bind(this))
    }

    protected redrawCards() {
        // the cards out of view aren't redrawn, and their cached properties have the old units
        this.cardPropsCache.clear()

        const lists = this.getLists()
        lists.forEach( list=> {
            const cards = list.getCards()
            cards.forEach( card => {
                if (card.getCardType()==='Route' && card.isVisible() ) {
                    const rc:RouteCard = card as RouteCard
                    rc.emitRedraw()
                }
                
            })
        })

        this.emitLists('updated')
    }

    private resetLists() {

        const screenProps = this.getScreenProps()??{}
        const maxVisible = screenProps.itemsFit? screenProps.itemsFit+1:0
        

        this.getLists(false)?.forEach(list => {
            list.getCards()?.forEach((card, idx) => {
                card.setInitialized(false)
                card.setVisible(idx<maxVisible);
            });
        });
    }

    close():void {
        try {
            this.logEvent( {message:'close route list'})
            this.emit('closed', this.observer )
            this.observer?.emit('stopped')
            this.observer?.reset()
            this.getUserSettings().stopNotifyOnChange('routeList')
   
            this.resetCards()   
        }
        catch(err) {
            this.logError(err, 'close')
        }
    }

    saveFilters(requestedFilters?:SearchFilter) {        
        if (!requestedFilters) {
            this.filters = {}
            const settingsFilter = {}
            const settings = this.getUserSettings()
            settings.set('preferences.search.filter',settingsFilter??null)
            return
        }

        this.filters = clone(requestedFilters)
        const settingsFilter = clone(requestedFilters)


        const [C] = this.getUnitConverter().getUnitConversionShortcuts()

        const Dist = (v) => {
            if (v?.value!==undefined && v.unit ) {
                return C(v.value,'distance',{from:v.unit,to:'m'})
            }
            return v
        }
        const El = (v) => {
            if (v?.value!==undefined && v.unit ) {
                return C(v.value,'elevation',{from:v.unit,to:'m'})
            }
            return v
        }

        if (settingsFilter.elevation) {
            const v = settingsFilter.elevation
            settingsFilter.elevation ={ min:El(v.min), max:El(v.max) }
        }
        if (settingsFilter.distance) {
            const v = settingsFilter.distance
            settingsFilter.distance ={ min:Dist(v.min), max:Dist(v.max) }
        }


        const settings = this.getUserSettings()
        settings.set('preferences.search.filter',settingsFilter??null)
    }

    getFilters():SearchFilter {
        try {
            if (!this.filters) {
                const settings = this.getUserSettings()
                this.filters = settings.get('preferences.search.filter',undefined)
                this.migrateSavedSourceFilter(this.filters)

                const [C,U] = this.getUnitConverter().getUnitConversionShortcuts()

                if (this.filters.elevation) {
                    const v = this.filters.elevation
                    const min = v.min===undefined ? undefined: { value:C( v.min,'elevation',{from:'m',digits:0}), unit:U('elevation') }
                    const max = v.max===undefined ? undefined: { value:C( v.max,'elevation',{from:'m',digits:0}), unit:U('elevation') }
                    this.filters.elevation = {min,max}                    
                }
                if (this.filters.distance) {
                    const v = this.filters.distance
                    const min = v.min===undefined ? undefined: { value:C( v.min,'distance',{from:'m',digits:1}), unit:U('distance') }
                    const max = v.max===undefined ? undefined: { value:C( v.max,'distance',{from:'m',digits:1}), unit:U('distance') }
                    this.filters.distance = {min,max}                    
                }


            }
        }
        catch { // ignore
            }

        return this.filters

    }

    /** earlier versions saved an app as pascalCase(key) ('Intervals'), the filter now offers its display name ('Intervals.icu') */
    private migrateSavedSourceFilter(filters?:SearchFilter) {
        if (!filters?.routeSource)
            return
        const apps = this.getAppsService().getApps()
        filters.routeSource = filters.routeSource.split('|').map( v=> {
            const app = apps.find( a=>pascalCase(a.key)===v )
            return app ? app.name : v
        }).join('|')
    }

    protected searchAgain() {
        return this.searchRepo(this.prevFilters)
    }

    search( requestedFilters?:SearchFilter ) {
        this.currentView = 'list'
        if (!this.initialized) {            
            this.preload();
        }


        const filters = requestedFilters || this.filters

        if (filters!==this.prevFilters) {
            this.prevFilters = filters
            this.saveFilters(filters)
            this.setListTop('list',0)
            this.setListTop('tiles',0)
        }

        const res = this.searchRepo(filters)

        this.subscribeStats()
        this.subscribeUnits()
        this.emit('opened', this.observer, this.stats===undefined )


        this.getAppState().setPersistedState('page','search')
        return res

    }

    /**
     * To be called by the UI once all rows/tiles of the route list are rendered and listen to the
     * updates of their card.
     *
     * The active ride counts can arrive before that, in which case the rows have missed the update.
     * Sends it again for the routes that have active rides, and for those that had some before: their
     * row might still show the previous count.
     */
    onListRendered():void {
        try {
            this.routesWithActiveRides.forEach( id => this.getCard(id)?.emitUpdate() )
        }
        catch(err) {
            this.logError(err,'onListRendered')
        }
    }

    getVisibleRoutes():Array<Route> {
        return this.routes.filter( r=>r.description && !r.description.isDeleted)
    }

    getAllAppRoutes( source:string ):Array<RouteInfo> {
        
        let routes = this.routes.map(r=>r.description)

        routes = this.applySourceFilter({routeSource:source},routes)
        return routes

    }

    getAllRoutes():Array<Route> {
        return this.routes
    }


    searchRepo( requestedFilters?:SearchFilter ):SearchState {
        if (!this.observer) {
            this.observer = new RouteListObserver(this)
        }

        try {

            const filters = requestedFilters ?? this.filters

            const {allCards, routes: sortedRoutes} = this.getSortedSearchCards()
            let routes:Array<SummaryCardDisplayProps> = sortedRoutes

            const units = this.getUnitConverter().getDefaultUnits()

            if (!filters) {                
                const cards = routes.map( r => this.getCard(r.id))
                return {routes,cards,filters,observer:this.observer,units}
            }

            if (!filters.includeDeleted) {
                routes = routes.filter( r =>  !r?.isDeleted)
            }



            routes = this.applyTitleFilter(filters, routes);
            routes = this.applyDistanceFilter(filters, routes);
            routes = this.applyElevationFilter(filters, routes);
            routes = this.applyCountryFilter(filters, routes);
            routes = this.applyContentTypeFilter(filters, routes);
            routes = this.applyRouteTypeFilter(filters, routes);
            routes = this.applySourceFilter(filters,routes) as SummaryCardDisplayProps[]

            // cards (tile view) must have the same order as routes (list view)
            const cardsById = new Map(allCards.map(c => [c.getId(), c]))
            const cards = routes.map(r => cardsById.get(r.id))

            return {routes,cards,filters,observer:this.observer,units}

        }
        catch(err) {
            this.logError(err,'search')
            return {routes:[], filters:{}, observer:this.observer}

        }
    }


    
    /**
     * Stores the current top position of the RouteList in the list component for a specified display type.
     * 
     * This value is used to restore the position when the RouteList is re-opened
     * 
     * If the first parameter is a number, it is interpreted as the top position and the current display type is used.
     * If the first parameter is a string (DisplayType), the top position is expected as the second parameter.
     * 
     * @param display The display type for which the top position is requested, or the top position itself.
     * @param [top] The top position of the first item in the list, if display is a DisplayType.
     * 
     * 
     * @example
     * // Set the top position for the "list" display type
     * routeListService.setListTop('list', 100);
     * 
     * // Set the top position for the currently selected display type
     * routeListService.setListTop(200);
     */
    setListTop(display: number|DisplayType, top?:number) {
        const displayType = typeof display === 'number' ? this.getDisplayType() : display
        const topValue = typeof display === 'number' ? display : top

        this.listTop[displayType] = topValue
    }

    /**
     * Retrieves the current top position of the RouteList for a specified display type.
     *
     * This value is used to restore the position when the RouteList is re-opened
     *
     * Defaults to the persisted display type (`getDisplayType()`), not the in-memory field
     * alone, so a caller that has not yet called `setDisplayType()` in this session still gets
     * the top position for the view the user will actually land on.
     *
     * @param display The display type for which the top position is requested.
     * @returns The top position of the first item in the list for the specified display type.
     */
    getListTop(display: DisplayType = this.getDisplayType()) {
        return this.listTop[display]
    }

    /**
     * Sets the display type for the RouteList.
     * 
     * This method updates the current display type, which determines how the list is presented.
     * 
     * @param displayType The display type to be set.
     */

    setDisplayType(displayType:DisplayType) {
        this.displayType = displayType
        this.getUserSettings().set('preferences.routeListDisplayType', displayType)        
    }

    getDisplayType():DisplayType {
        return this.displayType ??  this.getUserSettings().get('preferences.routeListDisplayType', 'list')
    }

    /**
     * Sets the persisted sort order for the route list.
     *
     * @param sortOrder The sort order to be set.
     */
    setSortOrder(sortOrder:RouteListSortOrder) {
        this.sortOrder = sortOrder
        this.getUserSettings().set('preferences.routeListSortOrder', sortOrder)
    }

    /**
     * Retrieves the persisted sort order for the route list, defaulting to `'suggested'`.
     *
     * @returns The current sort order.
     */
    getSortOrder():RouteListSortOrder {
        return this.sortOrder ?? this.getUserSettings().get('preferences.routeListSortOrder', 'suggested')
    }

    /**
     * Sets whether the route list's filter panel is persisted as expanded or collapsed.
     *
     * @param expanded Whether the filter panel should be expanded.
     */
    setFiltersExpanded(expanded:boolean) {
        this.filtersExpanded = expanded
        this.getUserSettings().set('preferences.routeListFiltersExpanded', expanded)
    }

    /**
     * Retrieves whether the route list's filter panel is persisted as expanded, defaulting to
     * `false` (collapsed).
     *
     * @returns Whether the filter panel should be shown expanded.
     */
    getFiltersExpanded():boolean {
        return this.filtersExpanded ?? this.getUserSettings().get('preferences.routeListFiltersExpanded', false)
    }

    /**
     * checks if the preload is still ongoing
     * 
     * @returns true, if the preload is still ongoing, false otherwise
     */
    isStillLoading():boolean { 
        return !!this.preloadObserver
    }


    getFilterValue(filters: SearchFilter, scope:'distance'|'elevation', minMax:'min'|'max'):number {
        if (!filters)
            return
        const obj = filters[scope]
        if (!obj)
            return;
        const v = obj[minMax]
        if (v===undefined || v===null )
            return 
        if (typeof v==='number')
            return v

        if (v.value!==undefined && v.unit) {
            return this.getUnitConverter().convert(v.value,scope,{from:v.unit,to:'m'})
        }
        return
    }

    stopSearch():void {        
        try {
            this.observer.reset()
        }
        catch(err) {
            this.logError(err,'stopSearch')
        }
    }

    getFilterOptions(filters:SearchFilter={}): SearchFilterOptions {

        let countries = []
        let contentTypes = []
        let routeTypes = []
        let routeSources = []
        let routeSourceLabels = {}

        try {
            countries = this.getFilterCountries(filters);
            contentTypes = this.getFilterContentTypes(filters);
            routeTypes = this.getFilterRouteTypes(filters)
            routeSources = this.getFilterRouteSources(filters)
            routeSourceLabels = this.getFilterRouteSourceLabels(filters)
        }
        catch (err) {
            this.logError(err,'getFilterOption')
        }
        return {countries,contentTypes,routeTypes,routeSources,routeSourceLabels}
    }

    onResize() {
        try {
            this.resetCards()
        }
        catch(err) {
            this.logError(err,'onResize')
        }

    }

    onCarouselInitialized(list:CardList<Route>, item,itemsInSlide) {
        try {
            list.getCards().forEach( (card,idx) => {
                card.setVisible(idx<item+itemsInSlide)
                card.setInitialized(true)
            })

            // after 100ms set next items to visible
            setTimeout ( ()=>{ 
                list.getCards().forEach( (card) => { 
                    card.setVisible(true)
                })
            },100)

        }
        catch(err) {
            this.logError(err,'onCarouselInitialized')
        }
        
    }

     
    onCarouselUpdated(list) {

        try {

            list.getCards().forEach( (card) => {          
                card.setVisible(true)
            })



        }
        catch(err) {
            this.logError(err,'onCarouselUpdated')
        }

    }


    /**
     * triggers the loading of the routes from local repo
     * 
     * This method should be called by the UI as soon as possible to reduce loading time for the user
     * 
     * @returns observer that indicates an ongoing preload
     * 
     * Besides the events signalled by the returned Observer, the following events are signalled
     * on the service observer:
     * 
     * @emits loading   list is being loaded
     * @emits loaded    loading has been completed, provides lists as parameter
     */
    preload():PromiseObserver<void> {

        if (this.preloadObserver) {
            return this.preloadObserver
        }

        try {
            this.logEvent( {message:'preload route list'})
            if (!this.isStillLoading()) {
                const promise = this.loadRoutes()
                this.preloadObserver = new PromiseObserver<void>( promise )
    
                this.preloadObserver.start()
                    .then( ()=> {
                        this.initialized = true

                        this.logEvent( {message:'preload route list completed'})
                        this.updateRepoStats()
                        return sleep(0).then ( ()=>{
                            delete this.preloadObserver
                            this.emit('load-done')
                            this.emitLists('loaded',{log:true})
                        })
                    })
                    .catch( (err)=> {
                        this.logError(err,'preload')
                        this.preloadObserver?.stop()
                        return sleep(0).then( ()=>{
                            delete this.preloadObserver
                            this.emit('load-done')
                        })
                    })
                    .catch( err=>{ this.logError(err,'preload') })
            }


        }
        catch(err) {
            this.logError(err,'preload')
            this.preloadObserver?.stop()
            sleep(0).then( ()=>{delete this.preloadObserver}).catch( err=>{ this.logError(err,'preload') })
        }
        return this.preloadObserver
    }

    getLists(forUi:boolean=true):Array<CardList<Route>> {
        try {
            if (forUi && (!this.initialized))
                return null;

            const lists:Array<CardList<Route>> = [ this.myRoutes ]
            if ( this.selectedRoutes?.length>0) 
                lists.push(this.selectedRoutes)
            this.custom.forEach( (l)=>{
                if ( this.getAppsService().isEnabled(l.getId(),'RouteDownload') &&  l.length>0)
                    lists.push(l)
            })
            if ( this.alternatives?.length>0) 
                lists.push(this.alternatives)

            return lists

        }
        catch(err) {
            this.logError(err,'getLists')
            return [ this.myRoutes]
        }

    }




    async getRouteDetails(id:string, expectLocal=false, trigger:DescriptorTrigger='details'):Promise<RouteDetailUIItem> {
        try {
            const route = this.getVisibleRoutes().find( r => r.description.id===id)
            if (!route) 
                return;

            if (expectLocal && route.description.requiresDownload && !route.description.isDownloaded) {
                return;
            }

            if (!route.details) {
                await this.loadRouteDetails(route, id, trigger);
            }

            this.backfillRouteShape(route)
            this.verifyRouteCountry(route);
            const [C,U] = this.getUnitConverter().getUnitConversionShortcuts()

            const distance = route.details?.distance??route.description?.distance
            const elevation = route.details?.elevation??route.description?.elevation

            const totalDistance = distance===undefined ? undefined : {value: C(distance,'distance'), unit:U('distance')}
            const totalElevation = elevation===undefined ?  undefined : {value: C(elevation,'elevation'), unit:U(elevation) }

            return {...route.details, totalDistance, totalElevation}
        }
        catch(err) {
            this.logError(err,'getRouteDetails',{id})
        }
    }

    /**
     * Requests the details of a route for a list row or tile - a bounded, de-duplicated and
     * cancellable front door to {@link getRouteDetails}.
     *
     * At most a few loads run at once, requests for a route that is already queued or loading
     * share that one load, and a request that is cancelled before its turn never runs. Use it
     * where many rows ask for details at the same time (scrolling a long list); a single caller
     * that needs the details right away can keep calling {@link getRouteDetails}.
     *
     * @param id the route id
     * @param onResult called with the details, or `undefined` if they could not be loaded; not
     *                 called once the request has been cancelled
     * @returns a function that cancels the request
     */
    requestRouteDetails(id:string, onResult:(details?:RouteDetailUIItem)=>void):()=>void {
        try {
            this.detailsQueue ??= new RouteDetailsQueue<RouteDetailUIItem>( (routeId:string) => this.getRouteDetails(routeId, false, 'list') )
            return this.detailsQueue.request(id, onResult)
        }
        catch(err) {
            this.logError(err,'requestRouteDetails',{id})
            return () => {}
        }
    }


    /**
     * Loads the decimated preview shape of a route - one small record, not the route's details.
     *
     * A card whose shape is resident already carries it in its summary display props
     * (`shape`), so this is only needed for a row whose props have no shape yet. Once loaded,
     * the shape stays resident and the card is updated, so every later render gets it
     * synchronously through the props.
     *
     * @param id route id
     * @returns the shape, or `undefined` if none is stored for this route yet - the row then
     *          falls back to {@link getRouteDetails}, which creates it
     */
    async loadRouteShape(id:string):Promise<RouteShape|undefined> {
        try {
            const store = this.getRouteShapeStore()
            if (store.get(id))
                return store.get(id)

            const shape = await store.load(id)
            if (shape)
                this.getCard(id)?.emitUpdate()
            return shape
        }
        catch(err) {
            this.logError(err,'loadRouteShape',{id})
        }
    }

    getRouteDescription(id:string) {
        try {
            if (!id) return undefined
            return this.getVisibleRoutes().find( r => r.description.id===id)?.description
        }
        catch(err) {
            this.logError(err,'getRouteDescription',id)
        }
    }
    getRoute(id:string) {
        try {
            if (!id) return undefined
            return this.getVisibleRoutes().find( r => r.description.id===id)
        }
        catch(err) {
            this.logError(err,'getRoute',id)
        }
    }

    /**
     * Provides the route copy that a ride should actually be ridden against.
     *
     * Every ride-time consumer - position tracking, the video segments, the elevation program
     * uploaded to devices that need one, and the activity - must agree on exactly the same
     * points, so they all take their copy from here rather than cloning the selected route
     * themselves.
     *
     * Without an id the copy of the currently selected route is returned. It is built on the
     * first call after the ride was started and kept for the rest of the ride, so the elevation
     * profile can not change underneath a running ride.
     *
     * With an id the copy of that route is built on the spot. This is the chained-segment case:
     * the level applied is the one captured at the start of the ride, never the segment's own
     * stored level, so riding a chain can not overwrite what the user chose for a later segment.
     *
     * @param id  id of the route to build the copy for; the selected route if omitted
     * @returns a copy of the route, never the route itself
     */
    getRideRoute(id?:string):Route {
        if (id!==undefined)
            return this.buildRideRoute(this.getRoute(id)).route

        const selected = this.getSelected()
        // deliberately not `this.rideRoute?.source !== selected` (Sonar S1940): when nothing has
        // been selected yet, both sides are undefined and optional-chaining would read that as
        // "unchanged", skipping the build below and returning `this.rideRoute.route` while
        // `this.rideRoute` is still unset - see "is nothing when nothing is selected"
        if (!this.rideRoute || this.rideRoute.source!==selected) {
            const {route, level} = this.buildRideRoute(selected)
            this.rideRoute = { source: selected, route, appliedLevel: level }
            this.logNoiseStats(selected)
        }

        return this.rideRoute.route
    }

    /**
     * The elevation smoothing level actually applied to this ride's route copy - never the level
     * the user requested, see buildRideRoute(). 0 when nothing was smoothed, including when
     * nothing is selected.
     *
     * Calls getRideRoute() itself (memoised, so this is free) rather than reading the cached
     * value directly, so there is no ordering dependency on the ride copy having been built yet.
     */
    getAppliedSmoothingLevel():number {
        this.getRideRoute()
        return this.rideRoute?.appliedLevel ?? 0
    }


    async getSelectedRouteDetails():Promise<RouteApiDetail> {
        try {
            const selected = this.getSelected()
            if (selected.details)
                return selected.details;
    
            return this.getRouteDetails(selected.description.id)
    
        }
        catch(err) {
            this.logError(err,'getSelectedRouteDetails')
        }
    }

    unselect() {

        this.selectedRoute = null
        this.startSettings = null;
        this.sessionSmoothingLevel = undefined
        this.rideRoute = undefined

        this.observer?.emit('selected', null)
    }

    select(route:Route) {
        this.selectedRoute = route
        this.observer?.emit('selected', route)
    }

    selectCard(card:Card<Route>) {
        this.selectedRoute = card.getData()
        
    }
    unselectCard(card:Card<Route>) {
        if ( this.selectedRoute === card.getData())
            this.selectedRoute = undefined
    }

    import( info:FileInfo|Array<FileInfo>, props?:{ retry?:ActiveImportCard, importId?:string, observer?:IObserver}):void {
        try {
            const files = Array.isArray(info) ? info : [info]

            const importCards: Array<ActiveImportCard> = []
            const {retry, importId,observer} = props??{}

            if (!retry && !importId) {
                files.forEach( (file)=>{
                    if (!file)
                        return;

                    const card = this.addImportCard(file)
                    importCards.push(card)
                    this.emitLists('updated')
                })
            }
            else if (retry) {
                importCards.push(retry)
            }


            files.forEach( (file,idx)=>{
                const importCard = importId? null : importCards[idx]
                this.importOneFile(file, importCard, importId, observer).catch( err=>{ this.logError(err,'import') })
            })
    

        }
        catch(err) {
            this.logError(err,'import',info)
        }
    }
    pauseListUpdates() {
        this.isListUpdatePaused = true
    }
    resumeListUpdates() {
        this.isListUpdatePaused = false        
    }

    emitLists( event:'loaded'|'updated',props?:{log?:boolean, source?:'user'|'system'}) {

        if (this.isListUpdatePaused)
            return

        try {

            const {log,source='user'} = props??{}

            if (this.currentView === 'grid'||this.currentView ==='list') {
                const d = this.searchAgain()
                this.observer.emit(event,d,source)
                return;
            }

            if (log) {
                const logs = this.createRoutesLogEntry(true)??{}
                this.logEvent({message:`RoutesList ${event}`, ...logs})
        
            }


            const lists = this.getLists()
           
            if (this.observer)
                this.observer.emit(event,lists,source)
    
        }
        catch(err) {
            this.logError(err,'emitLists',event)

        }
    }


    getCard(id:string):RouteCard {
        const res = this.findCard(id)
        return res?.card
    }

    // card has already removed itself from the list and needs to be re-added (most likely on MyRoutes)
    addCardAgain(card:RouteCard) {        
        const route = card.getData()        
        const list = this.selectList(route)
        list.add( card)
        card.enableDelete(list.getId()==='myRoutes')
        card.setList(list)
        this.emitLists('updated',{log:true})                

    }

    /**
     * Returns `true` if any route in the current route list has a `sourceTreeUri` or
     * `videoUrl` matching the given URI.
     *
     * Used by `RouteLibraryScannerService` to populate the `alreadyImported` flag on
     * a discovered route before the ingest phase begins.
     *
     * @param uri URI to check against each route's `sourceTreeUri` and `videoUrl` fields.
     */
    existsBySourceUri(uri: string): boolean {
        try {
            return this.routes.some(r =>
                r.description?.sourceTreeUri === uri ||
                r.description?.videoUrl === uri
            )
        }
        catch(err) {
            this.logError(err,'existsBySourceUri',{uri})
            return false;
        }
    }    

    /**
     * Returns `true` if any route in the current route list has a `sourceTreeUri` or
     * `videoUrl` matching the given URI.
     *
     * Used by `RouteLibraryScannerService` to populate the `alreadyImported` flag on
     * a discovered route before the ingest phase begins.
     *
     * @param uri URI to check against each route's `sourceTreeUri` and `videoUrl` fields.
     */
    getBySourceUri(uri: string): Route {
        try {
            return this.routes.find(r =>
                r.description?.sourceTreeUri === uri ||
                r.description?.videoUrl === uri
            )
        }
        catch(err) {
            this.logError(err,'getBySourceUri',{uri})
        }
    }    


    isFreeRideSupported():boolean {
        return this.getFreeRideService().isInitialized()
    }

    /**
     * Same as isFreeRideSupported(), but if the Free Ride service is not initialized (e.g. Overpass was
     * unavailable at startup) it tries to initialize it again. To be used when the user asks for a free ride.
     */
    async ensureFreeRideSupported():Promise<boolean> {
        return await this.getFreeRideService().ensureInitialized()
    }


    /**
     * Adds an in-memory `Route` object to the route lists and emits a list-updated event.
     *
     * @param route Route to add.
     * @param source Whether the addition originated from a user action or the system.
     */

    public addRoute(route:Route,source:RouteAddSource='system'):void {
        try {
            if (this.addRouteToLists(route,source))
                this.emitLists('updated',{source: source==='user' ? 'user':'system'})
            this.emit('routes-added')
        }
        catch(err:any) {
            this.logError(err,'addRoute')
        }
    }

    /**
     * Adds many routes with one `updated` event. A route that is already known is refreshed in
     * place (and its card told to redraw).
     */
    public addRoutes(routes:Array<Route>, source:RouteAddSource='system'):void {
        try {
            let added = false
            routes.forEach( route => {
                const known = this.getRoute(route.description.id)
                added = this.addRouteToLists(route,source) || added
                if (known)
                    this.findCard(known)?.card?.emitUpdate()
            })
            if (added)
                this.emitLists('updated',{source: source==='user' ? 'user':'system'})
            this.emit('routes-added')
        }
        catch(err:any) {
            this.logError(err,'addRoutes')
        }
    }

    /** Persists the description (and the details, if the route has them) of a route. A failure is logged, never thrown. */
    public async saveRoute(route:Route, enforceDetails:boolean=false):Promise<void> {
        try {
            await this.db.save(route, enforceDetails)
        }
        catch(err:any) {
            this.logError(err,'saveRoute')
        }
    }

    /**
     * Sets the `linkSources` marker of routes (the paired computers that offer the route's video).
     * Only that field of the description changes: the details of a route are not loaded or written,
     * a route whose marker is unchanged is not touched, and the descriptions are persisted with one
     * write. No card is updated: the caller refreshes the availability of the routes it knows changed.
     * A failure is logged, never thrown.
     *
     * @returns the number of routes that were changed
     */
    public updateLinkSources(updates:Array<{id:string, linkSources:string[]}>):number {
        try {
            const changed:Array<Route> = []
            const byId = new Map(this.routes.map( r=>[r.description?.id,r] as const))
            for (const {id,linkSources} of updates) {
                const route = byId.get(id)
                if (!route)
                    continue
                const current = route.description.linkSources ?? []
                if (current.length===linkSources.length && current.every( (l,i)=>l===linkSources[i]))
                    continue
                if (linkSources.length>0)
                    route.description.linkSources = [...linkSources]
                else
                    delete route.description.linkSources
                changed.push(route)
            }
            if (changed.length>0)
                this.db.saveDescriptions(changed)
            return changed.length
        }
        catch(err:any) {
            this.logError(err,'updateLinkSources')
            return 0
        }
    }

    /**
     * Removes a route that was created from a computer's catalog: its description, details and card.
     * No user setting or file of the user is touched.
     *
     * @returns false if the route could not be removed (logged, never thrown)
     */
    public async removeSharedRoute(route:Route):Promise<boolean> {
        try {
            const id = route.description.id
            const current = this.routes.find( r=>r.description?.id===id)
            if (current && !current.description?.linkShared)
                return false
            const card = this.findCard(id)?.card
            if (card) {
                await card.delete({enforced:true,source:'system'}).wait()
                return true
            }
            await this.db.delete(route)
            this.forgetRoute(id)
            return true
        }
        catch(err:any) {
            this.logError(err,'removeSharedRoute')
            return false
        }
    }

    protected updateCountryIfMissing(route:Route):void {
        if (route.description.country || !isPositive(route.points?.length))
            return

        this.logEvent({message:'route update required (country)',route:route.title})
        route.updateCountryFromPoints()
            .then( (updated)=> {
                if (updated) {
                    this.logEvent({message:'route updated (country)',route:route.title,country:route.description?.country})
                    const saved = this.db.save(route,false)
                    const cardInfo = this.findCard(route)
                    cardInfo?.card?.emitUpdate()
                    return saved
                }
            })
            .catch( err=>{ this.logError(err,'addRoute') })
    }

    /** @returns true if the lists changed and an `updated` event is due */
    protected addRouteToLists(route:Route,source:RouteAddSource):boolean {
        // route already present
        // tombstoned routes are part of the lookup: a route of the user must never be shadowed or duplicated
        const existing = this.routes.find( r=>r.description?.id===route.description.id && (source!=='system' || !r.description?.isDeleted || !!route.description?.linkShared))

        // a route created from a paired computer's catalog never touches a route that is not such a placeholder
        if (existing && route.description?.linkShared && !existing.description?.linkShared)
            return false

        if (existing ) {
            const wasDeleted = existing.description?.isDeleted
            // the real route arrived after its placeholder: nothing of the placeholder (details, source) may stay
            if (existing.description?.linkShared && !route.description?.linkShared)
                existing.details = undefined
            existing.replace(route)

            // a system update refreshes a route in place; an explicit user import must also
            // leave the route visible - revive a tombstoned route or one whose card is detached
            if (source==='system' || (!wasDeleted && this.hasAttachedCard(existing))) {
                return false
            }
            route = existing
        }
        else {
            this.routes.push(route)
        }
        if (route.description?.isDeleted) {
            return false
        }

        if (!route.description?.isDeleted) {
            if (source==='user') {
                this.logEvent({message:'route added', route:route.description.title, source: route.description.source})
            }

            this.updateCountryIfMissing(route)
        }

        const list = this.selectList(route)

        const card = new RouteCard(route,{list})

        this.cardLookup[route.description.id] = { card, list};

        card.verify()
        list.add( card)
        if ( list.getId()==='myRoutes')
            card.enableDelete(true)    
        
        return true
    }

    /**
     * Drops a route from the in-memory state after its last persisted copy was removed
     * (local route hard-deleted), so a later import of the same file is treated as new.
     */
    forgetRoute(target:Route|string):void {
        const id = typeof target==='string' ? target : target?.description?.id
        if (!id)
            return
        const card = this.cardLookup[id]?.card
        this.routes = this.routes.filter( r=> r.description?.id!==id)
        delete this.cardLookup[id]
        this.cardPropsCache.delete(id)
        if (card)
            this.cardPropsSubscribed.delete(card)
        this.sortedSearchCache = undefined
    }

    async createPreview( descr:RouteInfo) {

        try {
            const routesApi = this.getIncyclistRoutesApi().create() 
            const res = await Promise.allSettled([
                routesApi.getRoutePreview(descr.id),
                routesApi.getRoutePreview(descr.originalName||descr.title)
            ])

            const previewUrl = (res[0].status==='fulfilled' ? res[0].value:undefined) ?? 
                               (res[1].status==='fulfilled' ? res[1].value:undefined)
            if (previewUrl) {
                descr.previewUrl = previewUrl
                return;
            }

            this.logEvent({message:'preview not found',title:descr.originalName||descr.title, id: descr.id})


        }
        catch (err){
            this.logError(err,'createPreview')            
        }
        
        // As we would be overloading ffmpeg by creating multiple screenshots
        // at the same time, we are queueing the requests        
        return new Promise( done => {
            this.createPreviewQueue.push( {descr,done} )
            this.processPreviewQueue()
    
        })
    }


    findCard(target:Route|string):{ card:RouteCard, list:CardList<Route>} {
        
        try {
            let id:string;
            let legacyId;
            if (typeof target==='string') {
                id = target
            }
            else {
                const route = target
                id = route?.description?.id
                legacyId = route?.description?.legacyId
            }

            if (!id && !legacyId) {
                return;
            }

            const res = this.cardLookup[id] 
            if (res?.card) {
                return res
            }



            let card =this.myRoutes.getCards().find(c=>c.getData()?.description?.id===id || c.getData()?.description?.legacyId===id ) as RouteCard
            if (card)
                return {card,list:this.myRoutes}

            if (legacyId) {
                const legacyCard =this.myRoutes.getCards().find(c=>c.getData()?.description?.id===legacyId ) as RouteCard
                if (legacyCard) {
                    this.myRoutes.remove(legacyCard)
                    const idx = this.routes.findIndex( r => r?.description?.id===legacyId && !r?.description?.isDeleted)
                    if (idx!==-1) {
                        this.routes.splice(idx,1)
                    }
                    return
                }
            }
        
            const lists = [this.selectedRoutes,this.alternatives, ...this.custom??[] ]         
            for (const list of lists) {
                card = list.getCards().find(c=>c.getData()?.description?.id===id) as RouteCard
                if (card)
                    return {card,list}
            }
        }
        catch (err) {
            this.logError(err,'findCard',{target})
        }
    }

    // External Routes API helpers
    getExternalApiProviders() : Map<string,string>|null{
        const obj = this.getUserSettings().getValue('routes.servers',null)
        if (!obj)
            return null
        return new Map(Object.entries(obj));
    }

    /**
     * Checks a name for a new route server against the allowlist and against reserved sources
     * (Local, Incyclist, every app) and the servers that already exist.
     */
    validateExternalApiProviderName(name:string):RouteServerNameResult {
        return validateRouteServerName(name, {
            existingNames: Array.from(this.getExternalApiProviders()?.keys() ?? []),
            reservedNames: this.getReservedSourceNames()
        })
    }

    /**
     * Checks the address for a new route server
     *
     * @param url address as typed by the user
     * @param props.allowsLocalHttp  whether `http://` is accepted for home-network hosts (platform capability)
     */
    validateExternalApiProviderUrl(url:string, props:{allowsLocalHttp?:boolean}={}):RouteServerUrlResult {
        return validateRouteServerUrl(url, {
            allowsLocalHttp: props.allowsLocalHttp,
            existingServers: this.getExistingServers(),
            builtInUrls: this.getBuiltInRouteApiUrls()
        })
    }

    /**
     * Checks that a candidate address is a route server, without saving it.
     *
     * @param url              address (as returned by validateExternalApiProviderUrl)
     * @param httpFallbackUrl  `http://` variant to try once if `url` could not be reached (home network, no scheme typed)
     */
    async probeExternalApiProvider(url:string, httpFallbackUrl?:string):Promise<RouteServerProbeResult> {
        return await checkRouteServer(url, httpFallbackUrl)
    }

    /**
     * Adds a route server. Name and address are checked again against the same rules that the
     * settings use, so invalid input never reaches the settings.
     *
     * The platform capability for home-network `http://` is deliberately not part of this check,
     * only the format and home-network rules are.
     *
     * @param props.origin  where the user added it from (for the log)
     * @param props.via     whether the address was picked from the list of known servers or typed (for the log)
     * @throws RouteServerValidationError if name or address are not valid
     * @returns the name and address as they were stored
     */
    addExternalApiProvider(key:string, url: string, props:{origin?:'settings'|'import', via?:'known'|'manual'}={}):{name:string, url:string} {
        const name = this.validateExternalApiProviderName(key)
        if (!name.valid)
            throw new RouteServerValidationError('name', name.code, name.message)

        const address = this.validateExternalApiProviderUrl(url, {allowsLocalHttp:true})
        if (!address.valid)
            throw new RouteServerValidationError('url', address.code, address.message)

        this.getUserSettings().set(`routes.servers.${name.name}`,address.url)
        this.getIncyclistRoutesApi().invalidate(name.name)
        this.logEvent({message:'route server added', key:name.name, host:address.host, isLocal:address.isLocal, isUnencrypted:address.isUnencrypted, origin:props.origin, via:props.via})
        return {name:name.name, url:address.url}
    }

    deleteExternalApiProvider(key:string) {
        this.getUserSettings().set(`routes.servers.${key}`,null)
        this.getIncyclistRoutesApi().invalidate(key)
        this.getRouteServerStatus().remove(key)
        this.logEvent({message:'route server removed', key})
    }

    /**
     * Loads the routes of one route server right away (e.g. after it was added), so that they
     * appear in the list without restarting the app.
     *
     * @returns resolves when the routes of the server have been processed
     */
    loadExternalApiProvider(key:string):Promise<void> {
        return new Promise<void>( done => {
            const observer = this.api.loadServer(key)
            observer.on('route.added', this.addFromApi.bind(this))
            observer.on('route.updated', this.update.bind(this))
            observer.once('done', ()=>{ this.emit('api-reload-done'); done() })
            observer.once('stopped', ()=>{ this.emit('api-reload-done'); done() })
        })
    }

    /** Number of routes of a route server that are in the route list (deleted routes are not counted) */
    getExternalApiProviderRouteCount(key:string):number {
        return this.getRoutesOfServer(key).filter( r=>!r.description?.isDeleted ).length
    }

    /**
     * Number of routes of a route server, and how many of these have a downloaded video (and how large these are)
     */
    async getExternalApiProviderDownloadInfo(key:string):Promise<RouteServerDownloadInfo> {
        const routes = this.getRoutesOfServer(key).filter( r=>!r.description?.isDeleted )
        const downloaded = routes.filter( r=>r.description?.isDownloaded )

        let downloadedBytes: number|undefined = 0
        for (const route of downloaded) {
            const size = await this.getVideoFileSize(route)
            if (size===undefined) {
                downloadedBytes = undefined
                break
            }
            downloadedBytes += size
        }

        return { routeCount:routes.length, downloadedCount:downloaded.length, downloadedBytes }
    }

    /**
     * Deletes all routes of a route server from the route list and the repository, including their downloaded video files
     *
     * @returns the number of routes that were deleted and the number that could not be deleted
     */
    async deleteExternalApiProviderRoutes(key:string):Promise<{deleted:number, failed:number}> {
        const routes = this.getRoutesOfServer(key)
        const results = await settleWithLimit(routes, DELETE_ROUTES_CONCURRENCY, route => this.deleteRouteForServer(route))

        let deleted = 0
        let failed = 0
        results.forEach( (res,idx) => {
            if (res.status==='fulfilled') {
                deleted++
                return
            }
            failed++
            this.logError(res.reason,'deleteExternalApiProviderRoutes',{server:key, id:routes[idx].description?.id})
        })

        this.logEvent({message:'route server routes removed', key, deleted, failed})
        this.emitLists('updated',{log:true,source:'user'})
        return {deleted, failed}
    }

    // ----- protected and private below this -------

    protected getExistingServers():Record<string,string> {
        return this.getUserSettings().getValue('routes.servers',null) ?? {}
    }

    /** names that can not be used for a route server: Local, Incyclist and every app (key and display name), connected or not */
    protected getReservedSourceNames():Array<string> {
        const apps = this.getAppsService().getApps()
        return ['Local','Incyclist', ...apps.flatMap( a=>[a.key,a.name])]
    }

    protected getBuiltInRouteApiUrls():Array<string> {
        const settings = this.getUserSettings()
        const domain = settings.getValue('DOMAIN',DEFAULT_DOMAIN)
        const urls = [`https://dlws.${domain}/api/v1/routes`]
        const override = settings.getValue(ROUTE_API_KEY,undefined)
        if (typeof override==='string')
            urls.push(override)
        return urls
    }

    protected getRoutesOfServer(key:string):Array<Route> {
        const id = toSourceKey(key)
        return (this.routes??[]).filter( r=> r.description?.apiServer && toSourceKey(r.description.apiServer)===id )
    }

    /** the path of the local video file of a route, in the form that the fs binding expects (decoded, absolute POSIX paths keep their leading slash) */
    protected getVideoFilePath(route:Route):string|undefined {
        return fileUrlToPath(route.description?.videoUrl)
    }

    protected async getVideoFileSize(route:Route):Promise<number|undefined> {
        const path = this.getVideoFilePath(route)
        if (!path)
            return undefined

        try {
            const bindings = this.getBindings()
            const stat = await bindings?.fs?.stat?.(path)
            if (typeof stat?.size==='number')
                return stat.size

            const availability = await bindings?.fileAccess?.getAvailability?.(path)
            return availability?.sizeBytes
        }
        catch {
            return undefined
        }
    }

    protected async deleteRouteForServer(route:Route):Promise<void> {
        const id = route.description.id
        const card = this.findCard(id)?.card

        if (card) {
            if (route.description.isDownloaded)
                await card.deleteDownload()
            await card.delete({enforced:true,source:'user'}).wait()
            return
        }

        // route without a card (not shown in any list): remove it from the repository directly
        if (route.description.isDownloaded)
            await deleteDownloadedVideo(route.description, event => this.logEvent(event))
        await this.db.delete(route)
        this.forgetRoute(id)
    }

    private applyRouteTypeFilter(filters: SearchFilter, routes: SummaryCardDisplayProps[]) {
        if (filters.routeType) {
            const loop = filters.routeType === undefined || filters.routeType === 'Loop';
            const p2p = filters.routeType === undefined || filters.routeType === 'Point to Point';
            routes = routes.filter(r => (loop && r.isLoop) || (p2p && !r.isLoop));
        }
        return routes;
    }

    private applySourceFilter(filters: SearchFilter, routes: RouteInfo[]) {
        if (filters.routeSource) {
            const local = filters.routeSource==='Local'
            const internal = filters.routeSource==='Incyclist';
            const sources = new Set(filters.routeSource.split('|').map( v=>this.resolveSourceKey(v) ))
            //const sources = [ ...this.getAllExternalRouteSources(), ...this.getAllAppSources()]
            
            routes = routes.filter(r => 
                (r.source===undefined && !r.isLocal && internal) ||  
                (r.source===undefined && r.isLocal && local) ||                  
                (r.source && !internal && sources.has(toSourceKey(r.source)))
            );
        }
        return routes;
    }

    private applyContentTypeFilter(filters: SearchFilter, routes: SummaryCardDisplayProps[]) {
        if (filters.contentType) {
            const video = filters.contentType === undefined || filters.contentType === 'Video';
            const gpx = filters.contentType === undefined || filters.contentType === 'GPX';
            const world = filters.contentType === '3D';
            routes = routes.filter(r => (video && r.hasVideo) || (gpx && !r.hasVideo && !r.hasWorld) || (world && r.hasWorld));
        }
        return routes;
    }

    private applyCountryFilter(filters: SearchFilter, routes: SummaryCardDisplayProps[]) {
        if (filters.country) {
            const iso = filters.country === 'Unknown' ? undefined : getCountries().getIsoFromCountry(filters.country);
            routes = routes.filter(r => r.country === iso);
        }
        return routes;
    }


    private applyElevationFilter(filters: SearchFilter, routes: SummaryCardDisplayProps[]) {

        const elevationMin = this.getFilterValue(filters,'elevation','min')
        const elevationMax = this.getFilterValue(filters,'elevation','max')

        if (elevationMin!==undefined)
            routes = routes.filter(r => r.elevation >= elevationMin);

        if (elevationMax!==undefined)
            routes = routes.filter(r => r.elevation <= elevationMax);
        return routes;
    }

    private applyDistanceFilter(filters: SearchFilter, routes: SummaryCardDisplayProps[]) {
        const distanceMin = this.getFilterValue(filters,'distance','min')
        const distanceMax = this.getFilterValue(filters,'distance','max')

        if (distanceMin!==undefined)
            routes = routes.filter(r => r.distance >= distanceMin);

        if (distanceMax!==undefined)
            routes = routes.filter(r => r.distance <= distanceMax);
        return routes;
    }

    private applyTitleFilter(filters: SearchFilter, routes: SummaryCardDisplayProps[]) {
        if (filters.title?.length) {
            routes = routes.filter(r => r.title?.toUpperCase()?.includes(filters.title.toUpperCase()));
        }
        return routes;
    }

    /**
     * Builds the route set used to compute the available options for one filter dimension:
     * every OTHER active filter is applied, but `excludeKey` itself is not, so its own
     * selection doesn't narrow its own option list.
     */
    private getRoutesForFilterOptions(filters:SearchFilter, excludeKey:keyof SearchFilter):SummaryCardDisplayProps[] {
        const activeFilters:SearchFilter = {...filters, [excludeKey]:undefined}

        let routes:SummaryCardDisplayProps[] = this.getAllSearchCards().map( c=> c.getDisplayProperties())
        if (!activeFilters.includeDeleted) {
            routes = routes.filter( r =>  !r?.isDeleted)
        }

        routes = this.applyTitleFilter(activeFilters, routes);
        routes = this.applyDistanceFilter(activeFilters, routes);
        routes = this.applyElevationFilter(activeFilters, routes);
        routes = this.applyCountryFilter(activeFilters, routes);
        routes = this.applyContentTypeFilter(activeFilters, routes);
        routes = this.applyRouteTypeFilter(activeFilters, routes);
        routes = this.applySourceFilter(activeFilters, routes) as SummaryCardDisplayProps[]

        return routes
    }


    private createRoutesLogEntry(includeDetails=false):RouteListLog {
        try {
            const log:RouteListLog = {
                counts: {
                    myRoutes: this.myRoutes.length,
                    selected: this.selectedRoutes.length,
                    alternatives: this.alternatives.length
                },
                // routes with a 3D world, and whether this installation lists them (toggle, platform)
                worlds: {
                    enabled: worldsEnabled(),
                    routes: this.routes.filter( r=>r.description?.hasWorld ).length
                }
            };

            if(includeDetails) {
                log.titles = {}
                const getTitleLog = (list) => list?.getCards()?.map( r=> r.getTitle()).join(',')
                
                log.titles.myRoutes = getTitleLog(this.myRoutes)
                log.titles.selected = getTitleLog(this.selectedRoutes)
                log.titles.alternaties = getTitleLog(this.alternatives)
            }

            return log
        }
        catch(err) {
            this.logError(err,'createRoutesLogEntry')
        }
    
    }

    /**
     * Stores a shape for a route whose details are loaded but which has none yet (routes
     * imported before shapes existed), and updates its card once it is available.
     * Fire-and-forget: never delays the caller.
     */
    protected backfillRouteShape(route:Route):void {
        if (!route?.details || this.getRouteShapeStore().get(route.description?.id))
            return

        this.getRouteShapeStore().backfill(route)
            .then( added => {
                if (added)
                    this.getCard(route.description.id)?.emitUpdate()
            })
            .catch( err => this.logError(err,'backfillRouteShape',{id:route.description?.id}))
    }



    /**
     * Records how noisy the elevation track of the route being ridden is.
     *
     * Recorded for every ride, whether or not smoothing is switched on and whether or not it
     * would be offered for this route, so the numbers describe the routes people actually ride
     * rather than only the ones already being smoothed.
     *
     * Only derived geometry is recorded - no coordinates, and nothing identifying beyond the
     * route hash, which the ride path logs anyway.
     *
     * Sits in the branch that builds the ride copy, so it is written exactly once per ride:
     * the copy is built on the first request after a ride was started and reused afterwards.
     * Chained segments are asked for by id and do not pass through here.
     */
    protected logNoiseStats(route:Route):void {
        try {
            const points = route?.points
            if (!points?.length)
                return

            const {gainRatio,reversalDensity,pointCount,medianSpacing} = analyseElevationNoise(points)

            this.logEvent({message:'route elevation noise',
                routeHash: route.description?.routeHash,
                gainRatio: round(gainRatio,3),
                reversalDensity: round(reversalDensity,1),
                pointCount,
                medianSpacing: round(medianSpacing,1)
            })
        }
        catch {
            // a measurement must never be able to hold up the start of a ride
        }
    }

    /**
     * Builds one ride copy, smoothing it if the ride was started with smoothing on.
     *
     * Smoothing must never be able to stop a ride from starting, so any failure - a throw from
     * the transform or a result that does not pass the sanity check - is logged and answered
     * with the unsmoothed copy.
     */
    protected buildRideRoute(route:Route):{route:Route, level:number} {
        if (!route)
            return {route, level:0}

        const level = this.sessionSmoothingLevel

        if (level<1 || !isSmoothingEligible(route))
            return {route: route.clone(), level:0}

        try {
            const smoothed = this.smoothRoute(route,level)
            if (this.isRideRouteValid(route,smoothed))
                return {route: smoothed, level}

            this.logEvent({message:'elevation smoothing skipped', reason:'implausible result',
                routeHash:route.description?.routeHash, level})
        }
        catch(err) {
            this.logError(err,'getRideRoute',{routeHash:route.description?.routeHash, level})
        }

        return {route: route.clone(), level:0}
    }

    /** seam around the transform, so it can be observed and replaced in tests */
    protected smoothRoute(route:Route, level:number):Route {
        return applySmoothing(route,level)
    }

    /**
     * Guards against a transform that returned something a ride could not sensibly use.
     *
     * Deliberately checks the properties the rest of the ride relies on rather than the
     * transform's internals: same number of points, usable elevations, and distances that still
     * only ever grow.
     */
    protected isRideRouteValid(original:Route, candidate:Route):boolean {
        const points = candidate?.points
        if (!points?.length || points.length!==original?.points?.length)
            return false

        for (let i=0;i<points.length;i++) {
            if (!Number.isFinite(points[i]?.elevation))
                return false
            // deliberately not `points[i].routeDistance<points[i-1].routeDistance` (Sonar S1940):
            // this function's whole job is catching an implausible transform result, and a NaN
            // distance must be rejected, not silently pass a `<` comparison that is always false
            if (i>0 && !(points[i].routeDistance>=points[i-1].routeDistance))
                return false
        }

        return true
    }

    /**
     * Reads the elevation smoothing level out of the settings a ride was started with.
     *
     * Tolerates the field being missing or not a number - both mean "no smoothing".
     */
    protected readSmoothingLevel(settings:RouteStartSettings):number {
        const level = (settings as RouteSettings)?.smoothingLevel
        return Number.isFinite(level) ? level : 0
    }

    /**
     * Imports one file dropped onto the route list; fire-and-forget per file.
     *
     * The file goes through the same single-route import path as a file picked in the import
     * dialog (`RouteLibraryScannerService.importRouteFile()`), so it is read the same way and a
     * failure carries the same code (`RouteImportError`). What stays here is what that path
     * deliberately does not provide: the `ActiveImportCard` pinned above the list while the file
     * is imported, which shows the failure (and offers a retry) when there is one.
     */
    private async importOneFile(
        file: FileInfo,
        importCard: ActiveImportCard | null,
        importId: string | undefined,
        observer: IObserver | undefined
    ): Promise<void> {
        if (!file)
            return

        try {
            if (importId&&observer)
                observer?.emit('parsing',importId)

            await this.getRouteLibraryScanner().importRouteFile(file, {list:this})

            if (importId&&observer)
                observer?.emit('success',importId)

            if (importCard) {
                this.myRoutes.remove(importCard)
                this.emitLists('updated',{log:true})
            }
        }
        catch(err) {
            if (importId&&observer)
                observer?.emit('error',importId, err.message, err.code)
            if (importCard)
                importCard.setError(err)
        }
    }



    protected addImportCard(file:FileInfo):ActiveImportCard {
        const card = new ActiveImportCard(file)
        this.myRoutes.addImport(card)
        this.emitLists('updated')                
        return card

    }

    protected getFilterContentTypes(filters:SearchFilter={}):Array<string> {
        const options = []
        const routes = this.getRoutesForFilterOptions(filters,'contentType')

        if (routes.some(r=>r.hasVideo))
            options.push('Video')
        if (routes.some(r=>!r.hasVideo && !r.hasWorld))
            options.push('GPX')
        if (routes.some(r=>r.hasWorld))
            options.push('3D')

        return options
    }

    protected getFilterRouteTypes(filters:SearchFilter={}):Array<string> {
        const options = []
        const routes = this.getRoutesForFilterOptions(filters,'routeType')

        if (routes.some(r=>r.isLoop))
            options.push('Loop')
        if (routes.some(r=>!r.isLoop))
            options.push('Point to Point')

        return options
    }

    /**
     * Provides the options of the Source filter: `Local` and `Incyclist` first, then every source that is present
     * on the routes passing the other filters (apps, route servers - whether configured or not), sorted alphabetically by label.
     *
     * The returned strings are the option values (what is passed as `routeSource` to the filter). Sources are
     * identified by `pascalCase(source)`. To show an option, use the labels (see getFilterRouteSourceLabels()),
     * which show a route server with the name that the user gave it.
     */
    protected getFilterRouteSources(filters:SearchFilter={}):Array<string> {
        return this.getFilterRouteSourceOptions(filters).map(o=>o.value)
    }

    /**
     * Provides the text to show for each option of the Source filter.
     *
     * Apps are shown with their display name. A route server is shown with the name that the user gave it
     * (`Ebeling Hoppe`): the configured server whose name matches the source, or the server name that its routes carry.
     * The value of the option (the key of the returned object) stays the same, so filters keep working.
     *
     * @returns the label for every option value that getFilterOptions() offers in `routeSources`
     */
    getFilterRouteSourceLabels(filters:SearchFilter={}):Record<string,string> {
        const labels:Record<string,string> = {}
        this.getFilterRouteSourceOptions(filters).forEach( o=> { labels[o.value] = o.label })
        return labels
    }

    /**
     * The text to show for the source of a route (the same text that getFilterRouteSourceLabels() offers for its filter option):
     * - no source: `undefined`
     * - app (Strava, Intervals.icu, ...): the display name of the app
     * - route server: the name the user gave the server (a configured server with the same source key wins, then the most frequent
     *   server name among the routes of that source, then the `apiServer` of this route)
     * - anything else: the option value (the pascal-cased source)
     */
    getRouteSourceLabel(description:{source?:string, apiServer?:string}):string|undefined {
        return this.getSourceOption(description?.source, description?.apiServer, this.getAppNamesByKey(), this.getConfiguredServerNames())?.label
    }

    private getConfiguredServerNames():Array<string> {
        return Array.from(this.getExternalApiProviders()?.keys() ?? [])
    }

    /** value and label of a source: the single place that decides how a source is named, for filter options and route badges */
    private getSourceOption(source:string|undefined, apiServer:string|undefined, appNames:Map<string,string>, configured:Array<string>):{value:string,label:string}|undefined {
        const key = toSourceKey(source)
        if (!key)
            return undefined

        const appName = appNames.get(key)
        if (appName)
            return {value:appName, label:appName}

        const value = toSourceLabel(source)
        const server = configured.find( k=>toSourceKey(k)===key ) ?? this.getMostFrequentServerName(key) ?? apiServer
        return {value, label: server || value}
    }

    /** the spelling of a server name that most routes of that source carry (ties: alphabetical), so the label is stable */
    private getMostFrequentServerName(key:string):string|undefined {
        const counts = new Map<string,number>()
        for (const r of this.routes ?? []) {
            const name = r.description?.apiServer
            if (name && toSourceKey(r.description.source)===key)
                counts.set(name, (counts.get(name) ?? 0)+1)
        }
        const sorted = Array.from(counts.entries()).sort( (a,b)=> b[1]-a[1] || a[0].localeCompare(b[0]) )
        return sorted[0]?.[0]
    }

    protected getFilterRouteSourceOptions(filters:SearchFilter={}):Array<{value:string,label:string}> {
        const fixed = ['Local','Incyclist']
        const appNames = this.getAppNamesByKey()
        const configured = this.getConfiguredServerNames()

        const found = new Map<string,{value:string,label:string}>()
        this.getRoutesForFilterOptions(filters,'routeSource').forEach(r=> {
            const key = toSourceKey(r.source)
            if (!key || fixed.some( f=>toSourceKey(f)===key) || found.has(key))
                return;

            found.set(key, this.getSourceOption(r.source, r.apiServer, appNames, configured))
        })

        const sources = Array.from(found.values()).sort( (a,b)=> a.label.toLowerCase().localeCompare(b.label.toLowerCase()) )
        return [...fixed.map(f=>({value:f,label:f})), ...sources]
    }

    private getAllAppSources():Array<string> {
        const apps= this.getAppsService().getAvailableServices('RouteDownload')??[]
        return apps.map(pascalCase)
    }

    /** display name of every app by its source key */
    private getAppNamesByKey():Map<string,string> {
        const apps = this.getAppsService().getApps()
        return new Map( apps.map( a=>[toSourceKey(a.key), a.name] ) )
    }

    /** the source filter offers apps by their display name, routes carry the app key */
    private resolveSourceKey(value:string):string {
        const apps = this.getAppsService().getApps()
        const key = toSourceKey(value)
        const app = apps.find( a=>toSourceKey(a.name)===key )
        return app ? toSourceKey(app.key) : key
    }


    protected getFilterCountries(filters:SearchFilter={}):Array<string> {
        try {
            const countries = []

            this.getRoutesForFilterOptions(filters,'country').forEach(r=> {
                const iso = r.country
                let country = 'Unknown'
                if (iso)
                    country = getCountries().getCountryFromIso(iso)

                if (!countries.includes(country))
                    countries.push(country)
            } )


            const sortFn = (a,b) => {
                if (a==='Unknown')
                    return -1
                if (b==='Unknown')
                    return 1
                
                return a>b ? 1 : -1
            }

            return countries.sort( sortFn)
        }
        catch (err) {
            this.logError(err,'getFilterCountries')
            return []
        }
    }


    /** true when the route's card is currently part of a card list */
    protected hasAttachedCard(route:Route):boolean {
        const id = route.description?.id
        return [this.myRoutes,this.selectedRoutes,this.alternatives,...(this.custom??[])]
            .some( l=> l?.getCards()?.some( c=> c.getData?.()?.description?.id===id))
    }

    protected async addFromApi(route:Route):Promise<void> {
        this.addRoute(route,'system')
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    protected update(route:Route,_source:'user'|'system'='user'):Promise<void> { 
        const existing = this.findCard(route)
        if (existing)        
            existing.card.updateRoute(route)
        return Promise.resolve()
    }

    protected async loadRoutes():Promise<void> {
        await this.loadRoutesFromRepo()
        // runs in the background: an iOS app update can move the app to a new data container
        this.getContainerPaths().checkAndMigrate(containerMigration).catch( err=>{ this.logError(err,'loadRoutes') })
        await this.checkUIUpdateWithNoRepoStats();
        await this.loadRoutesFromApi()

        
        this.preloadDetails().then( ()=>{
            this.emitLists('loaded')
        }).catch( err=>{ this.logError(err,'loadRoutes') })
        this.startSync()
    }

    /**
     * Restores the download state of routes whose finished download was never persisted (see
     * RouteCard.recoverDownloadState()). Independent of the preload window: only the first routes of
     * the list get their details preloaded, but any route can be affected.
     *
     * Such a route is recognisable from its description alone - the original video URL is written
     * when a download completes, while isDownloaded is missing - so only those few routes need
     * their details loaded for the file check.
     */
    protected async recoverDownloadStates(cards:Array<RouteCard>):Promise<void> {
        const candidates = cards.filter( card => {
            const descr = card?.getRouteDescription()
            return descr?.hasVideo && !descr.isLocal && !descr.isDownloaded && descr.originalVideoUrl
        })

        await Promise.allSettled( candidates.map( card => this.recoverDownloadState(card)) )
    }

    /**
     * Continues the downloads that were interrupted by an app restart (see RouteDownloadService.recoverDownloads()).
     * The download is started through the card of the route, which then shows the progress and is linked to the
     * video file when it is done. The folder recovery skips these routes.
     */
    protected async recoverActiveDownloads():Promise<void> {
        try {
            const started = await this.getRouteDownload().recoverDownloads( async routeId => {
                const card = this.getCard(routeId)
                if (!card)
                    return 'missing'
                return card.download() ? 'started' : 'later'
            })
            started.forEach( id => this.folderChecked.add(id))
        }
        catch(err:any) {
            this.logError(err,'recoverActiveDownloads')
        }
    }

    /**
     * Restores the download of routes that lost it (e.g. because the route was replaced by a new version of
     * the route) while the video is still in the download folder.
     *
     * The folder is listed once and only routes whose video has a file in it are checked further: that is not a
     * check per route. A route that was checked once is not checked again until the app is restarted.
     */
    protected async recoverDownloadsFromFolder(cards:Array<RouteCard>):Promise<void> {
        try {
            const folder = getDownloadFolder()
            const fs = getBindings()?.fs
            if (!folder || !fs?.readdir)
                return

            // the folder is only created by the first download, or is on a drive that is not connected: nothing to recover
            if (fs.existsDir && !(await fs.existsDir(folder)))
                return

            const download = this.getRouteDownload()
            const names = new Set( await fs.readdir(folder) )
            const candidates = cards.filter( card => {
                const id = card?.getId()
                const name = card?.getDownloadFileName()
                if (!name || !names.has(name) || this.folderChecked.has(id))
                    return false
                this.folderChecked.add(id)
                // left over from a download that failed and could not be removed: not a finished video
                return !download.isIncomplete(name)
            })

            this.logEvent({message:'recover downloads from folder', files:names.size, candidates:candidates.length})
            await Promise.allSettled( candidates.map( card => this.relocateDownload(card,folder)) )
        }
        catch(err:any) {
            // the folder can disappear between the check and reading it
            if (isMissingFolderError(err))
                return
            this.logError(err,'recoverDownloadsFromFolder')
        }
    }

    protected async relocateDownload(card:RouteCard, folder:string):Promise<void> {
        try {
            if (await card.relocateDownload(folder,true))
                this.logEvent({message:'preload route updated', route:card.getRouteDescription().title, reason:'download recovered from folder'})
        }
        catch(err:any) {
            this.logError(err,'relocateDownload')
        }
    }

    protected async recoverDownloadState(card:RouteCard):Promise<void> {
        try {
            if (!card.getRouteData()) {
                const details = await this.db.getDetails( card.getId() )
                if (!details)
                    return
                card.setRouteData(details)
            }

            if (await card.recoverDownloadState())
                this.logEvent({message:'preload route updated', route:card.getRouteDescription().title, reason:'download state recovered'})
        }
        catch(err:any) {
            this.logError(err,'recoverDownloadState')
        }
    }

    protected async preloadDetails() {
        const {cards=[]} = this.searchRepo()
        const promises = []

        const loadDetails = (card):Promise<void> => {

            return this.db.getDetails( card.getId() )
            .then( details => { 

                card.setRouteData(details)
                // setRouteData() does not itself signal a card update (unlike updateRoute()/
                // resetDownload()/etc.) - emit explicitly so a cached searchRepo() result picks
                // up the details (e.g. 'loaded', 'points') that just arrived.
                card.emitUpdate()

                const route = card.getData()

                if (!route.description.country) {
                    route.updateCountryFromPoints()
                        .then( (updated)=> {
                            if (updated) {
                                this.logEvent({message:'preload route updated', route:card?.getData()?.title, reason:'country added', country:route?.description?.country})
                                const saved = this.db.save(route,false)
                                card.emitUpdate()
                                return saved
                            }
                            else {
                                this.logEvent({message:'preload route undefined country', route:card?.getData()?.title})
                            }
                        }, err=>{ this.logError(err,'preloadDetails') })
                }

                // Self-heal a route that's marked as downloaded but whose local
                // video file no longer exists on disk (e.g. deleted outside the
                // app, or - historically - deleted moments after completion by
                // a third-party download library bug). Only check routes that
                // could plausibly have a dead local file, to avoid an fs check
                // on every single route on every load.
                if (route.description.hasVideo && route.description.isDownloaded) {
                    card.videoExists().then( exists => {
                        if (!exists) {
                            this.logEvent({message:'preload route updated', route:card?.getData()?.title, reason:'downloaded file missing'})
                            card.resetDownload()
                        }
                    })
                }
            })
            .catch( ()=>{
                // ignore
            }) 

        }

        const maxPreload = isMobileApp(this.getBindings()?.appInfo) ? PRELOAD_MOBILE : PRELOAD_DESKTOP
        
        cards.forEach( card => {
            if (!card || promises.length>maxPreload)
                return;
            
            if (!card.getRouteData() ) {
                promises.push( loadDetails(card) )
            }
        })
        
        await Promise.allSettled( promises)
        await this.recoverDownloadStates(cards)
        await this.recoverActiveDownloads()
        await this.recoverDownloadsFromFolder(cards)

    }

    protected startSync() {
        try {
            if (!this.syncInfo.iv) {
                // run sync every 5 minutes
                this.syncInfo.iv = setInterval( () => { this.performSync().catch( err=>{ this.logError(err,'startSync') }) }, this.getSyncFrequency())
                this.performSync().catch( err=>{ this.logError(err,'startSync') })
            }
        }
        catch(err) {
            this.logError(err,'startSync')
        }
    }

    protected getSyncFrequency() {
        return this.getUserSettings().get('syncFrequency',SYNC_INTERVAL)
    }

    protected stopSync() { 
        if (!this.syncInfo.iv) 
            return;
    
        this.syncInfo.observer?.emit('stop')
        this.syncInfo.observer.stop()

        clearInterval(this.syncInfo.iv)
        this.syncInfo={}

    }

    protected async performSync(service?:string) {

        return new Promise<void>( done =>{
            const observer = this.getRouteSyncFactory().sync(service)
            // nothing to sync: no sync-start without a matching sync-done, otherwise the page's
            // busy counter never returns to zero and it stops applying list updates
            if (!observer) {
                done()
                return
            }

            this.observer.emit('sync-start')
            this.syncInfo.observer = observer
            const onAdded = this.onSyncRouteAdded.bind(this)
            const onUpdated = this.onSyncRouteUpdated.bind(this)
            const onDeleted = this.onSyncRouteDeleted.bind(this)

            observer.on('added',onAdded)
            observer.on('updated',onUpdated)    
            observer.on('deleted',onDeleted)    
            observer.once('done',()=>{
                delete this.syncInfo.observer
                this.observer.emit('sync-done')
                done()
            })

        })
    }

    protected async loadSyncedRouteDetails(route:Route):Promise<Route> {
        const syncProdider = this.getRouteSyncFactory().get(route.description.source)
        if (!syncProdider)
            return route
        
        try {
            const updated = await syncProdider.loadDetails(route)

            // the provider ignores the route (e.g. it has no track): it must not be shown
            if (!updated) {
                this.getCard(route.description.id)?.delete({source:'system'})
                return route
            }

            if (updated.details)
                this.db.save(updated,true).catch( err=>{ this.logError(err,'loadSyncedRouteDetails') })
            return updated
        }
        catch( err) {
            this.logError(err,'loadSyncedRouteDetails')
            return route
        }

    }

    protected onSyncRouteAdded( source:string, descriptions: Array<RouteInfo>) {
        descriptions.forEach( descr => {
            const route = new Route(descr)
            this.db.save(route).catch( err=>{ this.logError(err,'onSyncRouteAdded') })
            this.addRoute(route,'system')
            this.logEvent({message:'route added', route:route.description.title, source})
        })
    }

    protected onSyncRouteUpdated( source:string, routes: Array<Route>) {
        const descriptions = routes.map( r=>r.description)

        descriptions.forEach( descr => {
            const route = new Route(descr)
            this.loadSyncedRouteDetails(route).catch( err=>{ this.logError(err,'onSyncRouteUpdated') })
            this.update(route,'system').catch( err=>{ this.logError(err,'onSyncRouteUpdated') })
            this.logEvent({message:'route updated', route:route.description.title, source})
        })

    }
    protected onSyncRouteDeleted( source:string, routes: Array<string>) {
        routes.forEach( id=> {
            const card = this.getCard(id)
            if (card) {
                card.delete({source:'system'})
                const description = card.getRouteDescription()
                this.logEvent({message:'route deleted', route:description?.title, source})
            }
        })

    }
    


    // In case a user already had  aprevious version of the UI installed and routes were in the DB, we need to initialize the "tsImported" field
    // with the current timestamp minus one minute. 
    // This will ensure that any new routes added to the repo will show up as "New" in the UI for those users, which otherwise would not happen
    protected async checkUIUpdateWithNoRepoStats() {
        if (isMobileApp(this.getBindings()?.appInfo))
            return;

        const repoUpdate = this.getRepoUpdates();
        if (this.routes.length > 0 && repoUpdate.initial === undefined) {

            const ts = Date.now() - 60000;
            this.routes.forEach(r => {
                r.description.tsImported = ts;
                this.update(r).catch( err=>{ this.logError(err,'checkUIUpdateWithNoRepoStats') });
            });
            this.updateRepoStats(ts);
            await sleep(5); // just to make sure that any following route import will have a different tsImported

        }
    }

    protected getRepoUpdates() {
        try {
            return getRepoUpdates();
        }
        catch  {         
            return {  };
        }
    }

    protected updateRepoStats(ts?:number) {
        updateRepoStats(ts);
    }

    protected async loadRoutesFromRepo():Promise<void> {


        return new Promise<void> ( done => {

            const observer = this.db.load()
            const add = this.addRoute.bind(this)
            const update = this.update.bind(this)

            observer.on('route.added',add)
            observer.on('route.updated',update)
            observer.on('done',done)
    
        })

    }
    protected async loadRoutesFromApi():Promise<void> {

        return new Promise<void> ( done => {
            this.logEvent( {message:'loadRoutesFromApi start'})


            const observer = this.api.load()
            const add = this.addFromApi.bind(this)
            const update = this.update.bind(this)

            let isCompleted = false
            const completed = ()=> {
                if (isCompleted)
                    return
                isCompleted = true
                this.emit('api-reload-done')
                done()
            }

            observer.on('route.added',add)
            observer.on('route.updated',update)
            observer.on('loaded',completed)
            observer.on('done',completed)
    
        })

    }


    protected async loadRouteDetails(route: Route, id: string, trigger:DescriptorTrigger='details') {
        route.details = await this.db.getDetails(id);

        // created from a paired computer's catalog: the details come from that computer, never from an API
        if (!route.details && route.description.linkShared) {
            await this.loadSharedRouteDetails(route, trigger)
        }

        // not in DB yet? must come from external app or API 
        else if (!route.details) {

            if (route.description.source) {
                await this.loadSyncedRouteDetails(route);
            }
            else {                
                const target = [{route,added:false}]
                await this.api.loadDetails(target)
            }
        }

        // we could not load details, so just return
        if (!route.details) {
            return;
        }

        // fix: legacy items might have selectableSegments in root instead of in video
        if (route.description.hasVideo) {
            if (!route.details.video.selectableSegments && route.details.selectableSegments) {
                route.details.video.selectableSegments = route.details.selectableSegments;
                delete route.details.selectableSegments;
            }
        }
    }

    /** A computer that can not be reached leaves the details absent: the summary stays, the route can not be started. */
    protected async loadSharedRouteDetails(route: Route, trigger:DescriptorTrigger='details') {
        try {
            await this.getRouteSharingClient().loadDescriptor(route, trigger)
        }
        catch {
            // already logged by the client
        }
    }

    protected verifyRouteCountry(route: Route) {
        if (route.details && route.description && !route.description.country) {
            route.updateCountryFromPoints()
                .then(() => {
                    this.logEvent({message:'route updated (country)',route:route.title, country: route?.description?.country})
                    return this.db.save(route, false)
                })
                .catch(err => {
                    this.logError(err,'verifyRouteCountry',{id:route.description.id, title:route.description.title})
                });
        }
    }



    protected selectList(route:Route):CardList<Route> {
        const description = route.description

        if (description.source) {
                const apps = this.getAllAppSources()
                if (apps.includes(pascalCase(description.source)))
            return this.selectListForSource(route)
        }

        if (!description.hasVideo) {
            return this.selectListForGPX(route)
        }
        
        return this.selectListForVideo(route)
    }

    private selectListForGPX(route:Route):CardList<Route> {
        const description = route.description
        const category = description.category?.toLocaleLowerCase()

        if (category==='personal' || description.isLocal)
            return this.myRoutes

        if (description.category=='alternatives')
            return this.alternatives
        if (description.category=='selected')
            return this.selectedRoutes
        return description.category ? this.alternatives : this.selectedRoutes

    }

    private selectListForVideo(route:Route):CardList<Route> {
        const description = route.description
        const category = description.category?.toLocaleLowerCase()
        if (description.isLocal || description.isDownloaded)
            return this.myRoutes
        if (description.category=='selected')
            return this.selectedRoutes

        if (description.category=='alternatives' || description.isDemo || (description.requiresDownload && !description.isDownloaded))
            return this.alternatives

        if (category===undefined || category==='personal' || category==='imported')
            return this.myRoutes
        
        return this.selectedRoutes
      

    }
    private selectListForSource(route:Route):CardList<Route> {
        const description = route.description
        const {source} = description
        const name = this.getAppsService().getName(source)
        const existing = this.custom.find( l=>l.getTitle()===name)
        if (existing)
            return existing
        else {
            return this.addCustomList(source, name)
        }
    }


    private addCustomList(source:string,name:string) {
        const customList = new AlternativeRoutes(source,name)
        this.custom.push( customList)
        return customList
    }


    protected async checkExistingPreviewFiles(descr:RouteInfo):Promise<string|undefined> {
        const videoUrl = descr.videoUrl || descr.downloadUrl
        const path = getBindings().path
        const fs = getBindings().fs

        // videoUrl can be a percent-encoded file:// URI (e.g. iCloud's "Mobile Documents" folder
        // contains a literal space, encoded as %20) - fs.existsFile() needs the real path, so a
        // segment straight out of path.parse() must be decoded before it is used.
        const decodeSegment = (segment:string):string => {
            try {
                return decodeURIComponent(segment)
            }
            catch {
                // not a valid escape sequence - a literal '%' in a file or folder name
                return segment
            }
        }

        let existingPreview:string
        let fileUrl = false
        try {
            let {dir} = path.parse(videoUrl)??{}
            const {name} = path.parse(videoUrl)??{}
            if (!dir.startsWith('http')) {
                if (dir.startsWith('video:')) {
                    dir = dir.replace('video:', 'file:')
                }
                if (dir.startsWith('file:///')) {
                    dir = dir.replace('file:///','')
                    fileUrl = true
                }
                dir = decodeSegment(dir)
                const decodedName = decodeSegment(name)


                const check = async (name:string) => {
                    if (existingPreview)
                        return
                    if (await fs.existsFile( name))
                        existingPreview = name
                }

                await check(path.join( dir, 'preview.png'))
                await check(path.join( dir, 'preview.jpg'))
                await check(path.join( dir, `${decodedName}_preview.png`))
                await check(path.join( dir, `${decodedName}_preview.jpg`))

                if (existingPreview) {
                    this.logEvent({message:'found preview', title:descr.title, id:descr.id, video:videoUrl, existingPreview})
                    const source = fileUrl ? `file:///${existingPreview}` : existingPreview

                    const store = this.getPreviewStore()
                    if (store.isEnabled()) {
                        // where the folder may become unreadable later, only a private copy is
                        // a usable preview - and undefined shows the existing fallback
                        await store.adoptOnImport(descr, source)
                        return descr.previewUrl
                    }

                    descr.previewUrl = source
                    return descr.previewUrl
                }

                this.logEvent({message:'preview not found next to video', title:descr.title, id:descr.id, video:videoUrl, dir, name:decodedName})
            }
        }
        catch (err) {
            this.logEvent({message:'checkExistingPreviewFiles failed', title:descr.title, id:descr.id, error:(err as Error)?.message})
        }

    }

    protected async doCreatePreview( descr:RouteInfo):Promise<string> {

        let props 
        const videoUrl = descr.videoUrl || descr.downloadUrl
        const previewUrl = descr.previewUrl

        if (valid(previewUrl))
            return previewUrl

        const appInfo = getBindings().appInfo
        const path = getBindings().path
        const fs = getBindings().fs
        
        const outDir = path.join( appInfo.getAppDir(),'previewImg')
        await fs.ensureDir(outDir)

        // without a video there is nothing to look next to and nothing to take a screenshot of
        if (!videoUrl)
            return;

        const existing = await this.checkExistingPreviewFiles(descr)
        if (existing)
            return existing

        if (!await this.getPreviewStore().isScreenshotAllowed(descr))
            return;

        if (videoUrl.startsWith('http') ) {
            props = {size:'384x216',outDir}             
        }
        else {
            props = {size:'384x216'} 
        }
       

        const video = getBindings().video
        if (video.isScreenshotSuported()) {
            try {
                this.logEvent({message:'creating preview', title:descr.title, id:descr.id, video:videoUrl})
                descr.previewUrl = await video.screenshot( videoUrl, props)
                await this.getPreviewStore().adoptGenerated(descr, descr.previewUrl)
                this.logEvent({message:'preview created' , title:descr.title, id:descr.id, video:videoUrl, preview:descr.previewUrl})
                return descr.previewUrl

                
            }
            catch(err) {
                // old App does not support creation of screenshots - ignore
                if (err.message==='not supported')
                    return;

                this.logEvent({message:'creating preview failed', title:descr.title, id:descr.id, video:videoUrl, reason:err.message })
            }
        }

    }

    protected processPreviewQueue():PromiseObserver<void> {

        const run = async()=>{
            while ( this.createPreviewQueue.length>0) {

                const {descr,done} = this.createPreviewQueue.shift()
                
                const res = await this.doCreatePreview(descr)      
                done(res)    
            }
            process.nextTick( ()=>{ delete this.previewProcessing})
        }

        if (!this.previewProcessing) {
            this.previewProcessing = new PromiseObserver( run() )
        }
        return this.previewProcessing

    }

    protected resetCards() {
        const lists = this.getLists()??[]

        lists.forEach( list=> {
            const cards = list.getCards()??[]
            cards.forEach( (card) => {
                card.reset(true)

            })
        })

        // card.reset() unconditionally resets the card's own observer (RouteCard.reset() ->
        // cardObserver.reset(), regardless of the onlyObserver argument), which is exactly the
        // channel getCachedDisplayProperties() subscribes to - drop the cache so the next
        // getSortedSearchCards() call rebuilds it and re-subscribes, rather than serving stale,
        // never-refreshed entries.
        this.invalidateSearchCache()
    }

    /** Drops the cached sorted card set and per-card display properties, forcing a full rebuild
     *  (and fresh observer subscriptions) on the next {@link getSortedSearchCards} call. */
    protected invalidateSearchCache() {
        this.cardPropsCache.clear()
        this.cardPropsSubscribed.clear()
        this.sortedSearchCache = undefined
    }

    protected   getAllSearchCards() {
        const cards:Array<RouteCard> = []
        
        this.getLists(false)?.forEach( list=> {

            list.getCards().forEach( (card) => {
                if(!card)
                    return
                // filter out special cards
                if (card.getCardType()==='Import'||card.getCardType()==='Free-Ride'||card.getCardType()==='ActiveImport'  )
                    return;
                // a route stored while 3D worlds were available is hidden where they are not (toggle off, mobile)
                if ((card as RouteCard).getData?.()?.description?.hasWorld && !worldsEnabled())
                    return;
                cards.push(card as RouteCard)
            })
        })
        return cards;

    }

    /**
     * Returns this card's display properties, computed once and cached until the card itself
     * reports a change.
     *
     * `RouteCard` already pushes a complete, fresh `getDisplayProperties()` snapshot through its
     * own observer on `'update'` (state changes: init/visibility/delete/download/...) and
     * `'redraw'` (a forced re-render with unchanged card state, e.g. a unit-preference change) -
     * see `RouteCard.emitUpdate()`/`emitRedraw()`. Subscribing once and caching that payload is
     * therefore all that is needed to keep this cache correct, with no new update-signalling
     * mechanism.
     */
    protected getCachedDisplayProperties(card:RouteCard):SummaryCardDisplayProps {
        const id = card.getId()

        if (!this.cardPropsCache.has(id)) {
            const props = card.getDisplayProperties()
            this.cardPropsCache.set(id, props)

            if (!this.cardPropsSubscribed.has(card)) {
                this.cardPropsSubscribed.add(card)
                const refresh = (updated:SummaryCardDisplayProps) => this.cardPropsCache.set(id, updated)
                props?.observer?.on('update', refresh)
                props?.observer?.on('redraw', refresh)
            }
        }

        return this.cardPropsCache.get(id)
    }

    /**
     * Returns the full card set - `allCards` in `getAllSearchCards()`'s own order, `routes` the
     * same cards' (cached) display properties ordered by the persisted sort order
     * ({@link getSortOrder}).
     *
     * The *order* (which is the expensive part - it needs every card's display properties up
     * front) is cached and reused while neither the underlying card set nor the sort order has
     * changed since the last call; `routes` is still rebuilt from that cached order on every
     * call, but as a plain `Array.map()` over already-cached entries, so a card updated since the
     * last call (cache refreshed via its own observer - see {@link getCachedDisplayProperties})
     * is reflected immediately rather than only after the card set itself next changes.
     *
     * Filtering (in `searchRepo()`) happens after this ordering and never re-sorts, so typing in
     * the search box cannot change the sort order - only which of the ordered routes survive.
     */
    protected getSortedSearchCards():{allCards:Array<RouteCard>, routes:Array<SummaryCardDisplayProps>} {
        const allCards = this.getAllSearchCards()
        const sortOrder = this.getSortOrder()

        let sortedCards:Array<RouteCard>
        const cache = this.sortedSearchCache
        if (this.isSortCacheValid(cache, allCards, sortOrder)) {
            sortedCards = cache.sortedCards
        }
        else {
            sortedCards = this.sortSearchCards(allCards, sortOrder)
            this.sortedSearchCache = {allCards, sortOrder, sortedCards}
        }

        const routes = sortedCards.map( c => this.getCachedDisplayProperties(c))
        return {allCards, routes}
    }

    /**
     * Orders a card set for one of the four persisted sort orders: `Suggested` (default),
     * `Name (A-Z)`, `Distance` and `Elevation`.
     *
     * `Suggested` reuses the existing "Selected For Me" scorer rather than a new ranking - see
     * {@link score}. The other three compare a single field already present on the card's
     * (cached) display properties.
     *
     * @param cards the card set to order, in `getAllSearchCards()`'s own order
     * @param sortOrder the persisted sort order to apply
     */
    protected sortSearchCards(cards:Array<RouteCard>, sortOrder:RouteListSortOrder):Array<RouteCard> {
        if (sortOrder==='suggested')
            return this.sortCardsBySuggestion(cards)

        return [...cards].sort(this.getSortComparer(sortOrder))
    }

    protected isSortCacheValid(cache:typeof this.sortedSearchCache, allCards:Array<RouteCard>, sortOrder:RouteListSortOrder):boolean {
        if (!cache)
            return false
        return cache.sortOrder===sortOrder && this.isSameCardSet(allCards, cache.allCards)
    }

    protected getSortComparer(sortOrder:RouteListSortOrder):(a:RouteCard, b:RouteCard)=>number {
        if (sortOrder==='distance')
            return this.compareCardsByDistance.bind(this)
        if (sortOrder==='elevation')
            return this.compareCardsByElevation.bind(this)
        return this.compareCardsByName.bind(this)
    }

    private compareCardsByName(a:RouteCard, b:RouteCard):number {
        const ta = this.getCachedDisplayProperties(a)?.title
        const tb = this.getCachedDisplayProperties(b)?.title
        return ta>tb ? 1 : -1
    }

    private compareCardsByDistance(a:RouteCard, b:RouteCard):number {
        const da = this.getCachedDisplayProperties(a)?.distance ?? 0
        const db = this.getCachedDisplayProperties(b)?.distance ?? 0
        return da-db
    }

    private compareCardsByElevation(a:RouteCard, b:RouteCard):number {
        const ea = this.getCachedDisplayProperties(a)?.elevation ?? 0
        const eb = this.getCachedDisplayProperties(b)?.elevation ?? 0
        return ea-eb
    }

    /** `idx` mirrors the position each card had in the unsorted `cards` array, matching the
     *  nudge `score()` already applies to the legacy "Selected For Me" list. */
    private sortCardsBySuggestion(cards:Array<RouteCard>):Array<RouteCard> {
        const scored = cards.map( (card,idx) => ({
            card,
            value: score(this.getCachedDisplayProperties(card), idx)
        }))

        scored.sort( (a,b) => {
            const diff = b.value-a.value
            return diff!==0 ? diff : this.compareCardsByName(a.card,b.card)
        })

        return scored.map( s => s.card)
    }

    /** true when both card arrays hold the exact same cards, in the same order */
    protected isSameCardSet(a:Array<RouteCard>, b:Array<RouteCard>):boolean {
        if (a.length!==b.length)
            return false
        return a.every( (card,idx) => card===b[idx])
    }

    protected handleConfigChanges() {
        
        this.getAppsService().on('operation-enabled', (app,operation)=>{

            if (operation==='RouteDownload')
                this.performSync(app).then( ()=>{
                    this.emitLists('updated')
            }).catch( err=>{ this.logError(err,'handleConfigChanges') })
        })
        this.getAppsService().on('operation-disabled', (app,operation)=>{
            if (operation==='RouteDownload')
                this.emitLists('updated')
        })

        


    }

    // a single handler reference, so off() removes exactly the listener subscribeStats() added
    protected onStatsUpdateHandler = (stats: ActiveRideCount[]) => this.onRouteStatsUpdate(stats)

    // search() runs on every filter change; subscribing without removing first would add one more
    // listener per search, and every stats update would run all of them
    protected subscribeStats() {
        this.observer.off('stats-update', this.onStatsUpdateHandler)
        this.observer.on('stats-update', this.onStatsUpdateHandler)
    }

    protected onRouteStatsUpdate(stats: ActiveRideCount[]) {

        this.stats = stats

        for ( const stat of stats) {
            const id = stat.routeId
            if (stat.count>0)
                this.routesWithActiveRides.add(id)

            const card = this.getCard(id)
            if (card) {
                card.setActiveCount(stat.count).catch( err=>{ this.logError(err,'onRouteStatsUpdate') })
            }
        }
     
    }


    @Injectable
    protected getUserSettings () {
        return useUserSettings()
    }

    @Injectable
    protected getContainerPaths() {
        return useContainerPaths()
    }

    @Injectable
    protected getRouteSharingClient() {
        return useRouteSharingClient()
    }

    @Injectable
    protected getRouteSyncFactory() {
        return new RouteSyncFactory()
    }

    @Injectable
    protected getAppState() {
        return useAppState()
    }

    @Injectable
    protected getRouteDownload() {
        return useRouteDownload()
    }


    @Injectable 
    protected getAppsService() {
        return useAppsService()
    }

    @Injectable 
    protected getUnitConverter() {
        return useUnitConverter()
    }

    @Injectable
    protected getBindings() {
        return getBindings()
    }

    @Injectable
    protected getPreviewStore() {
        return usePreviewStore()
    }

    @Injectable
    protected getRouteShapeStore() {
        return useRouteShapeStore()
    }

    @Injectable
    protected getRouteLibraryScanner() {
        return useRouteLibraryScanner()
    }

    @Injectable 
    protected getIncyclistRoutesApi() {
        return useIncyclistRoutesApi()
    }

    @Injectable
    protected getRouteServerStatus() {
        return useRouteServerStatus()
    }

    @Injectable
    protected getFreeRideService() {
        return useFreeRideService()
    }

    reset() {
        super.reset()
        if (this.syncInfo?.iv ) {
            clearInterval(this.syncInfo.iv)
            this.syncInfo.iv = undefined
        }   
    }


}


export const useRouteList = ()=>new RouteListService()
export const getRouteList = ()=>new RouteListService()