import { useAppState } from "../../appstate";
import { useAvatars } from "../../avatars";
import { Injectable } from "../../base/decorators";
import { IncyclistService } from "../../base/service";
import { Observer, Singleton } from "../../base/types";
import { CoachesService, getCoachesService } from "../../coaches";
import { Unit, useUnitConverter } from "../../i18n";
import { OnlineStateMonitoringService, useOnlineStatusMonitoring } from "../../monitoring";
import { RouteListService, useRouteList } from "../../routes";
import { RoutePoint } from "../../routes/base/types";
import { ActiveRideCount } from "../../routes/list/types";
import { UserSettingsService, useUserSettings } from "../../settings";
import { waitNextTick } from "../../utils";
import { ActivityRouteType } from "../base";
import { IncyclistActiveRidesApi } from "../base/api/active-rides";
import { ActivityRideService, useActivityRide } from "../ride";
import { ActiveRideListMessageQueue } from "./mq";
import { ActiveRideBike, ActiveRideEntry, ActiveRideListDisplayItem, ActiveRideListMessage, ActiveRidePosition, ActiveRideRoute, ActiveRideUser, ActivityStartMessage, ActivityUpdateMessage, ActiveRideRouteType, ActivityInfoMessage } from "./types";


/**
 * This service is used by the Front-End to get the list of active rides ("Incyclists Nearby") on a given route
 * 
 * The service implements the business logic to retrieve and update the active ride list. 
 * 
 * The active ride list is used to populate the "Incyclists Nearby" list in the UI and contains
 * the following rides:
 * - the current ride of the current user
 * - rides of other users on the same route
 * - coaches ( i.e. simulators with a given contant power or speed)
 * 
 * In offline mode, of course the list can only contain the current ride and the coaches
 * 
 * If the list only contains the current user, then the component should not be displayed in the UI
 * 
 * The ActiveRidesList Service implements an Observer pattern, were the Observer is created during start
 * It will then notify potantial consumers about relevant events:
 * 
 * - 'update'    - There was an update, which requires the UI to be updated
 * - 'completed' - The ActiveRideList was completed ( most likely the ride was completed, or a new ride was started)
 *  
 * 
 */

const LOOKUP_BACKOFF_START = 30_000
const LOOKUP_BACKOFF_MAX = 300_000
const UPDATE_INTERVAL = 1000

@Singleton
export class ActiveRidesService extends IncyclistService {
    protected session: string
    protected maxLength: number

    protected observer: Observer
    protected current: ActiveRideEntry
    protected others: ActiveRideEntry[]
    protected coaches: ActiveRideEntry[]
    protected isSubscribed: boolean
    
    protected isOnline: boolean
    protected apiState: {busy:boolean, promise?: Promise<ActiveRideEntry[]>} = {busy:false}
    protected mq: ActiveRideListMessageQueue
    protected prevLogTS:number = 0 
    protected tsLastEmit:number = 0
    protected pendingEmit: ReturnType<typeof setTimeout> | undefined
    protected isStarted = false

    protected routeListObserver: Observer
    protected routesStats: ActiveRideCount [] = []
    // sessionIds per routeHash, seeded from getActiveRideCounts()'s REST snapshot and kept live
    // by onRouteListActivityEvent() - a Set rather than a running increment/decrement so a
    // duplicate or out-of-order start/stop delivery (MQTT at-least-once, reconnect replay) can't
    // drift the count
    protected routeListSessions: Map<string,Set<string>> = new Map()
    protected isSubscribedRouteListEvents = false
    protected lookupsInFlight: Map<string,Promise<boolean>> = new Map()
    protected lookupBackoff: Map<string,{until:number, delay:number}> = new Map()

    protected readonly activityEventHandlers = {
        update: this.onActivityUpdateEvent.bind(this),
        start: this.onActivityStartEvent.bind(this),
        stop: this.onActivityStopEvent.bind(this)
    }


    protected onlineStatusHandler: ()=>void
    

    constructor() {
        super('ActiveRides')

        const routeList = this.getRouteList()

        routeList.on('opened', this.onRoutePageOpened.bind(this))
        routeList.on('closed', () => {
            delete this.routeListObserver
            this.unsubscribeRouteListEvents()
        })
        
    }



    init(session:string, maxLength:number=10):Observer {
        this.maxLength = maxLength
        this.logEvent({message:'init active rides list', session})
        
        try {
            if (this.observer) {
                this.observer.stop({immediately:true})
                this.stop()
            }

            this.session = session
            this.startOnlineCheck()
            this.start(session)
            this.observer = new Observer()
            return this.observer
        }
        catch(err) {
            this.logError(err,'init')
        }
    }

