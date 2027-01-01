import { Singleton } from "../../base/types";
import { Observer, PromiseObserver } from "../../base/types/observer";
import { useRouteList } from "../../routes";
import { useUserSettings } from "../../settings";
import { formatDateTime, formatNumber, formatTime, getLegacyInterface, waitNextTick } from "../../utils";
import { DeviceData, IncyclistCapability, Sport } from "incyclist-devices";
import { ExtendedIncyclistCapability, HealthStatus, useDeviceConfiguration, useDeviceRide } from "../../devices";
import { ActivitiesRepository, ActivitySaveResult, ActivityConverter, ActivityConverterFactory, ActivityDetails, ActivityInfo, ActivityLogRecord, ActivityRoute, ActivityRouteType,  DB_VERSION,DEFAULT_ACTIVITY_TITLE,DEFAULT_SPORT_ACTIVITY_TITLE,ScreenShotInfo } from "../base";
import { FreeRideStartSettings, RouteStartSettings } from "../../routes/list/types";
import { RouteSettings } from "../../routes/list/cards/types";
import { v4 as generateUUID } from 'uuid';
import { RouteInfo, RoutePoint } from "../../routes/base/types";
import { ActivityDashboardDataItem, ActivitySaveState, ActivityState, ActivitySummaryDisplayProperties, ActivitySummaryDonation, ActivityWorkoutSummaryGraph } from "./types";
import { COPY } from "../../settings/support/copy";
import { getDonationChannels, getDonationMode } from "../../settings/support/donation";
import type { DonationChannelId } from "../../settings/support/types";
import { getWorkoutGraphSeries } from "../../workouts";
import type { WorkoutGraphActuals, WorkoutGraphPlan } from "../../ride/page";
import { addDetails, checkIsLoop, getElevationGainAt, getNextPosition, getPosition, getRouteHash, validateRoute } from "../../routes/base/utils/route";
import { Route } from "../../routes/base/model/route";
import { RouteApiDetail } from "../../routes/base/api/types";
import { ActivityStatsCalculator } from "./stats";
import { ActivityDuration } from "./duration";
import { ActivityUploadFactory } from "../upload";
import { getBindings } from "../../api";
import { PastActivityInfo, PastActivityLogEntry, PrevRidesListDisplayProps, useActivityList } from "../list";
import { useAvatars } from "../../avatars";
import clone from "../../utils/clone";
import { buildSummary } from "../base/utils";
import { Injectable } from "../../base/decorators";
import { useUnitConverter } from "../../i18n";
import { createUIActivityDetails } from "../list/utils";
import { sleep } from "../../utils/sleep";
import { TimeAwareService } from "../../clock";

const SAVE_INTERVAL = 5000;
const UPLOAD_MAX_WAIT = 10_000   // in ms, a slower upload continues in the background

const DAY = 24 * 60 * 60 * 1000
const DONATE_CLICKED_PAUSE = 365 * DAY
const DONATE_SHOWN_PAUSE = 30 * DAY
const DONATE_MIN_TIME = 600         // moving time in s
const DONATE_MIN_DISTANCE = 2000    // in m
const DONATE_MIN_ACTIVITIES = 10    // rides over the min. distance within the last 12 months

/**
 * This service is used by the Front-End to manage the state of on ongoing ride (activity),
 * to implement the business logic to display the content for the dashboard
 * and to implement the business logic to save and update the current ride in the local activities repo
 * 
 * The ActivityRide Service implements an Observer pattern, were the Observer is created during start
 * It will then notify potantial consumers about relevant events:
 * 
 * - 'update' - There was an update, which requires the dashboard to be updated
 *  
 * - 'started' - The activity has been started
 * - 'paused' - The activity has been paused
 * - 'resumed' - The activity has been resumed
 * - 'completed' - The activity has been completed
 * - 'saved' - The user has saved the activity. It can't be continued anymore
 * 
 * __Dashboard__
 * 
 * The dasboard component will typically only register for the updates and completed events to udpate its internal state
 * 
 * @example
 * ```
 * const {useActivityRide} = require('incyclist-services');
 * 
 * const service = useActivityRide()
 * 
 * const observer = service.getObserver()
 * if (observer) {
 *    observer
 *      .on('update',(displayProps)=> {console.log(displayProps)})
 *      .on('completed',()=> {console.log('Activity completed')})
 * }
 * ```
 * 
 * __Ride Workkflow__
 * 
 * The business logic of the actual ride, will typically initialize this service and then monitor for request updates 
 * 
 * @example
 * ```
 * const {useActivityRide} = require('incyclist-services');
 * 
 * const service = useActivityRide()
 * 
 * const observer = service.start()
 * if (observer) {
 *    observer
 *      .on('started',()=> {console.log('Activity started')})
 *      .on('completed',()=> {console.log('Activity completed')})
 * }
 * ```
 * 
 * @public
 * @noInheritDoc
 * 
 * 
 * The service has been implemented as singleton to ensure that only one Activity can be active per given time
 * 
 * This service depends on
 *  - User Settings Service ( to get information about the current user ( FTP, weight))
 *  - Route List Service ( to get information about the selected route)
 *  - DeviceRide Service ( to get data from the devices)
 *  

 */


@Singleton
export class ActivityRideService extends TimeAwareService { 

    protected observer: Observer
    protected activity: ActivityDetails
    protected repo: ActivitiesRepository
    protected tsStart: number
    protected tsPauseStart:number
    protected prevLog: ActivityLogRecord
    protected prevLogRouteDistane: number
    protected state: ActivityState = 'idle'
    protected updateInterval:NodeJS.Timeout
    protected tsPrevSave: number
    protected prevEmit: { distance:number, routeDistance:number, speed:number}
    protected saveObserver: PromiseObserver<boolean>
    protected isSaveDone: boolean
    protected isSaving: boolean
    /** why the last attempt to store the activity failed (undefined: it didn't) */
    protected saveError: Exclude<ActivitySaveResult,'saved'>|undefined
    /** the storage-full event is sent once per ride */
    protected storageFullReported = false
    /** decision whether the donation line is shown for this ride (undefined: not decided yet) */
    protected donateDecision: boolean|undefined
    protected isSummaryShown: boolean
    protected stopPromise: Promise<void>

    protected statsCalculator: ActivityStatsCalculator
    protected durationCalculator: ActivityDuration

    protected deviceDataHandler = this.onDeviceData.bind(this)
    protected gearChangeHandler = this.onGearChange.bind(this)
    protected dataHealthHandler = this.onDeviceHealthUpdate.bind(this)

    protected speedHandler: Record<Sport,(speed:number)=>ActivityDashboardDataItem> = {
        'cycling' : this.getCyclingSpeed.bind(this),
        'rowing' : this.getRowingPace.bind(this),
        'running': this.getRunningPace.bind(this)

    }


    protected current: {
        route?:Route
        position?: RoutePoint,       
        deviceData?: DeviceData
        endPos?:number,
        tsDeviceData?: number
        tsUpdate?:number,
        routeDistance?:number        
        elevationGain?: number,
        elevationGainAtPos?: number,
        elevationGainDisplay?:number,
        elevation?:number
        isAutoResume?: boolean,
        showPrev?:boolean,
        dataState: Record<string,HealthStatus>
        prevRides?: Array<ActivityInfo>
        prevRidesLogs?: PastActivityInfo
        lap?:number,
        pointsErrorLogged?: boolean
        info?: string
    }

    constructor() {
        super('ActivityRide')
        this.current = { dataState:{}}
    }