    get():ActiveRideEntry[] {

        this.updateCoaches()
        try {
            if ( !this.current || (!this.others && !this.coaches))
                return []
            if (!this.others?.length && !this.coaches?.length)
                return []

            const list: ActiveRideEntry[] = [
                this.current,
                ...this.others??[],
                ...this.coaches??[]
            ]
            return list??[]
        }
        catch(err) {
            this.logError(err,'get')
            return []
        }
    }

    getObserver() {
        return this.observer
    }

    stop() {
        if (!this.current)
            return

        try {
            if (this.isStarted) {   
                this.logEvent({message:'group ride finished', reason:'activity stopped', activityId:this.activity?.id,route:this.activity.route?.title, routeHash:this.getRouteHash()})
            }
            this.publishStopEvent()
            this.cleanup()    
        }
        catch(err) {
            this.logError(err,'stop')
        }
    }

    protected countRidesByRoute(): Map<string, number> { 
        const map = new Map<string, number>()

        const rides = this.get()
        rides.forEach( ride => {
            const routeHash = ride.ride.routeHash
            if (!map.has(routeHash)) {
                map.set(routeHash,0)
            }
            const count = map.get(routeHash)
            map.set(routeHash, count+1)
        })

        return map
    }


    protected async onRoutePageOpened (observer:Observer ) {
        this.routeListObserver = observer

        // only fetch+subscribe once per app session - search()/open() emit 'opened' again on
        // every filter change while the route list stays open, and the live MQTT subscription
        // (once established) keeps routesStats current without a fresh REST call each time
        if (!this.isSubscribedRouteListEvents) {
            await this.getActiveRideCounts()
            this.subscribeRouteListEvents()
        }

        this.routeListObserver.emit('stats-update', this.routesStats)

    }

    protected async getActiveRideCounts():  Promise<ActiveRideCount[]> {
        try {
            const isOnline = this.getOnlineStatusMonitoring().onlineStatus
            if (!isOnline)
                return

            const activeRides = (await this.getApi().getAll()).filter(ar=>ar.ride!==undefined && ar.ride!==null)

            this.routeListSessions = new Map()
            activeRides.forEach( ar => {
                const hash = ar.ride?.routeHash
                if (!hash)
                    return
                if (!this.routeListSessions.has(hash))
                    this.routeListSessions.set(hash, new Set())
                this.routeListSessions.get(hash).add(ar.sessionId??ar.id)
            })

            this.routesStats = this.buildRouteListStats()

            return this.routesStats

        }
        catch(err) {
            const isOnline = this.getOnlineStatusMonitoring().onlineStatus
            if (isOnline)
                this.logError(err,'getActiveRideCounts')
        }
        return []
    }

    protected buildRouteListStats(): ActiveRideCount[] {
        const routes = this.getRouteList().getAllRoutes()
        return routes.map( route => ({
            count: this.routeListSessions.get(route.description.routeHash)?.size ?? 0,
            routeId: route.description.id,
            routeHash: route.description.routeHash
        }))
    }

    protected subscribeRouteListEvents() {
        if (this.isSubscribedRouteListEvents)
            return
        this.getMessageQueue()?.subscribe('incyclist/activity/+/+/+', this.onRouteListActivityEvent.bind(this), 'incyclist/activity')
        this.isSubscribedRouteListEvents = true
    }

    protected unsubscribeRouteListEvents() {
        if (!this.isSubscribedRouteListEvents)
            return
        this.getMessageQueue()?.unsubscribe('incyclist/activity/+/+/+')
        this.isSubscribedRouteListEvents = false
    }

    protected onRouteListActivityEvent(topic:string) {
        const keys = topic.split('/')
        const session = keys[2]
        const routeHash = keys[3]
        const event = keys[4]

        if (!routeHash || !session)
            return

        if (event==='start')
            this.addRouteListSession(routeHash,session)
        else if (event==='stop')
            this.removeRouteListSession(routeHash,session)
    }

    protected addRouteListSession(routeHash:string, session:string) {
        if (!this.routeListSessions.has(routeHash))
            this.routeListSessions.set(routeHash, new Set())
        const sessions = this.routeListSessions.get(routeHash)
        if (sessions.has(session))
            return
        sessions.add(session)
        this.emitRouteListStatUpdate(routeHash)
    }

    protected removeRouteListSession(routeHash:string, session:string) {
        const sessions = this.routeListSessions.get(routeHash)
        if (!sessions?.has(session))
            return
        sessions.delete(session)
        this.emitRouteListStatUpdate(routeHash)
    }

    protected emitRouteListStatUpdate(routeHash:string) {
        const route = this.getRouteList().getAllRoutes().find( r=>r.description.routeHash===routeHash)
        if (!route)
            return

        const stat: ActiveRideCount = {
            count: this.routeListSessions.get(routeHash)?.size ?? 0,
            routeId: route.description.id,
            routeHash
        }

        const idx = this.routesStats?.findIndex( s=>s.routeHash===routeHash) ?? -1
        if (idx>=0) {
            this.routesStats[idx] = stat
        }
        else {
            this.routesStats ??= []
            this.routesStats.push(stat)
        }

        this.routeListObserver?.emit('stats-update', [stat])
    }