    init(id?:string): Observer { 

        const observer = this.createObserver()

        const doInit = ()=> {


            try {
                delete this.activity
                this.isSaveDone = false
                this.isSaving = false
                this.saveError = undefined
            
                this.current = {
                    deviceData:{},
                    dataState:{}
                }
        
        
                this.observer = observer
                this.state = 'ininitalized'
    
                this.activity = this.createActivity(id)
        
                const settings = useRouteList().getStartSettings()
                if (settings?.type==='Route') {
                    const rs = settings as RouteSettings
                    if (rs.showPrev) {
                        this.initPrevActivities(rs)                
                    }
                    
                }
        
                this.durationCalculator = new ActivityDuration(this.activity)
        
                const ride = this.getDeviceRide()
                ride.on('data',this.deviceDataHandler)
                ride.on('gear-change',this.gearChangeHandler)
        
                waitNextTick().then( ()=>{
                    this.emit('initialized')
                }).catch( err=>{ this.logError(err,'init') })
            }
            catch(err) {
                this.logError(err,'init')
            }

        }

        if (this.observer) {
            this.cleanup().then(doInit ).catch( err=>{ this.logError(err,'init') })

        }
        else {
            doInit()
        }
      


        return observer
    }



    /** 
     * Starts a new activity, should be called once initial pedalling was detected
    */
    start() {
        this.logEvent({message:'start activity'})   
        
        try {
            if (!this.observer)
                this.init()
            if (this.state==='active')
                return;
    
            this.tsStart= this.now()
            this.activity.startTime = new Date().toISOString()
            this.current.tsUpdate = this.tsStart        
            this.statsCalculator = new ActivityStatsCalculator(this.activity,this.logger)
            this._save().catch( err=>{ this.logError(err,'start') })
            this.state = 'active'
            this.tsStart = this.now()
            this.tsPauseStart = undefined
            this.isSaveDone = false
            this.isSaving = false
            this.saveError = undefined
            this.storageFullReported = false
            this.donateDecision = undefined
            this.isSummaryShown = false
    
            this.logEvent({message:'activity started', sport:this.activity.sport??'cycling' })
            this.startWorker()
            this.enableDeviceHealthCheck()
    
            this.emit('started')
    
        }
        catch(err) {
            this.logError(err,'start')
        }
    }

    /**
     * Stops the current activity and finally saves it into the JSON  file
     *
     * Re-entrancy-safe: a concurrent caller while a stop is already in flight
     * awaits the same in-flight promise instead of re-running the method body.
    */
    async stop() {
        if (this.stopPromise!==undefined)
            return this.stopPromise

        this.stopPromise = this.doStop()
        try {
            await this.stopPromise
        }
        finally {
            delete this.stopPromise
        }
    }

    protected async doStop() {

        this.stopWorker()
        if (!this.observer || !this.activity)
            return;

        if (this.state==='paused')  {
            const pauseDuration = (this.now()-this.tsPauseStart)/1000;
            this.activity.timeTotal += pauseDuration
            this.activity.timePause=(this.activity.timePause??0)+pauseDuration
            this.current.tsUpdate = this.now()


        }
        this.logEvent({message:'activity stopped' })

        useDeviceRide().off('data',this.deviceDataHandler)
        useDeviceRide().off('gear-change',this.gearChangeHandler)
        this.disableDeviceHealthCheck()
        this.state = 'completed'

        this.updateActivityTime();

        await this._save()

        this.emit('completed')
        this.tsPauseStart = undefined
        delete this.tsStart


        await waitNextTick()
        delete this.observer
    }

    async cleanup() {
        if (this.stopPromise!==undefined)
            await this.stopPromise
        else if (this.state!=='idle' && this.state!=='completed')
            await this.stop()
        delete this.activity

    }


    pause(autoResume:boolean=false) {
        if (this.state!=='active')
            return;

        this.state = 'paused'
        this.emit('paused')

        this.tsPauseStart = this.now()
        this.current.isAutoResume = autoResume
        this.logEvent({message:'activity paused', autoResume })

        this.updateActivityTime();
        this._save().catch( err=>{ this.logError(err,'pause') })
    }

    /**
     * Saving ends the ride: a paused ride can't be continued while it is being saved or once it was saved.
     * After a failed save it can be continued again
     *
     * @returns false if the ride is paused and must not be resumed
     */
    canContinue():boolean {
        return this.state!=='paused' || this.getSaveState()==='unsaved'
    }

    /** @returns whether the user has saved the current activity */
    getSaveState():ActivitySaveState {
        if (this.isSaving)
            return 'saving'
        return this.isSaveDone ? 'saved' : 'unsaved'
    }

    resume(requester:'user'|'system'='user') {
        if (this.state!=='paused' || !this.canContinue())
            return;

        
        if (requester==='user') {
            this.current.isAutoResume = true
            return;
        }

        const pauseDuration = (this.now()-this.tsPauseStart)/1000;
        this.tsPauseStart = undefined
        this.current.isAutoResume = false

        this.activity.timePause=(this.activity.timePause??0)+pauseDuration
        this.current.tsUpdate = this.now()

        this.state = 'active'
        this.emit('resumed')

        this.logEvent({message:'activity resumed', requester })

        this.updateActivityTime();
        this._save().catch( err=>{ this.logError(err,'resume') })

        this.isSummaryShown = false
    }

    ignoreEndPos() {
        delete this.current.endPos

    }

    getDashboardDisplayProperties() {

        if (!this.current)
            return [];

        try {
            const currentValues = this.getCurrentValues();
            const {time } = currentValues
            const display = Math.floor(time / 3) % 2;
            const avgMaxStats = (display===0) ? this.getAverageValues() :  this.getMaximumValues();
    
            const info = this.buildDashboardInfo(currentValues, avgMaxStats, display);

            let showLog = this.state!=='paused'
            // avoid logging if nothing has changed
            try {
                const infoStr = JSON.stringify(info)
                showLog = (showLog||this.current.isAutoResume)  && (infoStr !== this.current.info)
                this.current.info = infoStr

            
            }
            catch { // ignore            
            }

            if (showLog ) {
                const getLog = (i) => {
                    let health = ''
                    if (i.dataState==='amber') health = '[A]'
                    if (i.dataState==='red') health = '[R]'
                    return `${i.title}${health}:${i.data[0]?.value??''}:${i.data[1]?.value??''}${i.data[1]?.label?'('+i.data[1]?.label+')': ''}`
                }

                this.logEvent({message:'Dashboard update',items:info.map(getLog).join('|')})
            }

            return info
    
        }
        catch(err) {
            this.logError(err,'getDashboardDisplayProperties')
            return []
        }
    }


    protected getRowingPace(speed:number):ActivityDashboardDataItem {
        if (speed>0) {
            const value = 30/speed
            const min = Math.floor(value)
            const sec = Math.floor((value-min)*60)
            const p = sec<10 ? '0':''
            return { value: `${min}:${p}${sec}`, unit:'' }
        }
        else {
            return { value:'', unit:''}
        }
    }
    protected getRunningPace(speed:number):ActivityDashboardDataItem {
        if (speed>0) {
            const value = 60/speed
            const min = Math.floor(value)
            const sec = Math.floor((value-min)*60)
            const p = sec<10 ? '0':''
            return { value: `${min}:${p}${sec}`, unit:'' }
        }
        else {
            return { value:'', unit:''}
        }
    }
    protected getCyclingSpeed(speed:number):ActivityDashboardDataItem { 
        const [C,U] = this.getUnitConversionShortcuts()
        return { value: C(speed, 'speed')?.toFixed(1)??'', unit: U('speed') }
    }