    protected start(session:string) {

        if ( this.onlineStatusHandler || this.isOnline) {
            this.initList().catch( err=>{ this.logError(err,'start') })
        }

        waitNextTick().then( ()=> {
            this.publishStartEvent()
        }).catch( err=>{ this.logError(err,'start') })

        const observer = this.getActivityRide().getObserver()
        observer.once('completed',this.stop.bind(this))
        observer.once('saved',this.stop.bind(this))
        observer.on('data', this.onActivityUpdated.bind(this))
        observer.on('paused',this.onActivityPaused.bind(this))
        observer.on('resumed',this.onActivityResumed.bind(this))

        this.subscribeActivityEvents().catch( err=>{ this.logError(err,'start') })

    }


    protected async initList() {
        // the ride has been stopped already: a reconnect must not add the rider again
        if (!this.session)
            return

        try {
            this.addCurrentActivity()

            if (!this.others && this.isOnline) {

                if (this.apiState.busy) {
                    await this.apiState.promise?.catch( ()=>{/* ignore */})
                    if (this.others)
                        return
                }

                const routeHash = this.getRouteHash()

                const promise = this.getApi().getByRouteHash(routeHash)
                this.apiState = { busy: true, promise }
                
                
                const others = await promise??[]
                this.others = this.current ? others.filter( e=> e.sessionId!==this.current.sessionId && e.user?.id!==this.current.user?.id) : others

                if (this.current && this.others?.length>0) {
                    this.isStarted = true
                    this.logEvent({message:'group ride started', active:this.others?.length+1, activityId:this.activity?.id, route:this.activity.route?.title, routeHash:this.getRouteHash()})                    
                }
            }
        }
        catch(err) {
            this.logError(err,'initList')
        }
        this.apiState = {busy:false}

    }

    protected onActivityUpdated() {
        if (!this.current || !this.activity)
            return

        const logs = this.activity.logs
        if (!logs.length)
        return 
        
        const {position={},power,speed,cadence,heartrate,routeDistance,time,lap} = this.getActivityRide().getCurrentValues()
        const {lat,lng,elevation,slope} = position as RoutePoint

        const payload = {
            position:{lat,lng,elevation,slope},
            rideDistance: routeDistance,
            speed, power, cadence, heartrate, lap, duration: time

        }

        this.current.currentDuration = time
        this.current.currentPosition = {lat,lng,elevation,slope}
        this.current.currentPower = power
        this.current.currentRideDistance = routeDistance
        this.current.currentSpeed = speed
        this.current.tsLastUpdate = Date.now()
        this.current.currentLap = lap

        const displayProps = this.getDisplayProps()

        this.emitUpdate()


        this.publishUpdateEvent(payload)
        this.logNearbyRiders(displayProps)


    }

    protected  logNearbyRiders(displayProps:ActiveRideListDisplayItem[]) {
    
        if (!this.current || !this.others?.length)
            return

        if (Date.now()-this.prevLogTS<1000)
            return

        const all = displayProps
        const distanceText = (r) => typeof r?.distance==='number' ? `${((r?.distance??0)/1000).toFixed(1)}km` : `${r?.distance?.value}${r?.distance?.unit}`
        const logInfo = all.map(r => `${r?.name}${r?.isUser?'(*)':''}:${r?.avatar?.shirt ?? ''}-${distanceText(r)}-${r?.lap ?? ''}-${r?.power ?? '?'}W`)
            .join('|');
        
        const cnt = (this.others?.length??0) + 1

        const event = { message: 'NearbyRiders', activityId:this.activity?.id, title:this.activity?.route?.title, cnt , nearbyRiders: logInfo }               
        this.logEvent(event);
        this.prevLogTS = Date.now()
        
    }
    

    protected onActivityPaused() {
        if (!this.current)
            return

        try {
            this.current.currentSpeed = 0
            this.current.currentPower = 0
            this.current.isPaused = true
            this.current.tsLastUpdate = Date.now()

            const payload = {
                position:this.current.currentPosition,
                rideDistance: this.current.currentRideDistance,
                speed:0, power:0, cadence:0, heartrate:undefined, lap:this.current.currentLap, 
                duration: this.getActivityRide().getCurrentValues()?.time,
                isPaused:true
        
            }
            this.publishUpdateEvent(payload)
        }
        catch(err) {
            this.logError(err,'onActivityPaused')
        }
    }