    protected buildDashboardInfo(currentValues, avgMaxStats, display) {


        const { distance, time, speed, power, slope, heartrate, cadence,distanceRemaining,timeRemaining,gear } = currentValues
        const {speedDetails,powerDetails,elevationGain, heartrateDetails,cadenceDetails} = avgMaxStats
        const info = [];
        const [C,U] = this.getUnitConversionShortcuts()


        info.push({
            title: 'Time', data: [
                { value: formatTime(time, true) },
                { value: timeRemaining !== undefined ? `-${formatTime(timeRemaining, true)}` : undefined }
            ]
        });
        info.push({ title: 'Distance', 
            data: [
                { value: C(distance,'distance',{from:'km'})?.toFixed(2)??'', unit: U('distance') }, 
                { value: distanceRemaining === undefined ? undefined : `-${C(distanceRemaining,'distance',{from:'km'}).toFixed(2) }`}] 
            });

        const sport = this.activity?.sport??'cycling'
        info.push({ title: 'Speed', 
                data: [
                    this.speedHandler[sport](speed),
                    speedDetails], 
                dataState: this.current.dataState?.speed 
        });


        info.push({ title: 'Power', data: [{ value: formatNumber(power, 0), unit: 'W' }, powerDetails], dataState: this.current.dataState?.power });
        if (this.activity?.routeType !== 'Free-Ride' && this.activity?.routeType !== 'None') {
            const rf = this.activity?.realityFactor ?? 100;
            const slopeInfo = rf === 100 ? '' : `RF ${rf.toFixed(0)}%`;
            info.push({ title: 'Slope', data: [{ value: formatNumber(slope, 1), unit: '%', info: slopeInfo }, elevationGain] });
        }
        info.push({ title: 'Heartrate', data: [{ value: formatNumber(heartrate, 0), unit: 'bpm' }, heartrateDetails], dataState: this.current.dataState?.heartrate });

        const cadenceUnit = this.activity?.sport==='rowing' ? 'spm' : 'rpm'
        const cadenceInfo = { title: 'Cadence', data: [{ value: formatNumber(cadence, 0), unit: cadenceUnit }, cadenceDetails], dataState: this.current.dataState?.cadence }
        info.push(cadenceInfo);

        if (gear) {
            info.push({ title: 'Gear', data: [{ value: gear }] });
        }

        return info;
    }

    getCurrentValues() {
        const distance = (this.activity?.distance ?? 0) / 1000;
        let speed = (this.current.deviceData?.speed ?? 0);
        const power = (this.current.deviceData?.power ?? 0);
        const slope = this.current.position?.slope;
        const heartrate = this.current.deviceData?.heartrate;
        const cadence = (this.current.deviceData?.cadence ?? 0);
        const time = this.activity?.time ?? 0;
        const position = this.current.position??{}
        const lap = this.current.lap
        const routeDistance = this.current.routeDistance
        const gear = this.current.deviceData?.gearStr
        
        if (this.state!='active' ) {
            speed = 0
        }

        let distanceRemaining = (this.getTotalDistance()/1000-distance)
        if (Number.isNaN(distanceRemaining)) distanceRemaining=undefined
        if (distanceRemaining<0) distanceRemaining=0

        let timeRemaining 
        
        if (speed>0 && this.durationCalculator)  {
            timeRemaining = this.durationCalculator.getRemainingTime(
                {route:this.current.route, speed:this.current.deviceData?.speed,routePos:(this.activity?.distance??0)+(this.activity?.startPos??0), endPos:this.current?.endPos}
            )    
        }

        return { position, distance, routeDistance, time, speed, power, slope, heartrate, cadence, timeRemaining, distanceRemaining,lap, gear };
    }

    protected getAverageValues() {
        try {
            const [C,U] = this.getUnitConversionShortcuts()

            const stats = this.activity?.stats
            const maxSpeed = stats?.speed?.max
            const sport = this.activity?.sport??'cycling'
            const data = this.speedHandler[sport](maxSpeed)

            const speedDetails = this.activity?.sport==='cycling' ?
                { value: formatNumber(C(maxSpeed,'speed'),1), label: 'max' }:
                { value: data.value, label:'max'  };

            const powerDetails = { value: formatNumber(stats?.power?.max, 0), label: 'max' };
            const heartrateDetails = { value: formatNumber(stats?.hrm?.max, 0), label: 'max' };
            const cadenceDetails = { value: formatNumber(stats?.cadence?.max, 0), label: 'max' };
            const elevationGain = { value: C(this.current.elevationGainDisplay ?? 0,'elevation' )?.toFixed(0)??'', label: 'elev. done', unit: U('elevation') };
            return { speedDetails, powerDetails, heartrateDetails, cadenceDetails, elevationGain };
        }
        catch(err) {
            this.logError(err,'getAverageValues',{stats:this.activity?.stats})
            return {}
        }
    }

    protected getMaximumValues() {
        try {
            const [C,U] = this.getUnitConversionShortcuts()


            const stats = this.activity?.stats
            const avgSpeed = stats?.speed?.avg

            const sport = this.activity?.sport??'cycling'
            const data = this.speedHandler[sport](avgSpeed)

            const speedDetails = this.activity?.sport==='cycling' ?
                { value: formatNumber(C(avgSpeed,'speed'),1), label: 'avg' }:
                { value: data.value, label:'max'  };

            const powerDetails = { value: formatNumber(stats?.power?.avg, 0), label: 'avg' };
            const heartrateDetails = { value: formatNumber(stats?.hrm?.avg, 0), label: 'avg' };
            const cadenceDetails = { value: formatNumber(stats?.cadence?.avg, 0), label: 'avg' };

            let elevationGainRemaining = this.getTotalElevation() - (this.current.elevationGainDisplay ?? 0);
            if (Number.isNaN(elevationGainRemaining)) elevationGainRemaining = undefined;
            if (elevationGainRemaining < 0) elevationGainRemaining = 0;
            const value = elevationGainRemaining === undefined ?  undefined: `${C(elevationGainRemaining,'elevation').toFixed(0)}`

            const elevationGain = { value, label: 'elev. todo', unit: U('elevation') };
            return { speedDetails, powerDetails, heartrateDetails, cadenceDetails, elevationGain };

        }
        catch (err) {
            this.logError(err,'getMaximumValues',{stats:this.activity?.stats})
            return {}

        }
    }

    getActivitySummaryDisplayProperties():ActivitySummaryDisplayProperties {

        try {
            const route =  this.getRouteList().getSelected()
            const startSettings:RouteStartSettings = this.getRouteList().getStartSettings()

            const isFreeRide = startSettings?.type==='Free-Ride'
            // A route-less workout (pure structured/ERG session, no GPS/route at all) - not to be
            // confused with "was this a workout ride": a workout ridden against a route also has
            // routeType!=='None' and correctly gets a map/preview like any other route ride.
            const showWorkoutSummary = this.activity?.routeType==='None'
            const saveState = this.getSaveState()
            const isSaving = saveState==='saving'
            const isSaved = saveState==='saved'
            const showSave = this.activity!==undefined && !isSaved;
            const showDelete = this.activity!==undefined && !isSaved;
            const showContinue = this.state!=='completed'

            const hasGPX = this.activity?.logs?.some( (log) => !!log.lat && !!log.lng)
            const showMap = hasGPX || isFreeRide || (route?.description?.hasGpx)
            const preview = showMap ? undefined: route?.description?.previewUrl
            const workoutGraph = showWorkoutSummary ? this.buildWorkoutSummaryGraph(this.activity) : undefined

            if (!this.isSummaryShown) {
                this.logEvent({message:'activity summary shown', showSave, showContinue, showMap, showWorkoutSummary, fileLink: this.activity?.fitFileName})
            }

            this.isSummaryShown = true

            const donation = this.buildDonation()

            const props = {
                activity: createUIActivityDetails(this.activity),

                showSave,
                isSaving,
                isSaved,
                saveError: this.saveError,
                showDelete,
                showContinue,
                canContinue: saveState==='unsaved',
                showMap,
                showWorkoutSummary,
                workoutGraph,
                donation,
                showDonate: !!donation,
                preview,
                units: this.getUnitConverter().getDefaultUnits()


            }
            
    
            return props
    
        }
        catch( err) {
            this.logError(err,'getActivitySummaryDisplayProperties()')
            return {}
        }
    }

    // Builds the plan-vs-actuals data a summary-mode WorkoutGraph needs for a completed,
    // route-less workout activity - mirrors WorkoutRidePageService.buildGraphPlan()'s domain-bound
    // math (same NaN-guard rationale: a malformed step/duration must not propagate NaN into the
    // mobile graph's SVG path strings), but sources actuals from the finished activity's own
    // recorded logs instead of a live ride buffer.
    protected buildWorkoutSummaryGraph(activity?: ActivityDetails): ActivityWorkoutSummaryGraph | undefined {
        const workout = activity?.workout
        if (!workout)
            return undefined

        const ftp = activity?.user?.ftp ?? 0
        const bars = getWorkoutGraphSeries(workout, { ftp, absValues: true })
        const lastBarX = bars.length ? bars.at(-1).x : 0
        const lastLogTime = activity?.logs?.length ? activity?.logs.at(-1).time : 0
        const maxXCandidates = [lastLogTime, lastBarX, workout.duration ?? 0].filter(Number.isFinite)
        const maxX = maxXCandidates.length ? Math.max(...maxXCandidates) : 0
        const maxBarPower = bars.length ? Math.max(...bars.map(b => b.y)) : 0

        const plan: WorkoutGraphPlan = {
            bars,
            ftp,
            ftpLine: ftp,
            domain: { x: [0, maxX], y: [0, maxBarPower * 1.1] }
        }

        const actuals: WorkoutGraphActuals = {
            power: (activity?.logs ?? [])
                .filter(log => Number.isFinite(log.time) && Number.isFinite(log.power))
                .map(log => ({ x: log.time, y: log.power })),
            heartrate: (activity?.logs ?? [])
                .filter(log => Number.isFinite(log.time) && Number.isFinite(log.heartrate))
                .map(log => ({ x: log.time, y: log.heartrate as number })),
            // no "current position" marker makes sense for a finished ride - keep it outside the
            // domain so WorkoutGraphView's marker rendering (position within [xMin,xMax]) is a no-op
            position: -1
        }

        return { plan, actuals }
    }


    /**
     * Decides (once per ride) whether the donation line is shown on the summary.
     * Returns undefined as long as the decision can't be made yet (activity not saved).
     */
    protected canShowDonate(): boolean | undefined {
        try {
            if (this.donateDecision !== undefined)
                return this.donateDecision

            const mode = getDonationMode()
            if (mode === 'website')
                return this.setDonateDecision(false, { mode, reason: 'website-mode' })

            if (this.getSaveState()!=='saved')
                return undefined

            const { reason, activities } = this.getDonateBlockReason()
            if (reason)
                return this.setDonateDecision(false, { mode, reason, activities })

            this.getUserSettings().set('state.donateShown', Date.now())
            this.logEvent({ message: 'donate shown', mode, activities })
            return this.setDonateDecision(true, { mode, activities })
        }
        catch (err) {
            this.logError(err, 'canShowDonate')
        }
        return false
    }

    protected setDonateDecision(showDonate: boolean, info: { mode: string, reason?: string, activities?: number }): boolean {
        this.donateDecision = showDonate
        const event: Record<string, unknown> = { message: 'donate check', showDonate, mode: info.mode }
        if (info.reason !== undefined)
            event.reason = info.reason
        if (info.activities !== undefined)
            event.activities = info.activities
        this.logEvent(event)
        return showDonate
    }

    /** returns the reason why the donation line must not be shown, or undefined if all conditions are met */
    protected getDonateBlockReason(): { reason?: string, activities?: number } {
        const settings = this.getUserSettings()
        const now = Date.now()

        if (settings.getValue('state.donateHidden', 0))
            return { reason: 'hidden' }
        if (now - settings.getValue('state.donateClicked', 0) < DONATE_CLICKED_PAUSE)
            return { reason: 'clicked' }
        if (now - settings.getValue('state.donateShown', 0) < DONATE_SHOWN_PAUSE)
            return { reason: 'recently-shown' }
        if ((this.activity?.time ?? 0) < DONATE_MIN_TIME || (this.activity?.distance ?? 0) < DONATE_MIN_DISTANCE)
            return { reason: 'short-ride' }

        const lastYear = new Date()
        lastYear.setFullYear(lastYear.getFullYear() - 1)
        const activities = this.getRepo().getAll()
            .filter(a => a.summary?.startTime > lastYear.getTime() && a.summary?.distance > DONATE_MIN_DISTANCE).length
        if (activities < DONATE_MIN_ACTIVITIES)
            return { reason: 'usage', activities }

        return { activities }
    }

    protected buildDonation(): ActivitySummaryDonation | undefined {
        if (this.canShowDonate() !== true)
            return undefined

        return {
            text: COPY.summaryText,
            shortText: COPY.summaryShortText,
            links: getDonationChannels().map(c => ({ id: c.id, label: c.label, url: c.url })),
            hideLabel: COPY.hideLabel,
        }
    }

    onDonateClicked(channelId?: DonationChannelId) {
        this.getUserSettings().set('state.donateClicked', Date.now())
        this.logEvent({ message: 'donate clicked', donationChannel: channelId ?? 'unknown', source: 'summary' })
    }

    onDonateHidden() {
        this.getUserSettings().set('state.donateHidden', Date.now())
        this.donateDecision = false
        this.logEvent({ message: 'donate hidden', source: 'summary' })
    }

    getActivity():ActivityDetails {
        return this.activity
    }

    setTitle(title:string) {
        this.activity.title = title;
        this._save().catch( err=>{ this.logError(err,'setTitle') })
    }

    async delete() {

        if (this.state==='idle' || !this.observer)
            return;

        if (this.state!=='completed') {
            await this.stop()
        }

        await this.getRepo().delete(this.activity.id)
        this.state = 'idle'
    }


    /**
     * Provides the save that is currently running, e.g. to follow it in a summary that was opened again
     *
     * @returns the observer that was returned by save(), or undefined if the activity is not being saved
     */
    getSaveObserver():PromiseObserver<boolean>|undefined {
        return this.isSaving ? this.saveObserver : undefined
    }

    /** user requested save: will save the activity, convert into TCX and FIT and upload to connected apps*/
    save():PromiseObserver<boolean> {

        if (this.saveObserver) {
            return this.saveObserver
        }

        const emit = (event,...args) =>{
            if (this.saveObserver)
                this.saveObserver.emit(event,...args)
        }

        const activity = this.activity
        this.isSaving = true

        const run = async():Promise<boolean> => {
            await sleep(5)  // give UI time to attach listeners before emitting

            let success = false;

            try {
                emit('start',success)

                const storing = this._save().then( result => this.onUserSaveResult(activity,result))
                success = await this._convertAndUpload()
                const stored = await storing

                // an activity that could not be stored stays unsaved: the user can fix the cause (e.g. free up space) and try again
                if (stored!=='saved') {
                    success = false
                    emit('save.error',stored)
                }

            }
            catch {
                success = false
            }

            this.isSaving = false
            emit('done',success)

            // also after a failure: otherwise the next save() would return this finished save
            delete this.saveObserver
            return success
        }

        this.saveObserver = new PromiseObserver<boolean>(run())
        return this.saveObserver

    }

    /**
     * Provides the Observer
     * 
     * @return [[Observer]] the current observer or _undefined_ if init() hasn't been called
     */
    getObserver():Observer {
        if (this.state==='idle')
            return undefined
        return this.observer

    }



    addScreenshot( screenshot: ScreenShotInfo) {
        if (!this.activity)
            return;

        if (!this.activity.screenshots)
            this.activity.screenshots = []

        this.activity.screenshots.push(screenshot)        
    }

    onRouteUpdate(points:Array<RoutePoint>) {

        if (this.activity.routeType==='Free-Ride') {
            points.forEach( (p,cnt) => {
                p.elevation = 0;
                p.slope = 0;
                p.cnt=cnt
            })
        }

        this.current.route.details.points = points
        validateRoute(this.current.route)

        this.current.route.details.distance = points.at(-1).routeDistance
        addDetails(this.current.route,this.current.route.details)
    }


    getPrevRideStats(  current:ActivityLogRecord):PastActivityInfo {

        const activities = this.current.prevRides
        if (!activities?.length)
            return []

        const logs =  activities.map( ai=> { return this.getPrevActivityLog(ai,current)})?.filter( a => a!==null)
        if (logs.length===0)
                return logs
        
        logs.push( this.getCurrentActivityLog(activities[0],current))     
        logs.sort( (a,b) => b.distance-a.distance)

        
        this.current.prevRidesLogs = logs
        
        return logs
    }