    protected onActivityResumed() {
        if (!this.current)
            return

        try {
            this.current.isPaused = false
            this.current.tsLastUpdate = Date.now()

            const {position={},power,speed,cadence,heartrate,routeDistance,time,lap} = this.getActivityRide().getCurrentValues()
            const {lat,lng,elevation,slope} = position as ActiveRidePosition

            const payload = {
                position:{lat,lng,elevation,slope},
                rideDistance: routeDistance,
                speed, power, cadence, heartrate, lap, duration: time,
                isPaused:false

            }
            this.publishUpdateEvent(payload)
        }
        catch(err) {
            this.logError(err,'onActivityPaused')
        }
      
    }

    protected getDisplayProps():ActiveRideListDisplayItem[] {

        const items =  this.get()

        try {
            if (!items.length)
                return []
            
            const displayProps: ActiveRideListDisplayItem[] = []
            items.forEach( item=> {
                if (!item?.id && !item?.user?.name?.length && item?.sessionId!==this.session)
                    return;

                const displayItem:ActiveRideListDisplayItem = {
                    isUser: item.sessionId===this.session,
                    isCoach: item.isCoach,
                    name: this.getName(item),
                    diffDistance: this.getDistanceDiff(item),
                    distance: this.getDistance(item),
                    avatar: this.getAvatar(item),
                    lap: this.getLap(item,true),
                    power: item.currentPower,
                    mpower: this.getRelativePower(item),
                    speed: this.getSpeed(item),
                    lat: item.currentPosition?.lat,
                    lng: item.currentPosition?.lng,
                }
                displayProps.push(displayItem )
            })

            // diffDistance is {value,unit} (getDistanceDiff() always converts to display units) -
            // comparing the objects directly with > always evaluates false either way (both
            // coerce to "[object Object]"), silently no-op'ing every sort below and leaving
            // get()'s insertion order ([current, ...others, ...coaches] - self always first)
            // untouched regardless of actual position. Compare .value, not the object itself.
            const diffValue = (r) => r.diffDistance?.value ?? 0

            if (displayProps.length>this.maxLength) {
                const absDiff = (r) => Math.abs(diffValue(r))

                displayProps.sort( (a,b) => {
                    return absDiff(b) > absDiff(a) ? -1 : 1
                })

                return displayProps.filter( (_r,idx) => idx<this.maxLength)

            }

            displayProps.sort( (a,b) => {
                return diffValue(b) > diffValue(a) ? -1 : 1
            })

            return displayProps

        }
        catch(err) {
            this.logError(err,'getDisplayProps', { items})
            return []
        }
        
    }

    protected validName(str:string) {
        if (!str?.length)
            return false
        if (str==='undefined' || str==='undefined undefined')
            return false
        return true
        
    }

    protected getName(item) {

        if (item.sessionId===this.session || item.user?.id===this.current.user?.id) {
            const name = item.user?.name?.length ? item.user?.name : 'You'
            return name
        }

        const name=this.validName(item.user?.name) ? item.user?.name : this.randomName(item.user?.id)
        return name
    }

    protected randomName(id?:string) {
        if (!id)
            return 'Anonymous'

        const names = [ 'Alex', 'Bart', 'Cosmas', 'Dirk', 'Ernesto', 'Frank', 'Guido', 'Hans', 'Irene','John', 'Kai','Lorenzo', 'Martin', 'Naijb', 'Oswaldo', 'Pete', 'Quentin', 'Rachel', 'Sophia','Trevor', 'Ute', 'Vivian', 'Wil', 'Xaver', 'Younes', 'Zoe' ]
        
        const fnKey = id.charAt(0).toLowerCase()
        const idx = !Number.isNaN(Number.parseInt(fnKey)) ? Number.parseInt(fnKey)  : (fnKey.codePointAt(0) ?? 0)-96

        const lnKey = id.charAt(0).toUpperCase()
        const ln = !Number.isNaN(Number.parseInt(lnKey)) ? ''  : lnKey

        return `${names[idx]}${ln}`

    }


    protected addCurrentActivity() {
        if (!this.activity || this.current)
            return

        this.current = {
            id:'current',
            user: this.getUser(),
            ride: this.getRideInfo(),
            bike: this.getBike(),
            sessionId: this.session,
            tsLastUpdate: Date.now(),
            currentPosition: this.getCurrentPosition()
        }
    }

    protected getAvatar( item:ActiveRideEntry) {
        const avatars = useAvatars()

        const id = item.sessionId===this.session ? 'current' : item.user?.id??item.sessionId
        const avatar =  avatars.get(id)        
        if (item.isCoach)
             avatar.type='coach'
        return avatar
        

    }

    protected getRelativePower  (r:ActiveRideEntry):number { 
        if ( r.user?.weight && r.currentPower)
            return r.currentPower / r.user.weight;
    }