    getPrevRidesListDisplay( maxEntries:number=12):Array<PrevRidesListDisplayProps> {

        
        const prevRides = this.current.prevRidesLogs
        if (!prevRides?.length)
            return []

        const sorted = prevRides.filter(a=>a!==null).sort( (a,b) => b.routeDistance-a.routeDistance);
        const props:Array<PrevRidesListDisplayProps> = sorted.map( (a,idx)=>{
            const position = idx+1;
            const key = a.title==='current' ? 'current' : `${a.tsStart}`
            const avatar = useAvatars().get(key)
            return {position,avatar,...a}
        })

        const selected = this.selectPrevRidesRows(props, maxEntries)

        let logInfo = ''
        try {
            const buildLog = (pr) => {
                const distanceGap= typeof pr.distance==='object' ? `${pr.distance?.value}${pr.distance?.unit}` : pr.distance

                return `${pr.position}:${pr.avatar?.shirt}-${pr.avatar?.helmet}:${pr.title}:${pr.timeGap}:${distanceGap}`
            }

            logInfo = `(${selected.length}/${prevRides.length})`
                      + selected.map(buildLog).join(',')

        }
        catch { // ignore
        }
        this.logEvent({message:'PrevRides', prevRides:logInfo})



        return selected
    }

    /**
     * Selects which rows of an already position-sorted field to display.
     *
     * At maxEntries>=3, always keeps the current-position leader, last place and the "current"
     * (live) rider (deduplicated - a rider can occupy more than one of those roles). Below that
     * threshold the leader/last-place guarantee is dropped (it would alone exceed the budget) and
     * only the current rider is mandatory. Either way, any remaining budget is filled by walking
     * outward from the current rider, alternating one neighbor above / below.
     */
    protected selectPrevRidesRows( props:Array<PrevRidesListDisplayProps>, maxEntries:number):Array<PrevRidesListDisplayProps> {
        if (props.length<=maxEntries)
            return props

        const currentIdx = props.findIndex( a=> a.title==='current')

        const selectedIdx = new Set<number>()
        if (maxEntries>=3) {
            selectedIdx.add(0)
            selectedIdx.add(props.length-1)
        }
        if (currentIdx>=0)
            selectedIdx.add(currentIdx)

        let above = currentIdx-1
        let below = currentIdx+1
        let takeAbove = true

        while (selectedIdx.size<maxEntries && (above>=0 || below<props.length)) {
            const canAbove = above>=0
            const canBelow = below<props.length
            const useAbove = canAbove && (takeAbove || !canBelow)

            if (useAbove) {
                selectedIdx.add(above)
                above--
            }
            else {
                selectedIdx.add(below)
                below++
            }
            takeAbove = !takeAbove
        }

        return Array.from(selectedIdx).sort((a,b)=>a-b).map( i=>props[i])
    }



    protected getPrevActivityLog(ai:ActivityInfo,current:ActivityLogRecord):PastActivityLogEntry|null {
        try {
            if (!ai.details || !ai.summary) {
                return null;
            }

            const logs = ai.details.logs
            const totalDistance = ai.summary.distance

            // we are beyond the totals distance ridden in the previous ride -> skip
            if (!current?.distance ||current.distance>totalDistance)
                return null

            const sameTime = this.getRecordWithSameOrBiggerTime(logs,current)
            if (!sameTime) 
                return null
                
            const {power,heartrate,distance} = sameTime

            // calculate distance Gap, based on the record with same (or larger) timestamp
            const {distanceGap,routeDistance,lat,lng} = this.calculateDistanceGap(ai,sameTime,current)

            const [C,U] = this.getUnitConversionShortcuts()
            const speed = { value:C(sameTime.speed, 'speed',{digits:1}), unit:U('speed')}

            // calculate time Gap, based on the record with same (or larger) distance
            const sameDistance = this.getRecordWithSameOrBiggerDistance(logs,current)
            if (!sameDistance)
                return null
            const timeGap = this.calculateTimeGap(sameDistance,current)

            const routeHash = ai.summary.routeHash
            const routeId = ai.summary.routeId
            const tsStart = ai.summary.startTime
            const title = new Date(ai.summary.startTime).toLocaleDateString()

            const calculate = {time:current.time, routeHash,routeId,tsStart,title,power,heartrate,speed,distance,timeGap,distanceGap,routeDistance,lat,lng} as  PastActivityLogEntry
            



            return  calculate 
        }
        catch(err) {
            this.logError(err,'getPrevActivityLog')
            return null;
        }        
    }

    protected getRecordWithSameOrBiggerTime(logs,current) {

        let res = clone(logs.find( (log) => {
            if (log.time>=current.time) {
                return true
            }
            return false
        }))

        if (res) {
            // At this point, res is the first record equal to or beyond the same timestamp as in current ride
            if (Math.abs(res.time-current.time)>0.1) {                
                const t = res.time-current.time
                const v = res.speed/3.6
                res.distance-=(v*t)
            }            
        }
        else {
            res = clone(logs.at(-1))
        }
        
        return res
    }

    protected calculateDistanceGap(ai:ActivityInfo,res,current) {
       
        
        const distanceDelta = current.distance-res.distance
        const routeDistance = res.distance + ai.summary.startPos

        let lat,lng;
        if ( this.current?.route?.description?.hasGpx) {
            const point = getPosition(this.current.route,{distance:routeDistance,nearest:true})
            lat = point?.lat
            lng = point?.lng
        }


        const [C,U] = this.getUnitConversionShortcuts()       
        const units = this.getUnitConverter().getUnits()
        let distanceGap
        if (units==='metric') {
            if (distanceDelta<1000)
                 distanceGap = { value:C(distanceDelta,'distance',{to:'m', digits:0}),unit:'m'}
            else  {
                const digits = distanceDelta<10000 ? 1: 0
                distanceGap = { value:C(distanceDelta,'distance',{to:'km', digits}),unit:'km'}
            }
        }
        else {
            const yards = C(distanceDelta,'distance',{from:'m',to:'yd'})
            const miles = C(distanceDelta,'distance',{from:'m',to:'mi'})

            if (yards<1000)
                 distanceGap = { value:C(distanceDelta,'distance',{to:'yd', digits:0}),unit:'yd'}
            else  {
                const digits = miles<10 ? 1: 0
                distanceGap = { value:C(distanceDelta,'distance',{to:'mi', digits}),unit:'mi'}
            }

        }

        return {distanceGap, routeDistance,lat,lng}
    }

    protected calculateTimeGap(sameDistance,current) { 
        const s = sameDistance.distance-current.distance
        const v = sameDistance.speed/3.6
        const t = Math.abs(v)<1e-6  ? Infinity : s/v
        sameDistance.time-=t;         

        const timeDelta = sameDistance.time-current.time
        const prefix = Math.sign(timeDelta)>0 ? '+' : '-'
        const timeGap = prefix+ ( Math.abs(timeDelta)<60 ? `${Math.abs(timeDelta).toFixed(1)}s` : formatTime(Math.abs(timeDelta),true) )

        return timeGap

    }

    protected getRecordWithSameOrBiggerDistance(logs,current) { 
        const res = clone(logs.find( (log) => {
            if (log.distance>=current.distance) {
                return true
            }
            return false
        }))

        return res
    }

    protected getCurrentActivityLog(ai:ActivityInfo,current:ActivityLogRecord):PastActivityLogEntry|null {
        try {
            const timeGap = ''
            const distanceGap = ''
            const routeHash = ai.summary.routeHash
            const routeId = ai.summary.routeId
            const tsStart = ai.summary.startTime
            const title = 'current'
            const {power,heartrate,distance,lat,lng} = current

            const [C,U] = this.getUnitConversionShortcuts()
            const speed = { value:C(current.speed,'speed',{digits:1}), unit:U('speed')}

            const calculate = {routeHash,routeId,tsStart,title,power,heartrate,speed,distance,timeGap,distanceGap,lat,lng} as  PastActivityLogEntry
            calculate.routeDistance = calculate.distance + ai.summary.startPos
            return  calculate 
        }
        catch(err) {
            this.logError(err,'getCurrentActivityLog')
            return null
        }
        
    }

    
    protected onPositionUpdate(position:RoutePoint) {
        this.current.position = position
    }

    protected onGearChange(gearStr:string) {
        if (!this.current.deviceData)
            this.current.deviceData = {}
        this.current.deviceData.gearStr = gearStr
        this.emit('data', {gear: gearStr})
    }

    /** Whether the data shows that the user is pedalling. Devices that only provide speed are trusted on speed */
    protected isMoving({power,speed,cadence}:DeviceData):boolean {
        if (power>0)
            return true
        const isSpeedOnly = power===undefined && cadence===undefined
        return speed>0 && (isSpeedOnly || cadence>0)
    }

    protected onDeviceData(data:DeviceData) {

        // not initialized yet
        if (!this.current)
            return 

        if (!data)
            return;


        try {
            this.current.tsDeviceData = Date.now()

            const update:DeviceData = {...data}
            if (data.distance<0 || data.speed===0) {
                update.distance = 0;
                update.speed=0
            }
           
            this.current.deviceData = { ...this.current.deviceData, ...update}

            if (this.state==='active') {
                if (update.speed===0) {
                    this.pause(true)
                    return;
                }
            }
            else if (this.state==='paused') {
                if ( this.isMoving(data) && this.current.isAutoResume && this.canContinue()) {
                    this.resume('system')
                    return;
                }
                this.emit('data')
            }
            else  {
                if (this.state==='ininitalized' && (data.speed>0) && this.getSaveState()==='unsaved') {
                    this.start()
                }

                // not yet emitted 
                this.emit('data')
                return;
            }
    
        }
        catch(err) {
            this.logError(err,'onDeviceData')
        }        
    }

    protected initPrevActivities(settings:RouteSettings) {
        try {
            if (!this.current || !this.activity?.route)
                return

            this.current.showPrev = settings.showPrev
            this.current.prevRides = undefined

            const {startPos,realityFactor} = settings
            const routeId = this.activity.route.id
            const routeHash = this.activity.route.hash
            // the ride copy already exists by this point (init() calls createActivity() first),
            // so this is the fact of what was actually applied, not a prediction of it - unlike
            // the pre-ride dialogs, which have no ride copy yet to ask
            const smoothingLevel = this.getRouteList().getAppliedSmoothingLevel()
            const filter = { routeId,routeHash,startPos,realityFactor,smoothingLevel,minTime:30, minDistance:500}

            useActivityList()
                .getPastActivitiesWithDetails(filter)
                .then( prevRides=> {
                    this.current.prevRides = prevRides
                    this.observer.emit('list.init',prevRides)
                })
                .catch( err=>{ this.logError(err,'initPrevActivities') })

        }
        catch(err) {
            this.logError(err,'initPrevActivities')
        }
    }

    protected enableDeviceHealthCheck() { 
        const devices = this.getDeviceRide()    
        devices.on( 'health', this.dataHealthHandler)
    }

    protected disableDeviceHealthCheck() { 
        const devices = this.getDeviceRide()    
        devices.off( 'health', this.dataHealthHandler)
    }


    protected onDeviceHealthUpdate(udid:string,status:HealthStatus, capabilities:Array<ExtendedIncyclistCapability>) {
        // not initialized yet
        if (!this.current)
            return 

        try {
            capabilities.forEach(capability => {
                this.current.dataState[capability.toLowerCase()] = status
            })
    
        }
        catch(err) {
            this.logError(err,'onDeviceHealthUpdate')
        }
    }


    /** @ignore */
    emit(eventName: string | symbol, ...args): boolean {
        if (!this.observer)
            return;

        const event = typeof(eventName)==='string' ? eventName : eventName.toString()
        this.observer.emit(event,...args)        
    }

    protected async _save():Promise<ActivitySaveResult> {

        if (!this.activity)
            return 'saved'

        try {
            const summary = buildSummary(this.activity)
            const info = {summary,details:this.activity}
            this.tsPrevSave = this.now()
            const result = await this.getRepo().save(info,true)
            this.onSaveResult(result)
            return result ?? 'saved'
        }
        catch (err) {
            this.logError(err,'_save')
            return 'failed'
        }
    }

    /** The ride ends as soon as it is stored: conversion and upload might take much longer */
    protected onUserSaveResult(activity:ActivityDetails, result:ActivitySaveResult):ActivitySaveResult {
        // the next ride was started already: that one is not saved and goes on
        if (this.activity!==activity)
            return result

        if (result==='saved') {
            this.saveError = undefined
            this.isSaveDone = true
            this.emit('saved')
        }
        else {
            this.saveError = result
        }
        return result
    }

    protected onSaveResult(result:ActivitySaveResult|undefined) {
        if (result!=='storage-full')
            return

        // the user has to free up space: not an error of the app, so it is only logged as information and reported once per ride
        this.logEvent({message:'save failed', reason:'storage full', activity:this.activity?.id})
        if (!this.storageFullReported) {
            this.storageFullReported = true
            this.emit('storage-full')
        }
    }

    protected async _convertAndUpload():Promise<boolean> {

        const activity = this.activity
        const successes: Array<string> = [] 

        const promises = [
            this.convert('TCX').then( ()=>successes.push('tcx')),
            this.convert('FIT').then( ()=>successes.push('fit')),
        ]

        await Promise.allSettled( promises)
        this.logEvent( {message:'conversion finished, '})

        // the ride was left or deleted in the meantime
        if (this.activity!==activity)
            return false

        const convertSuccess = successes.length>0
        let uploadSuccess:boolean

        let format:string = 'tcx'
        if (activity.sport==='rowing' ) {
            if (successes.some(e=>e==='fit'))
                format = 'fit'
        }
        else if (!successes.some(e=>e==='tcx')) {
            format = 'fit'
        }


        if (convertSuccess) {
            uploadSuccess = await this.upload(format)
        }

        return convertSuccess && uploadSuccess

    }

    protected getSaveInterval():number{
        return SAVE_INTERVAL
    }

    protected async updateRepo():Promise<void> {
        if (!this.tsPrevSave || (this.now()-this.tsPrevSave)>this.getSaveInterval()) {
            try {
                await this._save()   
            }
            catch {
                // ignore
            }
        }

    }

    protected async getTargetFileName(format:string):Promise<string> {
        let fileName = this.activity.fileName.replace('json',format)

        // mobile binding stores JSON files via mmkv
        // convert mmkv:/db_activities/<id>.<format> to a real file path
        if (fileName.startsWith('mmkv:/db_')) {
            const fs = this.getFileSystemBinding()
            const appDir = this.getBindings().appInfo.getAppDir()
            const activitiesDir = this.getBindings().path.join(appDir, 'activities')
            await fs.ensureDir(activitiesDir)
            const baseName = fileName.split('/').pop()
            fileName = this.getBindings().path.join(activitiesDir, baseName)
        }
        return fileName
    }

    protected async convert(format:string):Promise<boolean> {

        const emit = (event,...args) =>{
            if (this.saveObserver)
                this.saveObserver.emit(event,...args)
            else {
                try {
                    throw new Error('')
                }
                catch(err) {
                    console.log('~~~ WARN: emitting on non existing observer', event.args, err.stack)
                }
                
            }
        }

        const fs = this.getFileSystemBinding()
        emit('convert.start',format)
        try {
            const data = await ActivityConverter.convert(this.activity,format)

            emit('convert.done',format,true)

            if (format.toLowerCase()==='fit') {
                const fileName = await this.getTargetFileName('fit')
                await fs.writeFile(fileName, Buffer.from(data as ArrayBuffer))
                this.activity.fitFileName = fileName
            }

            if (format.toLowerCase()==='tcx') {
                const fileName = await this.getTargetFileName('tcx')
                await fs.writeFile(fileName, Buffer.from(data as string))
                this.activity.tcxFileName = fileName
            }
            this._save().catch( err=>{ this.logError(err,'convert') })
            emit('save.done',format,true)

            return true
        }
        catch(err) {
            console.log('# convert error', err.message)
            emit('convert.error',format,err)
            return false
        }
    }