    protected getLap (r:ActiveRideEntry, overwrite:boolean=false):number { 
        const isLap = this.current?.ride?.isLap;

        if (!overwrite && r.currentLap)
            return r.currentLap

        if ( isLap) {
            const route = this.current.ride;
            return  Math.floor(r.currentRideDistance / route.distance)+1;                
        }     

    }


    protected getRoutePosDistance (r:ActiveRideEntry):number  {

        const lap = this.getLap(r);
        const route = this.current ? this.current.ride : r.ride;
        if (lap && route)
            return r.currentRideDistance % route.distance;
        return r.currentRideDistance || 0
    }

    protected getSpeed(r:ActiveRideEntry):{value:number, unit:Unit}  { 
        try {
            const format = (v:number) => {
                const [C,U] = this.getUnitConversionShortcuts()

                const value = C( v, 'speed',{digits:1})
                const unit = U('speed')
                return {value,unit}
            }

            return format(r.currentSpeed)
        }
        catch( err) {
            this.logError(err,'getSpeed')
        }

    }

    protected getDistance(r:ActiveRideEntry):{value:number, unit:Unit}  { 

        try {
            const format = (v:number) => {
                const [C,U] = this.getUnitConversionShortcuts()

                let value = C( v, 'distance',{digits:1})
                const unit = U('distance')
                if (value>=100) {
                    value = Math.round(value)
                }
                return {value,unit}
            }

            return format(r.currentRideDistance)
        }
        catch( err) {
            this.logError(err,'getDistance')
        }
    }


    protected getDistanceDiff (r:ActiveRideEntry):{value:number, unit:Unit}  {
        if (!r) return;

        try {
            const format = (v:number) => {
                const [C,U] = this.getUnitConversionShortcuts()
                let value = C( v, 'distance',{digits:1})
                let unit = U('distance')
                if (value>=10) {
                    value = Math.round(value)
                }
                if (value===0) {
                    const units = this.getUnitConverter().getUnits()
                    unit = units==='imperial' ? 'yd' :'m'
                    C( v, 'distance',{digits:0, to:unit})
                }
                return {value,unit}
            }

            const isLap = this.current?.ride?.isLap;
            const distance = this.getRoutePosDistance(r);
            const myDistance = this.getRoutePosDistance(this.current);

            if (distance===undefined || myDistance===undefined)
                return;

            if ( !isLap ) {
                return format(myDistance - distance);
            }
            
            const distances = [myDistance - distance, myDistance+this.current.ride.distance - distance, myDistance-this.current.ride.distance - distance];
            distances.sort( (a,b) => Math.abs(a) - Math.abs(b) );
            return format(distances[0]);
        }
        catch(err) {
            this.logError(err,'getDistanceDiff')
        }

    }



    protected getRideInfo():ActiveRideRoute {
        const route: ActiveRideRoute = {
            title: this.activity.route?.title,
            activityId: this.activity?.id,
            type: this.getType(this.activity.routeType),
            startPos: this.activity.startPos,
            realityFactor: this.activity.realityFactor,
            isLap: this.getRouteList().getSelected()?.description?.isLoop,
            routeHash: this.getRouteHash(),
            distance: this.getRouteList().getSelected()?.description?.distance
        }
        return route

    }

    protected getType(type:ActivityRouteType): ActiveRideRouteType {
        if (type==='Free-Ride') return 'free ride'
        if (type==='GPX') return 'follow route'
        if (type==='Video') return 'video'
    }

    protected get activity() {
        return this.getActivityRide().getActivity()
    }

    protected getRouteHash():string {
        if (this.activity?.routeType==='Free-Ride') {
            return ('free:'+Date.now())
        }
        return this.activity?.route?.hash
    }

    protected getUserName(user?:{firstname?:string, lastname?:string}):string { 
        if (!user) 
            return undefined

        if (user.firstname && user.lastname) 
            return `${user.firstname} ${user.lastname}`
        if (user.firstname) 
            return user.firstname
        if (user.lastname) 
            return user.lastname
        return undefined
    }

    protected getUser():ActiveRideUser {
        const userFromSettings = this.getUserSettings().get('user',{})

        const user: ActiveRideUser = {
            id: this.activity.user?.uuid??userFromSettings.id,
            name: userFromSettings.username??this.getUserName(userFromSettings),
            weight: this.activity.user?.weight??userFromSettings.weight,
            ftp:userFromSettings.ftp,
            gender: userFromSettings.gender
    
        }
        return user
    }

    protected getBike():ActiveRideBike {
        const ar = this.getActivityRide()
        const bike:ActiveRideBike = {
            name: ar.getBike(),
            interface: ar.getBikeInterface()
        }
        return bike
    }

    protected getCurrentPosition(): ActiveRidePosition {
        
        const logs = this.activity?.logs??[]
        if ( !logs.length)
            return 

        const point = logs.at(-1)
        const {lat,lng,elevation,slope} = point
        return {lat,lng,elevation,slope }
    }