    protected async upload(format:string):Promise<boolean> {

        const factory =  this.getActivityUploadFactory()
        const activity = this.activity
        const observer = this.saveObserver
        let timedOut = false

        const run = async ():Promise<boolean> => {
            try {
                await factory.upload( activity, format.toLowerCase())
                if (timedOut)
                    await this.saveLateUpload(activity)
                observer?.emit('upload.done', format, true)
                return true
            }
            catch(err) {
                observer?.emit('upload.error', format, err)
                return false
            }
        }

        observer?.emit('upload.start',format)

        let timer:ReturnType<typeof setTimeout>
        const timeout = new Promise<boolean>( resolve => {
            timer = setTimeout( ()=> {
                timedOut = true
                this.logEvent({message:'activity upload continues in background', activity:activity?.id})
                resolve(false)
            }, UPLOAD_MAX_WAIT)
        })

        return Promise.race([run(),timeout]).finally( ()=> { clearTimeout(timer) })
    }

    /** The upload has added the links to the activity, but the ride might have been left - or deleted - in the meantime */
    protected async saveLateUpload(activity:ActivityDetails):Promise<void> {
        const repo = this.getRepo()
        if (repo.get(activity.id))
            await repo.save({summary:buildSummary(activity),details:activity},true)
    }

    protected getRepo() {
        if (this.repo)
            return this.repo

        return new ActivitiesRepository()
    }

    protected createLogRecord():ActivityLogRecord{
        const prevLogs = this.activity.logs
        const prev = prevLogs?.length ? prevLogs.at(-1) : undefined
        const time = this.activity.time
        const timeDelta = prev? time-prev.time : time
        const deviceData = this.current?.deviceData

        const distance = (this.current.routeDistance??this.activity.startPos??0)-(this.activity.startPos??0)
        this.prevLogRouteDistane = this.current.routeDistance

        const log:ActivityLogRecord = {
            time,
            timeDelta,
            speed:deviceData?.speed,
            cadence:deviceData?.cadence,
            heartrate:deviceData?.heartrate,
            power:deviceData?.power,
            distance,
            slope: this.current.position?.slope,
            elevation: this.current.position?.elevation
        }
        if (this.current?.position?.lat && !Number.isNaN(this.current?.position?.lat))
            log.lat = this.current?.position?.lat
        if (this.current?.position?.lng && !Number.isNaN(this.current?.position?.lng)) {
            log.lng = this.current?.position?.lng
        }

        return log;
    }

    protected createActivity(requestedId?:string):ActivityDetails {

        const user = this.getUserSettings().get('user',{})
        const {weight,ftp} = user
        const uuid = this.getUserSettings().get('uuid',undefined)
                
        // the activity has to aggregate over the very same route the ride is ridden against,
        // otherwise its total elevation and its per-sample elevations disagree
        let selectedRoute = this.getRouteList().getRideRoute()
        const startSettings:RouteStartSettings = this.getRouteList().getStartSettings()
        // the level actually applied, never the one requested (see getAppliedSmoothingLevel) -
        // this is what makes the activity a true record of the conditions the ride was under
        const smoothingLevel = this.getRouteList().getAppliedSmoothingLevel()



        this.tsStart= this.now()
        const startTime = new Date().toISOString()
        this.current = {deviceData:{},dataState:{}}

        let startPos = 0;
        let endPos,segment
        let realityFactor
        let routeName
        let routeId
        let routeHash
        let routeTitle
        let routeType:ActivityRouteType;


        switch (startSettings?.type) {
            case 'Free-Ride':
                {
                    const s = (startSettings as FreeRideStartSettings)
                    selectedRoute =  this.createFreeRide(s)
                    realityFactor = 0;
                    routeName = 'Free Ride';
                    routeType = 'Free-Ride';
                    routeHash = ''
                    this.current.position = getPosition(selectedRoute,{cnt:0})
                
                }
                break;
            case 'Route':
                {
                    if (!selectedRoute?.points?.length) { 
                        this.logEvent( {message:'route does not have any points', route:selectedRoute?.description.title, 
                            hasGPX: selectedRoute?.description.hasGpx,
                            descPoints: selectedRoute?.description?.points?.length,
                            detPoints: selectedRoute?.details?.points?.length,
                        })
                    }


                    validateRoute(selectedRoute)
                    const s = (startSettings as RouteSettings)
                    startPos = s.startPos
                    endPos = s.endPos
                    segment = s.segment
                    this.current.endPos = s.endPos
                    realityFactor = s.realityFactor
                    routeId = selectedRoute.description.id
                    routeHash = selectedRoute.description.routeHash?? getRouteHash(selectedRoute.details)
                    routeName = selectedRoute.description.originalName??selectedRoute.description.title
                    routeTitle = selectedRoute.description.title
                    routeType = selectedRoute.description.hasVideo ? 'Video':'GPX'
                    this.current.position = getPosition(selectedRoute,{distance:startPos})
                }
                break;
            default:
                if (!selectedRoute) { // Workout only mode - getRideRoute() can hand back
                                       // `null` (not just `undefined`) once RouteListService.
                                       // unselect() has run, so both must be treated the same
                                       // way here or routeType is left unset instead of 'None'
                                       // and updateActivityState() keeps calling into route
                                       // logic with no route for the rest of the ride.
                    realityFactor = 0
                    routeName = 'Workout'
                    routeType = 'None'
                    this.current.position = undefined
                }
        }

        const sport = this.getDeviceRide().getSport()??'cycling'
        const prefix = `${DEFAULT_SPORT_ACTIVITY_TITLE[sport]??'Incyclist'}`;
        const title = `${prefix}: ${routeName}`
        const id = requestedId ?? generateUUID()
        const date = formatDateTime (new Date (), "%Y%m%d%H%M%S", false)
        const name = `${prefix}-${date}`
        const fileName = this.getRepo().getFilename(name)
        const route:ActivityRoute = {name:routeName, hash:routeHash, title:routeTitle}

        

        if (routeId)
            route.id = routeId

        this.current.routeDistance = startPos
        this.current.route = selectedRoute
        this.current.elevationGain = 0
        this.current.elevationGainDisplay = 0
        this.current.elevationGainAtPos = realityFactor>0 ? getElevationGainAt(selectedRoute,startPos) : 0
        this.current.tsUpdate = this.now()
        

        const activity:ActivityDetails =  { 
            type:'IncyclistActivity',version:DB_VERSION,  
            title,id,name,routeType,
            user: {uuid,ftp,weight},
            route,
            startTime,
            time:0, 
            timePause:0,
            timeTotal:0,
            distance:0,
            totalElevation:0,
            logs:[],
            startPos,endPos,segment,realityFactor,smoothingLevel,
            fileName,
            sport
        }

        return activity
        
    }

    protected changeTitle(newTitle:string) {
        if (!newTitle?.length)
            return;

        this.activity.title = newTitle

    }


    protected updateActivityState() {


        // TODO: if (control) device is unheathly calculate speed based on current power and slope
        // state is stored here: this.current.dataState[capability.toLowerCase()] 

        if (this.state!=='active')
            return;

        const tsNow = this.now()
        const t = (tsNow-this.current.tsUpdate)/1000
        this.updateActivityTime()

        try {

            // calculate distance since last update
            const speed = this.current.deviceData?.speed ?? 0;
            const v = speed / 3.6;
            const distance = v*t;
            
            // update total distance counters
            this.activity.distance+=distance
            this.current.routeDistance+=distance
            
            if (Math.abs(distance)>1e-6 && this.activity.routeType!=='None') {

                // update position and elevation gain
                const prev = this.current.position

                if (!this.current?.route?.points && !this.current.pointsErrorLogged) {
                    this.logEvent({message:'error', error:'route does not have any points', route:this.current.route})
                    this.current.pointsErrorLogged = true;
                }

                const position = getNextPosition(this.current.route,{routeDistance:this.current.routeDistance,prev:this.current.position} ) ??
                                getNextPosition(this.current.route,{distance,prev:this.current.position} ) 
                this.current.position = position??prev

                if (this.activity.realityFactor>0) {
                    const gain = getElevationGainAt(this.current.route, this.current.routeDistance)
                    const prevGain = this.current.elevationGainAtPos
                    this.current.elevationGain += ((gain-prevGain)* this.activity.realityFactor / 100)
                    this.current.elevationGainDisplay += (gain-prevGain)
                    this.current.elevationGainAtPos = gain
                    this.activity.totalElevation = this.current.elevationGain
                }


            }
        }
        catch(err) {
            this.logError(err,'updateActivityState')
        }

        this.current.tsUpdate = tsNow

    }