    protected startOnlineCheck():void {
        if (!this.onlineStatusHandler) {
            this.onlineStatusHandler = this.onOnlineStatusChange.bind(this)
            this.isOnline = this.getOnlineStatusMonitoring().onlineStatus
            if (this.isOnline)
                this.onConnect({initial:true}).catch( err=>{ this.logError(err,'startOnlineCheck') })

            this.getOnlineStatusMonitoring().start('activeRides',this.onlineStatusHandler)
        }
    }

    protected onOnlineStatusChange(online:boolean) {

        
        try {
            const prev = this.isOnline
            this.isOnline = online
    
            if (prev===true && online===false) {
                this.onDisconnect()
            }
            else if (prev===false && online===true) {
                this.onConnect().catch( err=>{ this.logError(err,'onOnlineStatusChange') })
            }
        }
        catch(err) {
            this.logError(err,'onOnlineStatusChange')
        }
    }

    protected onDisconnect() {
        this.getMessageQueue().onDisconnect()
        this.isSubscribed = false
        // getMessageQueue().onDisconnect() already dropped every broker-side subscription
        this.isSubscribedRouteListEvents = false
    }

    protected async onConnect(props?:{initial:boolean}) {
        const {initial=false} = props??{}

        await this.initList()

        this.getMessageQueue().onConnect()

        // reconnect after connection loss - subscribe again to activity events
        if (!initial && this.current && !this.isSubscribed)
            this.subscribeActivityEvents().catch( err=>{ this.logError(err,'onConnect') })

        // same for the route list's live pill updates, if the route list is still open
        if (!initial && this.routeListObserver && !this.isSubscribedRouteListEvents)
            this.subscribeRouteListEvents()

    }

    protected async subscribeActivityEvents() {       
        const hash = this.current?.ride.routeHash
        const session = this.current?.sessionId
        const updateTopic = `incyclist/activity/+/${hash}/+`
        this.getMessageQueue()?.subscribe(updateTopic,this.onActivityEvent.bind(this), 'incyclist/activity')

        const infoTopic = `incyclist/session/${session}/info`
        this.getMessageQueue()?.subscribe(infoTopic,this.onInfoEvent.bind(this), 'incyclist/session')

        this.isSubscribed = true
    }

    protected onInfoEvent(topic:string) {
        const keys = topic.split('/');
        const session = keys[2];
        this.onActivityInfoEvent(session)
    }

    protected onActivityEvent(topic:string, payload:ActiveRideListMessage) {
        const keys = topic.split('/');
        const session = keys[2];
        const routeHash = keys[3];

        // ignore own events
        if (session===this.current.sessionId)
            return;

        // onTopicMessage() dispatches by filter prefix, not by this handler's own subscribed
        // topic - now that onRouteListActivityEvent() also subscribes under the same
        // 'incyclist/activity' filter (wildcarding every route, not just this ride's), this
        // handler would otherwise start receiving other routes' events too
        if (routeHash!==this.current?.ride?.routeHash)
            return;

        const event = keys[4];

        const handler = this.activityEventHandlers[event]
        if (handler) handler(session,payload)

    }

    protected publishStartEvent() {
        if (!this.current || !this.isOnline)
            return 

        const payload:ActivityStartMessage = {
            user: this.current.user,
            ride: this.current.ride,
            position: this.current.currentPosition,
        }
        const topic:string = `incyclist/activity/${this.session}/${this.getRouteHash()}/start`
        this.getMessageQueue().sendMessage(topic,payload)

    }

    protected onActivityInfoEvent(session:string) { 
        this.logEvent({message:'Received session info request', sessionId:session})
        if (session!==this.current.sessionId)
            return

        const payload:ActivityInfoMessage = {
            user: this.current.user,
            ride: this.current.ride,
            position: this.current.currentPosition,
            rideDistance: this.current.currentRideDistance,
            duration: this.current.currentDuration,
            lap: this.current.currentLap
        }

        const topic:string = `incyclist/activity/${this.session}/${this.getRouteHash()}/info`
        this.getMessageQueue().sendMessage(topic,payload)

    }


    protected onActivityStartEvent(session:string, payload:ActivityStartMessage) {

        const prevActive = this.others?.length

        try {

            // ignore activity if it already exists in our list
            const others = this.others??[]
            if (others.some( ar=>ar.sessionId===session ) )
                return

            // ... or is the current user
            if (payload.user?.id && payload.user?.id===this.current.user?.id)
                return

            // ... or the user is already in the list
            if (payload.user?.id && others.some( ar=>ar.user?.id===payload.user?.id ) )
                return



            const entry: ActiveRideEntry = {
                id: Date.now().toString(),
                tsLastUpdate:Date.now(),
                ...payload,
                sessionId:session
            }
            this.addActiveRide( entry)

            const remote = { uuid:payload.user?.id, session}

            if ( prevActive===0) {
                this.isStarted = true
                this.logEvent({message:'group ride started', active:this.others.length+1, activityId:this.activity?.id, route:this.activity.route?.title, routeHash:this.getRouteHash(),remote})
            }
            else {
                this.isStarted = true
                this.logEvent({message:'group ride user joined', active: this.others.length+1, activityId:this.activity?.id, route:this.activity.route?.title, routeHash:this.getRouteHash(),remote } )

            }

            if (!payload.user) {
                this.lookupRemoteRider(session).then( resolved=>{ if (resolved) this.emitUpdate() }).catch( err=>{ this.logError(err,'onActivityStartEvent') })
            }

            this.emitUpdate()
        }
        catch(err) {
            this.logError(err,'onActivityStartEvent')
        }
    }

    protected async getRemoteActivityDetails( sessionId:string) {
        const items = await this.getApi().getBySessionId(sessionId)

        if (!items.length)
            return

        let item = items[0]
        if (item.sessionId!==sessionId) {
            item = items.find( i=>i.sessionId===sessionId)
            if (!item)
                return
        }

        const others = this.others??[]
        const localItem = others.find( e=>e.sessionId===sessionId) 
        if (localItem) {
            localItem.user = item.user
            localItem.id = item.id
            localItem.bike = item.bike
            localItem.ride = item.ride
        }
        // an entry that was removed while the lookup was running (rider stopped) must not be re-added
        return item


    }

    protected publishUpdateEvent(payload) {
        if (!this.current || !this.isOnline)
            return

        const topic:string = `incyclist/activity/${this.session}/${this.getRouteHash()}/update`
        // 'ts' lets the consumer detect messages that were queued while offline and only
        // reached the broker after a delay, so it can coalesce a reconnect burst
        this.getMessageQueue().sendMessage(topic,{...payload, ts: Date.now()})
    }

    protected async onActivityUpdateEvent(session:string,payload:ActivityUpdateMessage):Promise<void> {
        try {

            // ignore events published by ourselves
            if (session===this.session )
                return

            const prevActive = this.others?.length
            let existing = (this.others??[]).find( ar=>ar.sessionId===session )
            const isNew = !existing

            // the entry is added synchronously (before any await), so a burst of updates
            // for the same session can never produce more than one entry
            if (!existing) {
                existing = { id:Date.now().toString(), sessionId:session } as ActiveRideEntry
                this.addActiveRide(existing)
                this.isStarted = true
            }
            this.applyLiveData(existing, payload)

            if (isNew)
                this.logJoined(prevActive, { session })

            this.emitUpdate()

            if (!existing.user) {
                const resolved = await this.lookupRemoteRider(session)
                if (resolved)
                    this.emitUpdate()
            }

        }
        catch(err) {
            this.logError(err,'onActivityUpdateEvent')

        }


    }

    protected applyLiveData(entry:ActiveRideEntry, payload:ActivityUpdateMessage) {
        entry.currentPosition = payload.position
        entry.currentDuration = payload.duration
        entry.currentPower = payload.power
        entry.currentRideDistance = payload.rideDistance
        entry.currentSpeed = payload.speed
        entry.currentLap = payload.lap
        entry.tsLastUpdate = Date.now()
    }

    protected logJoined(prevActive:number, remote:{uuid?:string, session:string}) {
        const message = prevActive===0 ? 'group ride started' : 'group ride user joined'
        this.logEvent({message, active:this.others.length+1, activityId:this.activity?.id, route:this.activity?.route?.title, routeHash:this.getRouteHash(), remote})
    }

    /**
     * Resolves the details of a remote rider via REST, at most once at a time per session.
     * After an unresolved (or failed) lookup, the session is not looked up again until a
     * growing backoff period has passed.
     * @returns true if the rider could be resolved
     */
    protected async lookupRemoteRider(session:string):Promise<boolean> {
        const inFlight = this.lookupsInFlight.get(session)
        if (inFlight!==undefined)
            return inFlight

        const backoff = this.lookupBackoff.get(session)
        if (backoff && Date.now()<backoff.until)
            return false

        const promise = this.getRemoteActivityDetails(session)
            .then( item => item?.user!==undefined && item?.user!==null)
            .catch( err => { this.logError(err,'lookupRemoteRider'); return false })
            .then( resolved => {
                if (resolved) {
                    this.lookupBackoff.delete(session)
                }
                else {
                    const delay = Math.min((backoff?.delay ?? LOOKUP_BACKOFF_START/2)*2, LOOKUP_BACKOFF_MAX)
                    this.lookupBackoff.set(session, {delay, until:Date.now()+delay})
                }
                return resolved
            })
            .finally( () => { this.lookupsInFlight.delete(session) })

        this.lookupsInFlight.set(session, promise)
        return promise
    }