    protected getTotalDistance():number {
        try {
            const route = this.current.route
            if (!route || !this.activity)
                return 0;

            const isLoop = checkIsLoop(route)
            const totalRouteDistance = this.current?.endPos ?? route.distance ?? route.points?.at(-1)?.routeDistance
            if (isLoop) {
                const currentLap = Math.floor((this.current.routeDistance??0)/totalRouteDistance)
                return totalRouteDistance-(this.activity.startPos??0)+currentLap*totalRouteDistance
            }
            else {
                return totalRouteDistance-(this.activity.startPos??0)
            }
        }
        catch(err) {
            this.logError(err,'getTotalDistance')
            return 0
        }
    }

    protected getTotalElevation():number {
        try {
            const route = this.current.route
            if (!route || !this.activity)
                return 0;

            const isLoop = checkIsLoop(route)
            const totalRouteDistance = this.current?.endPos ?? route.distance ?? route.points?.at(-1)?.routeDistance
            let totalElevation = route.points?.at(-1)?.elevationGain??0
            if (this.current?.endPos!==undefined && route.points) {
                const endPosPoint = route.points.find( p=> p.routeDistance>=this.current.endPos)
                if (endPosPoint) {
                    totalElevation = endPosPoint.elevationGain
                }
                    
            }

            const gainAtStart = getElevationGainAt(route,this.activity.startPos??0)
            if (isLoop) {
                const currentLap = Math.floor((this.current.routeDistance??0)/totalRouteDistance)
                return totalElevation-gainAtStart+currentLap*totalElevation
            }
            else {
                return totalElevation-gainAtStart
            }
        }
        catch(err) {
            this.logError(err,'getTotalElevation')
            return 0
        }
    }


    protected update() {


        try {
            const prev = Math.floor(this.activity.time)
            this.updateActivityState()
            const time = Math.floor(this.activity.time)


    
    
            if (time!==prev && this.state==='active') {
                const distance = this.current.routeDistance-(this.prevEmit?.routeDistance??0)
                
                const data = {
                    time: this.activity.time,
                    speed: this.current.deviceData.speed,
                    routeDistance: this.current.routeDistance,
                    distance
                }


                const logRecord = this.createLogRecord()
    
    
                if (logRecord){
                    this.activity.logs.push(logRecord)
                    this.statsCalculator.add(logRecord)
                }
                
                
                this.activity.distance  = this.current.routeDistance-this.activity.startPos
                this.activity.totalElevation =  this.current.elevationGain

                if (this.isLoop()) {
                    this.current.lap = Math.floor( this.current.routeDistance/this.current.route.distance)+1
                }

                let list
                
                if (this.current.showPrev) {
                    list = this.getPrevRideStats(logRecord)
                    this.emit('prevRides',list)
                }

                this.emit('data', data,list)
                this.prevEmit = data;
                
                this.logActivityUpdateMessage()
                this.updateRepo().catch( err=>{ this.logError(err,'update') })

            }
    
        }
        catch(err) {
            this.logError(err,'update')
        }
    }

    protected isLoop () {
        return this.current.route?.description?.isLoop
    }
    protected createFreeRide(settings:FreeRideStartSettings) {

        const path = settings.option?.path??[]
        const points = path.map((p,cnt)=>({...p,elevation:0,cnt,slope:0,routeDistance:undefined}))
        const id = 'Free-Ride'
        const title='Free-Ride'
        const details:RouteApiDetail = {
            id,
            title,
            points
        }

        const info:RouteInfo = {id ,title,hasGpx:true}
        
        const route = new Route( info)
        addDetails(route,details)
        validateRoute(route)


        return route
    }

    protected getMode( routeType:ActivityRouteType) {

        if (routeType==='None')
            return 'workout'

        if (routeType==='Video')
            return 'video'
        if (routeType==='GPX')
            return 'follow route'
        return 'free ride'
    }

    protected updateActivityTime() {
        if (!this.activity)
            return;

        this.activity.timeTotal = (this.now() - this.tsStart)/1000;
        this.activity.time = this.activity.timeTotal - (this.activity.timePause ?? 0);
    }


    getRideProps() {
        const {startPos,realityFactor,routeType} = this.activity
        const title = this.current.route?.getLocalizedTitle('en')


        let rideProps;
        if (routeType==='Free-Ride') {
            const {lat,lng} = this.current.position??{}
            rideProps = {route:'Free Ride', lat, lng }
        }
        else if (routeType==='None') { 
            rideProps = {route:'None'}
        }

        else {
            const start = Number((startPos || 0) / 1000).toFixed(3);
            rideProps = {route:title, start, realityFactor:`${(realityFactor || 0)}%` }
        }        
        return rideProps
    }

    

    protected logActivityUpdateMessage() {
        if (this.state!=='active')
            return;
        

        const {routeType,id} = this.activity
        const rideProps = this.getRideProps()
        const { distance, time, timePause, totalElevation: elevationGain } = this.activity

        const rideStats = { distance, duration:time, timePause, elevationGain, maxUsers:1 };

        this.logEvent({ message: 'activity update', 
            activityId: id, 
            mode: this.getMode(routeType), 
            ...rideProps, 
            bike: this.getBike(),
            interface: this.getBikeInterface(),
            rideStats, activityState: this.state, data:this.current.deviceData });
        

    }

    getBikeInterface() {        
        const devices = this.getDeviceConfiguration()
        const adapter = devices.getSelected(IncyclistCapability.Control) ?? devices.getSelected(IncyclistCapability.Power) ?? devices.getSelected(IncyclistCapability.Speed) 
        return getLegacyInterface(adapter)                
    }

    getBike() {        
        const devices = this.getDeviceConfiguration()
        const adapter = devices.getSelected(IncyclistCapability.Control) ?? devices.getSelected(IncyclistCapability.Power) ?? devices.getSelected(IncyclistCapability.Speed) 
        return adapter?.getUniqueName()
    }


    protected startWorker():void {
        if (!this.updateInterval)  { 
            this.update()
            this.updateInterval = setInterval( ()=>{ this.update()}, 500)
        }
    }

    protected stopWorker() {
        if (this.updateInterval) {
            clearInterval(this.updateInterval);
            this.updateInterval = undefined;
        }
    }

    protected createObserver() {
        return new Observer()            
    }


    // accessors to other services
    // functions are created to simplify mocking of these (singleton) services
    
    // istanbul ignore next
    protected getUserSettings() {
        return useUserSettings()
    }

    // istanbul ignore next
    protected getRouteList() {
        return useRouteList()
    }
    // istanbul ignore next
    protected getDeviceRide() {
        return useDeviceRide()
    }
    // istanbul ignore next
    protected getDeviceConfiguration() {
        return useDeviceConfiguration()
    }

    protected getActivityUploadFactory() {
        return new ActivityUploadFactory()
    }

    protected getActivityConverterfactory() {
        return new ActivityConverterFactory()        
    }

    protected getFileSystemBinding() {
        return getBindings().fs        
    }

    @Injectable
    protected getBindings() {
        return getBindings()
    }

    protected getUnitConversionShortcuts () {
        const c = this.getUnitConverter()
        const C = c.convert.bind(c)
        const U = c.getUnit.bind(c)
        return [C,U]
    }

    @Injectable
    protected getUnitConverter() {
        return useUnitConverter()
    }




}

export const useActivityRide = ()=> new ActivityRideService()