    protected addActiveRide( ride:ActiveRideEntry) {
        if (!this.others)
            this.others = []
        this.others.push( ride)

    }

    protected publishStopEvent() {
        if (!this.current || !this.isOnline)
            return 
        
        const topic:string = `incyclist/activity/${this.session}/${this.getRouteHash()}/stop`
        this.getMessageQueue().sendMessage(topic,this.current)

    }

    protected onActivityStopEvent(session, payload) {
        // ignore events published by ourselves
        if (session===this.session )
            return
        
        // no remote rides known ? then we can ignore
        if (!this.others?.length)
            return
        
        const remaining = this.others.filter( ar=> ar.sessionId!==session)
        if (remaining.length===this.others.length)
            return

        this.others = remaining
        this.lookupBackoff.delete(session)
        this.emitUpdate()

        if (!this.isStarted)
            return

        if (this.others.length===0) {
            this.logEvent({message:'group ride finished', reason:'all riders left', activityId:this.activity?.id, route: this.activity.route?.title, routeHash:this.getRouteHash()})
        } 
        else {
            this.logEvent({message:'group ride user left', active: this.others.length+1, activityId:this.activity?.id, route:this.activity.route?.title, routeHash:this.getRouteHash() } )
        }


    }

    protected updateCoaches(){

        try {
            if (!this.current)
                return

            const coachesService = this.getCoachesService()
            const coaches = coachesService.getCoaches()

            if (!coaches?.length) {
                this.coaches = undefined
                return
            }
                

            this.coaches = coaches.map(c=>{
                const props = c.getRidersListDisplayProperties() as ActiveRideEntry

                const routeDistance = props.currentRideDistance

                const entry:ActiveRideEntry = {...props,
                    ride: this.current?.ride,
                }
                return entry
            }) 

        }
        catch(err) {
            this.logError(err,'updateCoaches')
        }
            

    }


    /**
     * Informs the consumers about changes. With the NEARBY_RIDERS_THROTTLE toggle this happens
     * at most once per UPDATE_INTERVAL, changes within the interval are sent together when it ends.
     */
    protected emitUpdate() {
        if (this.pendingEmit)
            return

        const interval = this.getAppState().hasFeature('NEARBY_RIDERS_THROTTLE') ? UPDATE_INTERVAL : 0
        const wait = this.tsLastEmit + interval - Date.now()
        if (wait<=0) {
            this.sendUpdate()
            return
        }

        this.pendingEmit = setTimeout( ()=>{
            delete this.pendingEmit
            try {
                this.sendUpdate()
            }
            catch(err) {
                this.logError(err,'emitUpdate')
            }
        }, wait)
    }

    protected sendUpdate() {
        this.tsLastEmit = Date.now()
        this.observer?.emit('update', this.getDisplayProps())
    }

    protected cleanup()  {
        clearTimeout(this.pendingEmit)
        delete this.pendingEmit
        this.tsLastEmit = 0
        delete this.current
        delete this.others
        delete this.coaches
        delete this.session
        this.isStarted = false

        this.getMessageQueue().unsubscribeAll()
        this.isSubscribed = false
        this.isSubscribedRouteListEvents = false
        this.lookupsInFlight.clear()
        this.lookupBackoff.clear()
        this.observer.stop()

    }

    @Injectable
    protected getOnlineStatusMonitoring ():OnlineStateMonitoringService {
        return useOnlineStatusMonitoring()
    }

    @Injectable
    protected getIncyclistActiveRidesApi():IncyclistActiveRidesApi {
        return new IncyclistActiveRidesApi()
    }

    @Injectable
    protected getAppState() {
        return useAppState()
    }

    @Injectable
    protected getUserSettings ():UserSettingsService {
        return useUserSettings()
    }
    @Injectable
    protected getActivityRide ():ActivityRideService {
        return useActivityRide()
    }
    @Injectable
    protected getRouteList ():RouteListService {
        return useRouteList()
    }

    @Injectable getCoachesService(): CoachesService {
        return getCoachesService()
    }


    @Injectable getUnitConverter() {
        return useUnitConverter()
    }

    protected getUnitConversionShortcuts() {
        return this.getUnitConverter().getUnitConversionShortcuts()

    }


    protected getMessageQueue ():ActiveRideListMessageQueue {
        if (!this.mq)
            this.mq = new ActiveRideListMessageQueue() 
        return this.mq

    }

    protected getApi() {
        return this.getIncyclistActiveRidesApi()
    }

    reset() {
        if (this.observer) {
            this.observer.stop({immediately:true})
            delete this.observer
        }
    }

    

}

export const useActiveRides = () => { return new ActiveRidesService() }

