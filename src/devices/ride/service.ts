import { sleep } from "../../utils/sleep";
import { useDeviceAccess } from "../access/service";
import {AdapterInfo,  ExtendedIncyclistCapability,  IncyclistDeviceSettings, useDeviceConfiguration} from "../configuration";
import { AdapterRideInfo, AdapterStateInfo, DeviceRetryOptions, DeviceSnapshot, LegacyRoute, PreparedRoute, RideServiceCheckFilter, RideServiceDeviceProperties, RetryResult } from "./types";
import clone from "../../utils/clone";
import { useUserSettings } from "../../settings";
import { getLegacyInterface } from "../../utils/logging";
import { AdapterFactory, CyclingMode, DeviceData, DeviceProperties, DeviceSettings, ICyclingMode, IncyclistCapability, IncyclistDeviceAdapter, IncyclistInterface, InterfaceFactory, ITrainer, ModeReplacedInfo, SerialIncyclistDevice, Sport, UpdateRequest } from "incyclist-devices";
import { Singleton } from "../../base/types";
import { Injectable } from "../../base/decorators/Injection";
import { TimeAwareService } from "../../clock";
import { Route } from "../../routes/base/model/route";
import { useGoogleMaps } from "../../apps";
import { RouteApiDetail } from "../../routes/base/api/types";
import { DaumEppProgramEntry, RoutePoint } from "../../routes/base/types";
import { getPairingStartTimeout, DEVICE_RETRY_STOP_TIMEOUT_MS, TRAINER_RESET_TIMEOUT_MS } from "./timeouts";


const NO_DATA_THRESHOLD = 10000
const UNHEALTHY_THRESHOLD = 60000
const RESTART_TIMEOUT = 45000
const RESTART_RETRY_DELAY = 60000

// The background discovery of the interfaces is of no use while a ride is running: devices are connected
// already and a reconnect re-uses their announcement. It only adds load (on mobile the Wifi interface keeps
// several mDNS browsers and the multicast lock open, which costs CPU and battery) and, on some stacks, can
// stall the connections of the devices in use. Interfaces without such a discovery are not listed.
//  - ble:  the peripheral scan (including the GATT probes of the desktop's WebBLE binding)
//  - wifi: the mDNS browsers of the Direct Connect interface
const RIDE_SCAN_PAUSE_REASON = 'ride'
const RIDE_SCAN_PAUSE_INTERFACES = ['ble','wifi']

type DuplicateInfo = {
    udid: string;
    info: AdapterRideInfo;
};


/**
 * Provides method to consume a devcie
 *  - start/stop/pause/resume a ride
 *  - check availability of a device
 *  - process bike updates
 *  - send bike updates
 * @noInheritDoc
 * 
 */
@Singleton
export class DeviceRideService  extends TimeAwareService{

    protected initizialized: boolean
    protected adapters:AdapterRideInfo[]
    protected rideAdapters: AdapterRideInfo[]
    protected healthChecks = new Set<AdapterRideInfo>()
    protected startPromises: Promise<boolean>[]
    // per device: token of the latest start attempt. Events of an attempt that was superseded are dropped
    protected startAttempts = new Map<string,number>()
    // devices (by udid) with a start attempt that has not settled yet
    protected inFlightStarts = new Set<string>()
    // per-device retries that are still running
    protected retryPromises = new Map<string,Promise<RetryResult>>()
    protected retryCounts = new Map<string,number>()
    // capabilities each device (by udid) was last successfully started for
    protected startedCapabilities = new Map<string,ExtendedIncyclistCapability[]>()
    protected data:DeviceData  ={}
    protected simulatorEnforced:boolean
    protected promiseSendUpdate: Promise<UpdateRequest|void>[]
    // a pause() that is still waiting for the trainer to confirm the reset to a flat road
    protected pendingPause?: Promise<void>
    protected originalMode: CyclingMode
    protected deviceDataHandler = this.onData.bind(this)
    protected deviceKeyHandler = this.onKeyPressed.bind(this)
    // 'mode-replaced' listeners, one per subscribed adapter (the event payload does not identify the device)
    protected modeReplacedHandlers = new WeakMap<IncyclistDeviceAdapter,(info:ModeReplacedInfo)=>void>()
    protected lazyInitDone: boolean
    protected lastDataInfo: Record<string,number> = {}
    protected scanPausedForRide = false
    protected reconnectBusy: boolean
    protected prevUpdate: UpdateRequest
    protected logPaused: boolean = false

    constructor() {
        super('DeviceRide')
        this.initizialized = false;
        this.simulatorEnforced = false
        this.lazyInitDone = false
        this.debug = false;   
    }

    protected waitForInit():Promise<void> {
        return new Promise(done => {
            const config = this.getDeviceConfiguration()
            if (config.isInitialized())
                return done();
            config.once('initialized' ,done)
            config.init().catch( err=>{ this.logError(err,'waitForInit') })
        })
    }

    async lazyInit() {
        if (this.lazyInitDone)
            return;

        if (!this.initizialized) {
            await this.waitForInit()
        }
        const config = this.getDeviceConfiguration()
        this.adapters = this.getConfiguredAdapters()
        const handleModeChange = this.onCyclingModeChanged.bind(this)
        const handleDeviceDeleted = this.onDeviceDeleted.bind(this)

        config.on('mode-changed',handleModeChange)
        config.on('device-deleted',handleDeviceDeleted)    
        this.lazyInitDone = true
    }



    getAdapterStateInfo(adapterInfo:AdapterRideInfo):AdapterStateInfo {

        const {udid,adapter,capabilities,isControl} = adapterInfo

        const name = adapter.getUniqueName()
        const isStarted = adapter.isStarted()

        return {udid, name,isControl,capabilities,isStarted}

    }

    getData() {
        return this.data
    }

    pauseLogging() {
        this.logPaused = true
        const interfaces = this.getEnabledInterfaces()
        interfaces.forEach( i => i.pauseLogging())

        this.getAllAdapters()
            .map(ai=>ai.adapter)
            .filter(a=>a!==undefined)
            .forEach( a=> a.pauseLogging())
            
    }

    resumeLogging() {
        this.logPaused = false
        const interfaces = this.getEnabledInterfaces()
        interfaces.forEach( i => i.resumeLogging())

        this.getAllAdapters()
            .map(ai=>ai.adapter)
            .filter(a=>a!==undefined)
            .forEach( a=> a.resumeLogging())

    }

    protected getEnabledInterfaces(): Array<IncyclistInterface> {
        const config = this.getDeviceConfiguration()
        const access = this.getDeviceAccess()

        const names = config.getEnabledInterfaces()??[]
        return names.map ( i=> access.getInterface(i)).filter( n=>n!==undefined)
    }

    protected getRideAdapters():AdapterRideInfo[] {
        if (this.rideAdapters?.length)
            return this.rideAdapters

        try {
            
            this.rideAdapters = this.adapters = this.getConfiguredAdapters(true)
            const configuredControlDevice  =this.getControlAdapter(true)

            let controlDevice
            if (this.simulatorEnforced) {
                controlDevice = this.getControlAdapter()
                this.addSimulatorAdapter(controlDevice, this.rideAdapters)

                // remove originally configured control adapter
                if (configuredControlDevice) { 
                    this.rideAdapters = this.rideAdapters.filter( ai => ai.udid!==configuredControlDevice.udid)
                }
            }
            else {
                controlDevice = configuredControlDevice                
            }

            if (controlDevice) {
                this.rideAdapters.forEach( ai => {
                    ai.isControl = (ai.udid===controlDevice.udid)
                })
            }
            
            if (this.simulatorEnforced) {
                this.setRequestedCapabilties(this.rideAdapters)
            }

            if (this.rideAdapters.length===0) {
                const devices = this.getDeviceConfiguration()
                const adapter = devices.getSelected(IncyclistCapability.Control) ?? devices.getSelected(IncyclistCapability.Power) ?? devices.getSelected(IncyclistCapability.Speed) 
                if (adapter) {
                    const adapters = this.getConfiguredAdapters(true)??[]
                    this.logEvent({ message:'error', 
                                    error:'incorrect device configuration', 
                                    adapters:adapters.map( ai=> `${ai.udid}, ${ai.isControl ? '(C)' :''}`).join('|'),
                                    configuredControlDevice:configuredControlDevice?.udid,
                                    controlDevice:controlDevice?.udid,
                                    simulatorEnforced: this.simulatorEnforced
                                 })

                }
                
            }

            return this.rideAdapters

        }
        catch(err) {
            this.logError(err,'getRideAdapters')
            return this.rideAdapters??[]
        }

    
    }
    protected getAllAdapters():AdapterRideInfo[] {
            const config = this.getDeviceConfiguration()
            const adapters = config.getAllAdapters()?.map( ai=> ({...ai, isStarted:false}))
            if (this.simulatorEnforced && !adapters.some( a=>a.adapter.getName()==='Simulator' )) {
                const adapter = AdapterFactory.create({interface:'simulator', name:'Simulator'});
                adapters.push({adapter,udid:'Simulator:'+Date.now(), capabilities:adapter.getCapabilities(),isStarted:false})
            }
            return adapters
    } 
    protected getConfiguredAdapters(onlySelected=true):AdapterRideInfo[] {
        const config = this.getDeviceConfiguration()
        const adapters = config.getAdapters(onlySelected)?.map( ai=> ({...ai, isStarted:false}))

        return [...adapters]
} 


    prepareEppRoute(props:RideServiceDeviceProperties): PreparedRoute {

        const { route, startPos, realityFactor,rideMode} = props;
        if ( !route)
            return

        const {routeData, title,isLap} = this.getRouteInfo(route)

        this.logEvent( { message:'prepareRoute', route: title , start: startPos, reality: realityFactor})
        
        // As every EPP sent to a device  needs to have a unique programId, we need to increment and use while creating the EPP Data
        const eppPreferences = this.incrementEppProgramId();         


        if ( routeData.epp) {   // route already has EPP data
            return this.parseEppData(routeData, startPos, isLap,  eppPreferences, rideMode, realityFactor);           
        }
        else {     // route does not have EPP data ( e.g. GPX track or Incyclist XML)
            return this.createEppDataFromPoints(routeData, startPos, isLap,  eppPreferences, rideMode, realityFactor);
        }

    }


    protected getRouteInfo(route:Route|LegacyRoute) {
        const isLegacy = () => {
            const r = route as LegacyRoute
            return r.get && r.getTitle && r.isLap
        }

        const routeData = isLegacy() ? (route as LegacyRoute).get() : (route as Route).details
        if (!routeData) {
            return null;
        }
        const title = isLegacy() ? (route as LegacyRoute).getTitle() : (route as Route).description.title
        const isLap = (isLegacy() ? (route as LegacyRoute).isLap() : (route as Route).description.isLoop)??false

        return {routeData, title, isLap}
    }

    protected incrementEppProgramId() {
        const userSettings = this.getUserSettings();
        const eppPreferences = clone(userSettings.get('eppPreferences', {}));
        if (!eppPreferences.programId)
            eppPreferences.programId = 1;
        else {
            eppPreferences.programId++;
            if (eppPreferences.programId > 32767)
                eppPreferences.programId = 1;
        }
        userSettings.update({ eppPreferences }).catch( err=>{ this.logError(err,'incrementEppProgramId') });
        return eppPreferences;
    }


    protected parseEppData(routeData: RouteApiDetail, startPos: number, isLap: boolean,  eppPreferences: any, rideMode: string, realityFactor: number) {
        const eppData = routeData.epp;
        let points:DaumEppProgramEntry[] = eppData.programData;
        const offset = startPos ?? 0;

        if ( offset !== 0) {
            points = this.updateEppFromStartPoint(points, startPos, offset, isLap, routeData);
        }

        const pStart = points[0];
        const elevationStart = pStart.elevation;
        const totalDistance = isLap ? routeData.distance : Math.ceil(routeData.distance - offset);

        const res = {
            name: eppData.name,
            description: eppData.description,
            programId: eppPreferences.programId,
            type: rideMode ?? 'free ride',
            totalDistance,
            lapMode: isLap,
            minElevation: eppData.minElevation,
            maxElevation: eppData.maxElevation,
            sampleRate: eppData.sampleRate,
            points: points.map(p => {
                const adjustedElevation = realityFactor === undefined ? p.elevation : elevationStart + (p.elevation - elevationStart) * realityFactor / 100;
                return {
                    elevation: adjustedElevation, //Math.round(adjustedElevation*10)/10,
                    distance: p.distance,
                };
            })
        };
        return res;
    }

    protected updateEppFromStartPoint(originalPoints: DaumEppProgramEntry[], startPos: number, offset: number, isLap: boolean, routeData: RouteApiDetail) : DaumEppProgramEntry[]{
        let points = originalPoints
        let idxBefore = 0;
        let idxAfter = points.length - 1;
        let done = false;
        for (let i = 0; i < points.length && !done; i++) {
            const p = points[i];
            if (p.distance <= startPos) idxBefore = i;
            if (p.distance >= startPos) {
                idxAfter = i;
                done = true;
            }
        }

        if (idxAfter > idxBefore) {
            const originalPoints = points;
            const distance = startPos - originalPoints[idxBefore].distance;
            const distanceGain = originalPoints[idxAfter].distance - originalPoints[idxBefore].distance;
            const elevationGain = originalPoints[idxAfter].elevation - originalPoints[idxBefore].elevation;

            // overwrite points array
            points = [];
            points.push({ distance: offset, elevation: originalPoints[idxBefore].elevation + elevationGain * distance / distanceGain });
            points = points.concat(originalPoints.slice(idxAfter));

            if (isLap) {
                points = points.concat(originalPoints.slice(1, idxBefore + 1).map(p => { p.distance += routeData.distance; return p; }));
                points.push({ distance: routeData.distance + offset, elevation: originalPoints[idxBefore].elevation + elevationGain * distance / distanceGain });
            }

        }
        else {
            const originalPoints = points;
            points = originalPoints.slice(idxAfter);
            if (isLap) {
                points = points.concat(originalPoints.slice(1, idxBefore + 1).map(p => { p.distance += routeData.distance; return p; }));
            }
        }
        return points;
    }



    protected createEppDataFromPoints(routeData: RouteApiDetail, startPos: number, isLap: boolean,  eppPreferences: any, rideMode: string, realityFactor: number) {

        const sampleRate = 10; 
        const { points, totalDistance } = this.updatePointsFromStartPos(routeData,startPos, isLap );

        
        const eppRoute:PreparedRoute = {
            name: routeData.title,
            description: '',
            programId: eppPreferences.programId,
            type:  rideMode || 'free ride',
            totalDistance,
            lapMode: isLap,
            minElevation: 0,
            maxElevation: Math.ceil( Math.max ( ...points.map(p => p.elevation)) /1000) *1000,
            sampleRate,
            points: []
        }


        this.addEppPoints(routeData,points, eppRoute, startPos, realityFactor);

        return eppRoute
    }

    protected  addEppPoints(routeData: RouteApiDetail,points: RoutePoint[],eppRoute: PreparedRoute,startPos: number, realityFactor: number) {

        const {sampleRate,lapMode} = eppRoute
        const offset = startPos ?? 0;

        const totalDistance = lapMode ? routeData.distance + offset : routeData.distance

        let d = offset;
        let i = 0;
        let pStart = points[0];

        const elevationStart = pStart.elevation ? Math.round(pStart.elevation * 10) / 10 : 0;

        const addPoint = (distanceValue, elevationValue, inc = true) => {
            const distance = Math.round(distanceValue);
            let elevation = elevationValue >= 0 ? Math.round(elevationValue * 10) / 10 : 0;
            if (realityFactor !== undefined) {
                elevation = elevationStart + (elevation - elevationStart) * realityFactor / 100;
            }
            eppRoute.points.push({
                elevation,
                distance
            });
            if (inc) d += sampleRate;
        };

        const createPoint = (p: RoutePoint, start:RoutePoint) => {

            let e,dT

            do {

                const d1 = start.routeDistance;
                const d2 = p.routeDistance;
                const e1 = start.elevation;
                const e2 = p.elevation;
                dT = d + sampleRate;
                e = e1 + (e2 - e1) * (dT - d1) / (d2 - d1);
                addPoint(dT - offset, e);
            }
            while (p.routeDistance > d + sampleRate);

            // did we reach the end of the route?
            if (p.routeDistance >= totalDistance || i === points.length - 1) {
                addPoint(p.routeDistance - offset, p.elevation);

            }
            else {
                pStart = {...p};
                pStart.elevation = e ?? pStart.elevation
                pStart.routeDistance = dT  ?? pStart.routeDistance
            }
        }

        while (d <= routeData.distance + offset && i < points.length) {
            const p = points[i];

            if (i === 0) {
                addPoint(0, p.elevation, false);
                i++;
            }
            else if (p.routeDistance < d + sampleRate) {
                pStart = p;
                i++;
            }
            else if (p.routeDistance === d + sampleRate) {
                addPoint(p.routeDistance - offset, p.elevation);
                i++;

            }
            else if (p.routeDistance > d + sampleRate) {
                createPoint(p,pStart);
                i++;
            }
            else {
                i++;
            }

        }

    }

    protected updatePointsFromStartPos(routeData: RouteApiDetail,startPos: number, isLap: boolean) {

        let points = routeData.points ?? routeData['decoded'];
        let totalDistance = Math.ceil(routeData.distance);
        const offset = startPos??0

        if ( offset===0 )
            return {points,totalDistance}

        let idxBefore = 0;
        let idxAfter = points.length - 1;
        let done = false;
        for (let i = 0; i < points.length && !done; i++) {
            const p = points[i];
            if (p.routeDistance <= startPos) idxBefore = i;
            if (p.routeDistance >= startPos) {
                idxAfter = i;
                done = true;
            }
        }

        if (idxAfter > idxBefore) {
            const originalPoints = points;
            const distance = startPos - originalPoints[idxBefore].routeDistance;
            const distanceGain = originalPoints[idxAfter].routeDistance - originalPoints[idxBefore].routeDistance;
            const elevationGain = originalPoints[idxAfter].elevation - originalPoints[idxBefore].elevation;

            // overwrite points array
            points = [];
            points.push({ routeDistance: startPos, elevation: originalPoints[idxBefore].elevation + elevationGain * distance / distanceGain });
            points = points.concat(originalPoints.slice(idxAfter));
            if (isLap) {
                points = points.concat(originalPoints.slice(1, idxBefore + 1).map(p => { p.routeDistance += routeData.distance; return p; }));
                points.push({ routeDistance: routeData.distance, elevation: originalPoints[idxBefore].elevation + elevationGain * distance / distanceGain });
            }


        }
        else {
            const originalPoints = points;
            points = originalPoints.slice(idxAfter);
            if (isLap) {
                points = originalPoints.slice(1, idxBefore + 1).map(p => { p.routeDistance += routeData.distance; return p; });
            }

        }

        totalDistance = isLap ? routeData.distance : Math.ceil(routeData.distance - offset);
        return { points, totalDistance };
    }


    async waitForPreviousStartToFinish():Promise<boolean> {        
        const TIMEOUT = 3000;

        if (!this.startPromises)
            return true;

        const prevStartState = await Promise.race( [ 
            sleep(TIMEOUT).then(()=>'timeout'), 
            Promise.allSettled(this.startPromises)] ).then( ()=>'finished')
        
        return (prevStartState==='finished')
    }

    /**
     * Performs a check if a given device or a group of devices can be started
     * The check can be filltered by various criteria: interface(s), capability, udid
     * If multiple filter criteria are specified, the will be combined with an AND operation
     * 
     * @param filter allows to filter the devices that should be started
     * @returns void
     */

    async startCheck(filter: RideServiceCheckFilter):Promise<void> {
        await this.lazyInit();
        const adapters = this.getAdapters(filter)

        const goodToGo = await this.waitForPreviousStartToFinish()
        if (!goodToGo) 
            return;

        this.emit('check-request', adapters?.map( this.getAdapterStateInfo ))
        await this.startAdapters(adapters,'check')
    }

    /**
     * Filters the list of adapters based on various criteria: interface(s), capability, udid
     * If multiple filter criteria are specified, the will be combined with an AND operation
     * 
     * @param filter allows to filter the devices that should be started
     * @returns void
     */
    getAdapters(filter:RideServiceCheckFilter):AdapterRideInfo[] {

        const {udid,interface: ifName, interfaces} = filter      

        const onlySelected = !udid 
        let adapters:AdapterRideInfo[] = onlySelected ? this.getRideAdapters() :this.getAllAdapters() 
        

        const getIf = (adapter) => {
            const i = adapter?.getSettings()?.interface   
            if (!i)
                return
            if ( typeof(i)==='string')
                return i
            return i.getName()
        }

        if (udid) {
            adapters = adapters?.filter( ai => ai.udid===udid)    
        }
        if (ifName) {
            adapters = adapters?.filter( ai => getIf(ai.adapter)===ifName)    
        }
        if (interfaces) {            
            adapters = adapters?.filter( ai => interfaces.includes( getIf(ai.adapter)))    
        }

        return adapters||[]
    }

    setSerialPortInUse(adapter:IncyclistDeviceAdapter) {
        if (adapter.getInterface()==='serial' || adapter.getInterface()==='tcpip') {
            const device = adapter as SerialIncyclistDevice<DeviceProperties>
            const serial = device.getSerialInterface()
            serial.setInUse( device.getPort())
        }

    }

    /**
     * 
     * ANT+ seems to cause problems if the same deviceID is used as sensor for multiple capabilties. 
     * This will cause that multiple channels will be opened with the same DEviceID, causing CHANNEL_COLLISION events 
     * 
     * Thus, we need to check if mutliple sensors are used with the same device ID and if so, only start the "most powerful"
     * 
     * @param adapters 
     * 
     * @returns An array, where every record contains the udid of the "most powerful" adapter and the AdapterInfo of the duplicates
     */

    protected checkAntSameDeviceID(adapters:AdapterRideInfo[]):Array<DuplicateInfo> {

        try {

            const antDevices = adapters.map((ai,idx)=>({...ai,idx}))                      // keep index in adapter list for reference
                                        .filter(ai=>ai.adapter.getInterface()==='ant')     // we are only looking for ant adapters
                                        .map(ai=>({idx:ai.idx, deviceID:ai.adapter.getID(), capabilities:ai.capabilities,udid:ai.udid}))

            const antDeviceIds = antDevices.map(di=>di.deviceID)        
            const duplicateIds = antDeviceIds.filter((item, index) => antDeviceIds.indexOf(item) !== index)

            const score = (capabilities) => {
                let value = 0;
                if (capabilities.includes(IncyclistCapability.Control)) value += 100;
                if (capabilities.includes(IncyclistCapability.Power)) value += 50;
                value += capabilities.length
                return value;
            }

            const duplicateDevices = antDevices.filter( di=> duplicateIds.includes(di.deviceID) ).sort( (a,b) => score(b.capabilities)-score(a.capabilities) )
                

            const leading = duplicateDevices[0]

            const duplicateAdapters = []
            duplicateDevices.forEach( (di,i) => {
                if (i==0)
                    return
                
                duplicateAdapters.push( {udid:leading.udid, info:adapters[di.idx]})
                //adapters[di.idx] = null
                
            })
            return duplicateAdapters
        }
        catch {
            return []
        }

    }


    protected setRequestedCapabilties(selectedAdapters: AdapterInfo[]) {
        try {
            const selected = this.getDeviceConfiguration().getSelectedDevices()
            if (!selected) 
                return;

            selectedAdapters.forEach ( ai => {  
                ai.capabilities = ai.capabilities.filter ( c => {
                    return selected.some( conf => conf.capability===c && conf.selected===ai.udid)                   
                })
            })
        }
        catch (err) {
            this.logError(err, 'setRequestedCapabilities');
        }
    }


   
    async startAdapters( adapters:AdapterRideInfo[], startType: 'start' | 'check' | 'pair',props?:RideServiceDeviceProperties ):Promise<boolean> {
    
        
        const duplicates = this.checkAntSameDeviceID(adapters)

        const startPromises = adapters?.map( async ai=>
            this.startSingleAdapter(ai,duplicates,props,startType)
        )
        this.startPromises = startPromises

        if (!startPromises?.length)
            return true;

        try {
            if (startType==='pair') {
                this.registerOnDataHandler( adapters)
            }

            const status = await Promise.all(startPromises)
            const allOK = !status.includes(false)
            this.emit(`${startType}-result`, allOK)

            if (allOK && (startType==='start' )) {
                this.registerOnDataHandler( adapters)
                this.pauseScanForRide(adapters.length)
            }

            return allOK;
        }
        finally {
            // also on a rejected start, so no stale start is left for the next one to wait for.
            // A start that was dropped and settles late must not clear the start that followed it.
            if (this.startPromises===startPromises)
                this.startPromises = null;
        }

    }

    protected async startSingleAdapter(ai: AdapterRideInfo,duplicates:Array<DuplicateInfo>,props,startType: 'start' | 'check' | 'pair' ) {
        if (duplicates.some(dai=>dai.info.udid===ai.udid))
            return;

        const startProps = clone(props??{})
        const { forceErgMode, startPos, realityFactor, rideMode, route} = props??{};

        ai.isHealthy = undefined
        this.clearLastDataTS(ai)


        this.initCyclingMode(ai, forceErgMode);

        if (startType==='check' || startType==='pair') {
            this.initForPairing(startProps, ai);
        }

        if (startType==='start') {            
            this.initForStart(ai, startProps, route, startPos, realityFactor, rideMode);
        }

        this.resumeLoggingForStart(ai)

        const sType = (ai.isControl ) ? 'bike' : 'sensor'

         
        const logProps = {} as any
        logProps[sType] = ai.adapter.getUniqueName()
        logProps.cability = ai.adapter.getCapabilities().join('/')
        logProps.interface = getLegacyInterface(ai.adapter) 
        if (sType==='bike'){
            const bike = ai.adapter
            logProps.cyclingMode = bike.getCyclingMode()?.getName()
            logProps.bikeType = bike.getCyclingMode()?.getSetting('bikeType') 
        }
        startProps.capabilities = ai.capabilities

        // reset start state
        ai.isStarted = false

        this.logEvent( {message:`${startType} ${sType} request`,...logProps})
        this.subscribeModeReplaced(ai.adapter)

        // only the latest attempt to start a device is allowed to report its outcome
        const attempt = startType==='start' ? this.beginStartAttempt(ai.udid) : undefined
        if (attempt!==undefined)
            this.inFlightStarts.add(ai.udid)
        const isSuperseded = () => attempt!==undefined && this.startAttempts.get(ai.udid)!==attempt
        const settle = () => {
            if (attempt!==undefined && !isSuperseded())
                this.inFlightStarts.delete(ai.udid)
        }

        return ai.adapter.start(startProps)
            .then( async (success)=>{
                settle()
                if (isSuperseded()) {
                    this.logEvent({message:`${startType} ${sType} result dropped`, ...logProps, reason:'superseded by a newer attempt'})
                    return success
                }

                if (success) {
                    await this.handleStartSuccess(startType, ai, duplicates, sType, logProps);
                    return true
                }
                
                await this.handleStartFailure(startType, ai, duplicates, sType, logProps);
                return false
            })
            .catch(async err=>{                    
                settle()
                if (isSuperseded()) {
                    this.logEvent({message:`${startType} ${sType} result dropped`, ...logProps, reason:'superseded by a newer attempt'})
                    return false
                }

                await this.handleStartRejection(startType, sType, logProps, err, ai, duplicates);
                return false
            })

    }

    protected beginStartAttempt(udid:string):number {
        const attempt = (this.startAttempts.get(udid) ?? 0) + 1
        this.startAttempts.set(udid, attempt)
        return attempt
    }

    // logging must never prevent a device from being started
    private resumeLoggingForStart(ai: AdapterRideInfo) {
        try {
            ai.adapter.resumeLogging()
            this.resumeLogging()
        }
        catch(err) {
            this.logError(err,'startSingleAdapter->resumeLogging')
        }
    }

    private initForStart(ai: AdapterRideInfo, startProps: any, route: any, startPos: any, realityFactor: any, rideMode: any) {
        if (ai.adapter?.isControllable()) {
            const bike = ai.adapter;

            // Special Case Daum8i "Daum Classic" mode:
            // we need to upload the route data (in Epp format) as part of the start commands
            if (bike.getCyclingMode()?.getModeProperty('eppSupport')) {
                startProps.route = this.prepareEppRoute({ route, startPos, realityFactor, rideMode });
                startProps.onStatusUpdate = (completed: number, total: number) => {
                    this.emit('start-update', this.getAdapterStateInfo(ai), completed, total);
                };

            }


        }
    }

    private initForPairing(startProps: any, ai: AdapterRideInfo) {
        startProps.timeout = getPairingStartTimeout(ai.adapter)
    }

    private initCyclingMode(ai: AdapterRideInfo, forceErgMode: any) {
        let bike,mode,settings;

        const isControlDisabled = !ai.capabilities?.includes(IncyclistCapability.Control);

        if (ai.adapter?.isControllable() ) {


            bike = ai.adapter;
            const config = this.getDeviceConfiguration()

            const modeInfo = config.getModeSettings(ai.udid);
            mode = modeInfo?.mode;
            settings = modeInfo?.settings ?? {};


            if (!this.simulatorEnforced && forceErgMode) {
                const modes = bike.getSupportedCyclingModes().filter(C => C.supportsERGMode());
                if (modes.length > 0) {
                    mode = new modes[0](bike);
                    const modeInfo = config.getModeSettings(ai.udid, mode);
                    settings = modeInfo?.settings;
                }
            }

            if (!isControlDisabled) {
                mode = mode??bike.getDefaultCyclingMode();
            }
            else {
                mode = bike.getDefaultCyclingMode();
            }

            bike.setCyclingMode(mode, settings);
        }
    }

    private async handleStartRejection(startType: string, sType: string, logProps: any, err: any, ai: AdapterRideInfo, duplicates: DuplicateInfo[]) {
        this.logEvent({ message: `${startType} ${sType} request failed`, ...logProps, reason: err.message });

        this.emit(`${startType}-error`, this.getAdapterStateInfo(ai), err);
        if (duplicates.some(dai => dai.udid === ai.udid)) {
            duplicates.forEach(dai => { this.emit(`${startType}-error`, this.getAdapterStateInfo(dai.info)); });
        }
        if (startType === 'check' || startType === 'pair') {
            await ai.adapter.stop().catch(console.log);
        }

        ai.isStarted = false;
        this.startedCapabilities.delete(ai.udid)
    }

    private async handleStartFailure(startType: string, ai: AdapterRideInfo, duplicates: DuplicateInfo[], sType: string, logProps: any) {
        this.emit(`${startType}-error`, this.getAdapterStateInfo(ai));
        if (duplicates.some(dai => dai.udid === ai.udid)) {
            duplicates.forEach(dai => { this.emit(`${startType}-error`, this.getAdapterStateInfo(dai.info)); });
        }

        this.logEvent({ message: `${startType} ${sType} request failed`, ...logProps });
        if (startType === 'check' || startType === 'pair')
            await ai.adapter.stop().catch(console.log);

        ai.isStarted = false;
        this.startedCapabilities.delete(ai.udid)
    }

    private async handleStartSuccess(startType: string, ai: AdapterRideInfo, duplicates: DuplicateInfo[], sType: string, logProps: any) {
        this.emit(`${startType}-success`, this.getAdapterStateInfo(ai));
        if (duplicates.some(dai => dai.udid === ai.udid)) {
            duplicates.forEach(dai => { this.emit(`${startType}-success`, this.getAdapterStateInfo(dai.info)); });
        }
        this.logEvent({ message: `${startType} ${sType} request finished`, ...logProps });
        if (startType === 'check')
            await ai.adapter.pause().catch(console.log);
        if (ai.adapter.isControllable()) {
            this.setSerialPortInUse(ai.adapter);
            ai.adapter.sendInitCommands()
        }

        if (startType === 'start') {
            this.startHealthCheck(ai);

        }

        ai.isStarted = true
        this.startedCapabilities.set(ai.udid, [...(ai.capabilities ?? [])])
    }

    /**
     * Provides the capabilities a device was last successfully started for
     *
     * @param udid the unique device id of the device
     * @returns the capabilities, or `undefined` if the device's last start did not succeed (or it was never started)
     */
    getStartedCapabilities(udid:string):ExtendedIncyclistCapability[]|undefined {
        return this.startedCapabilities.get(udid)
    }

    startHealthCheck(ai: AdapterRideInfo) {

        this.updateOnDatahandler(ai);
        this.setLastDataTS(ai,this.now())

        const check = ()=> {
            if (!ai.ivToCheck) // I have no clue why this is needed, but removing it would cause the check() function to be executed after the interval has been cleared
                return;
            
            const tsNow = this.now()
            const tsLastData =this.getLastDataTS(ai)

            const isPaused = ai.adapter.isPaused()
            const prevStatus = ai.dataStatus


            // paused or no data received yet
            if (isPaused || !tsLastData ) {
                this.setLastDataTS(ai, tsNow)                
                ai.dataStatus = 'green'
                return;
            }


            const isAmber = (tsNow-tsLastData)>NO_DATA_THRESHOLD
            const isRed = (tsNow-tsLastData)>UNHEALTHY_THRESHOLD


            ai.dataStatus = 'green'
            if (isAmber)
                ai.dataStatus = 'amber'
            if (isRed)
                ai.dataStatus = 'red'


            // a BLE reconnect in flight is bounded and retried by the adapter itself, restarting the adapter now
            // would only interrupt it. If there is still no data once it has ended, the next check triggers the restart
            if (ai.isHealthy && (isAmber || isRed) && !ai.adapter.isReconnecting?.()) {
                ai.isHealthy = false;
                this.logEvent({message:'device unhealthy', device:ai.adapter.getUniqueName(), udid:ai.udid, noDataSince: (tsNow-tsLastData), tsLastData:this.toWallClock(tsLastData)  })
                this.prepareReconnect(ai).catch( err=>{ this.logError(err,'startHealthCheck') })
            }
            else if (!ai.isHealthy && !isAmber && !isRed) {               
                ai.isHealthy = true;
                this.logEvent({message:'device healthy', device:ai.adapter.getUniqueName(), udid:ai.udid })                
            }

            if (ai.dataStatus!==prevStatus) {
                const {enabledCapabilities} = this.getEnabledCapabilities(ai)
                this.emit('health',ai.udid, ai.dataStatus, enabledCapabilities)                
                this.logEvent({message:'device health status changed', device:ai.adapter.getUniqueName(), udid:ai.udid, healthState:ai.dataStatus })                
            }
            
        }

        if (ai.ivToCheck) {
            this.stopHealthCheck(ai)
        }

        if (ai.adapter.getInterface()==='simulator')
            return;


        ai.ivToCheck = setInterval( ()=>{check()}, 1000)
        this.healthChecks.add(ai)
        ai.isHealthy = true
        ai.isRestarting = false;

        if (ai.dataStatus!==undefined && ai.dataStatus!=='green') {
            ai.dataStatus = 'green'
            const {enabledCapabilities} = this.getEnabledCapabilities(ai)
            this.emit('health',ai.udid, ai.dataStatus, enabledCapabilities)                
        }

    }

    private updateOnDatahandler(ai: AdapterRideInfo) {
        this.clearLastDataTS(ai)
        this.logEvent({message:'init health check',device:ai.adapter.getName(), udid:ai.udid })
        this.unsubscribeDeviceEvents(ai.adapter)
        this.subscribeDeviceEvents(ai.adapter)

    }

    private removeOnDatahandler(ai: AdapterRideInfo) {
        this.logEvent({message:'cleanup health check', device:ai.adapter.getName(), udid:ai.udid })
        this.unsubscribeDeviceEvents(ai.adapter)            
        this.clearLastDataTS(ai)
    }

    stopHealthCheck(ai: AdapterRideInfo) {
        if (ai.ivToCheck) {
            clearInterval(ai.ivToCheck)
            delete ai.ivToCheck
            delete ai.isHealthy
            this.healthChecks.delete(ai)
            // removeOnDatahandler() clears the timestamp of this adapter only. Resetting the timestamps of all
            // adapters would restart the no-data clock of every other device, delaying the detection of
            // a second failed device
            this.removeOnDatahandler(ai)
        }
        
    }



    async prepareReconnect(unhealthy:AdapterRideInfo) {
        const tsLastData =this.getLastDataTS(unhealthy)
        const tsLastDataStr = this.toWallClock(tsLastData)
        const tsNow = this.now()

        this.logEvent({message:'prepareReconnect', device:unhealthy.adapter.getUniqueName(), udid:unhealthy.udid, noDataSince: (tsNow-tsLastData), tsLastData:tsLastDataStr, isRestarting: unhealthy.isRestarting  })

        if (unhealthy.isRestarting) {
            this.logEvent({message:'skipped reconnect - device already restarting', device:unhealthy.adapter.getUniqueName(), udid:unhealthy.udid, noDataSince: (tsNow-tsLastData), tsLastData:tsLastDataStr  })
            return;
        }

        if (unhealthy.adapter.isReconnecting?.()) {
            this.logEvent({message:'skipped reconnect - device is reconnecting', device:unhealthy.adapter.getUniqueName(), udid:unhealthy.udid, noDataSince: (tsNow-tsLastData), tsLastData:tsLastDataStr  })
            return;
        }

        unhealthy.isRestarting = true
        unhealthy.isHealthy = false

        try {
            // are all adapters on the same interface down?
            const ifName = unhealthy.adapter.getInterface()
            const adapters = (this.rideAdapters ?? [unhealthy]).filter( ai=> ai.adapter.getInterface()===ifName)
            const stillHealthy = adapters.filter(ai=>this.isDeliveringData(ai))

            this.logEvent({message:'reconnect confirmed', device:unhealthy.adapter.getUniqueName(), udid:unhealthy.udid, 
                            noDataSince: (tsNow-tsLastData), 
                            tsLastData:tsLastDataStr, stillHealthy:stillHealthy.length, onSameInterface:adapters.length  })

            if ( !stillHealthy.length && adapters.length>1 && ifName!=='ble')  {
                await this.reconnectInterface(ifName, adapters);
            }
            else {
                await this.reconnectSingle(unhealthy);  
            }
        }
        catch(err) {
            this.logError(err,'prepareReconnect')
        }
        finally {
            unhealthy.isRestarting = false;
        }
    }

    // A device that is being restarted has no health check, so its isHealthy flag is undefined - but it
    // does not deliver data either. Counting it as healthy would hide that every device of the interface
    // is down: devices usually fail one after the other, so the earlier ones are already in their restart loop
    // when the last one is detected
    private isDeliveringData(ai: AdapterRideInfo): boolean {
        return !ai.isRestarting && (ai.isHealthy===undefined || ai.isHealthy===true)
    }

    private async reconnectInterface(ifName: string, adapters: AdapterRideInfo[]) {
        if (this.reconnectBusy) {
            return;
        }

        // simulator does not need to be restarted
        if (ifName==='simulator')
            return;


        if (ifName==='ble') {
            try {
                throw new Error('ble interface restart request')
            }
            catch(err) {
                this.logError(err,'reconnectInterface')
            }

            return;
        }

        this.reconnectBusy = true;
        try {
            await this.restartInterfaceAndAdapters(ifName, adapters)
        }
        finally {
            // must be released on every exit path, otherwise no interface restart is ever possible again
            this.reconnectBusy = false;
        }
    }

    private async restartInterfaceAndAdapters(ifName: string, adapters: AdapterRideInfo[]) {

        // stop ongoing restart attempts
        const restarting = adapters.filter( ai=>ai.isRestarting)??[]
        if (restarting.length) {
            this.logEvent({ message: 'interrupt restarts', interface: ifName });
            for ( const ai of restarting) {
                await this.stopDuringInterfaceRestart(ai)
            }
        }

        // restart Interface and adapaters
        this.logEvent({ message: 'restart interface', interface: ifName });

        let stopRequested = false;
        this.once('stop-ride',()=>{ stopRequested= true;})

        try {
            await this.stopAllAdaptersOnInterface(ifName)

            if (stopRequested) // could have changed in the meantime ( based on event)
                return;

            await this.performInterfaceReconnect(ifName);
            
            if (stopRequested) // could have changed in the meantime ( based on event)
                return;

            await this.reconnectAdapters(adapters, ifName);   
        }
        catch (err) {
            this.logEvent({ message: 'restart interface failed', interface: ifName, reason: err.message });
        }
    }


    private async performInterfaceReconnect(ifName: string) {
        const i = InterfaceFactory.create(ifName);


        if (ifName!=='ble') {
            await i.disconnect();
            await sleep(1000);
            await i.connect();
    
        }
    
    }

    protected stopAllAdaptersOnInterface(ifName:string) {
        const adapaters = this.getAllAdapters().filter( ai=> ai.adapter.getInterface()===ifName)
        return this.stopAdapters(adapaters)
    }

    private async stopAdapters(adapters: AdapterRideInfo[]) {
        const promisesStop = [];
        adapters.forEach(ai => {
            promisesStop.push(this.stopDuringInterfaceRestart(ai));


        });


        if (promisesStop.length > 0) {
            await Promise.race([sleep(66000), Promise.allSettled(promisesStop)]);
        }
    }

    private async reconnectAdapters(adapters: AdapterRideInfo[], ifName: string) {
        const promisesStart = [];
        adapters.forEach(ai => { 
            this.stopHealthCheck(ai)           
            promisesStart.push(ai.adapter.start()); 
        });

        if (promisesStart.length > 0) {
            // to avoid channel collisions, start ant adapters in sequence
            if (ifName === 'ant') {
                for (let i = 0; i < promisesStart.length; i++) {
                    try {
                        await promisesStart[i];
                    }
                    catch {
                        // ignore failures
                    }
                }

            }
            else {
                await Promise.allSettled(promisesStart);
            }


            adapters.forEach( ai=> {
                if (ai.adapter.isStarted()) {
                    this.logEvent({message:'device healthy', device:ai.adapter.getUniqueName(), udid:ai.udid })                
                    this.startHealthCheck(ai)
                }
            })
        }
    }

    protected async stopDuringInterfaceRestart(unhealthy: AdapterRideInfo) {
        this.emit('stop-adapter',unhealthy.udid)
        if (unhealthy.isRestarting) {
            
            await  new Promise<void>( done=> {

                const to = setTimeout( done, 65000)

                this.once('stop-adapter-confirmed',(udid)=>{ 
                    if(udid===unhealthy.udid) {
                        clearTimeout(to)
                        done()
                    }
                })
        
            })
        }
        unhealthy.isRestarting = true;
        this.unsubscribeDeviceEvents(unhealthy.adapter)

        try {
            await unhealthy.adapter.stop()
        }
        catch(err) {
            this.logError(err,'stopDuringInterfaceRestart')
        }
        unhealthy.isRestarting = false;

    }
    // A restart that never settles (stalled BLE stack) must not block the retry loop in reconnectSingle()
    // forever: it would leave the device without any further recovery attempt or log entry
    private async restartWithTimeout(unhealthy: AdapterRideInfo): Promise<boolean> {
        let timer: ReturnType<typeof setTimeout> | undefined
        const timeout = new Promise<boolean>( resolve => {
            timer = setTimeout( ()=>{
                this.logEvent({message:'restart adapter timeout', device:unhealthy.adapter.getUniqueName(), udid:unhealthy.udid, timeoutMs:RESTART_TIMEOUT})
                this.markDeviceUnrecovered(unhealthy)
                resolve(false)
            }, RESTART_TIMEOUT)
        })

        try {
            return await Promise.race([unhealthy.adapter.restart(), timeout])
        }
        finally {
            clearTimeout(timer)
        }
    }

    // The health check is stopped while a device is restarted, so its status would otherwise stay on
    // "amber" for as long as the restart keeps failing - without telling the user that data is lost
    private markDeviceUnrecovered(ai: AdapterRideInfo) {
        if (ai.dataStatus==='red')
            return
        ai.dataStatus = 'red'
        const {enabledCapabilities} = this.getEnabledCapabilities(ai)
        this.emit('health',ai.udid, ai.dataStatus, enabledCapabilities)
        this.logEvent({message:'device health status changed', device:ai.adapter.getUniqueName(), udid:ai.udid, healthState:ai.dataStatus })
    }

    // Restarts the adapter until it succeeds or a stop is requested (retry every minute). Written as recursion
    // rather than a loop: the attempts must run strictly one after the other
    private async restartUntilDone(unhealthy: AdapterRideInfo, isStopRequested: ()=>boolean): Promise<boolean> {
        const success = await this.restartOnce(unhealthy)
        if (success)
            return true

        await this.waitForRetry(RESTART_RETRY_DELAY, isStopRequested)
        if (isStopRequested())
            return false
        return this.restartUntilDone(unhealthy, isStopRequested)
    }

    private async restartOnce(unhealthy: AdapterRideInfo): Promise<boolean> {
        this.logEvent({ message: 'restart adapter', device: unhealthy.adapter.getUniqueName(), udid: unhealthy.udid });

        let success = false
        try {
            success = await this.restartWithTimeout(unhealthy);
            if (success) {
                this.logEvent({message:'device healthy', device:unhealthy.adapter.getUniqueName(), udid:unhealthy.udid })
                unhealthy.tsLastData = this.now()
            }
        }
        catch (err) {
            this.logEvent({ message: 'restart adapter failed', device: unhealthy.adapter.getUniqueName(), udid: unhealthy.udid, reason: err.message });
        }

        if (success) {
            this.startHealthCheck(unhealthy)
            unhealthy.isStarted = true;
        }
        return success
    }

    // waits in steps of one second, so that a stop request ends the wait promptly
    private async waitForRetry(remainingMs: number, isStopRequested: ()=>boolean): Promise<void> {
        if (remainingMs<=0 || isStopRequested())
            return
        await sleep(1000)
        return this.waitForRetry(remainingMs-1000, isStopRequested)
    }

    private async reconnectSingle(unhealthy: AdapterRideInfo) {
        unhealthy.isRestarting = true;

        this.stopHealthCheck(unhealthy)

        let stopRequested = false;
        this.once('stop-ride',()=>{ stopRequested= true;})
        this.once('stop-adapter',(udid)=>{ 
            if(udid===unhealthy.udid) 
                stopRequested= true;
        })

        await this.restartUntilDone(unhealthy, ()=>stopRequested)

        unhealthy.isRestarting = false;
        this.emit('stop-adapter-confirmed', unhealthy.udid)
    }

    async start( props:RideServiceDeviceProperties  ):Promise<boolean> {
        // the devices of the new ride must not be paused by the end of the previous ride
        this.cancelPendingPause()
        await this.lazyInit();

        // a ride that ended without stop() would leave the scan suspended: report and repair
        if (this.scanPausedForRide) {
            this.logEvent({message:'ride scan pause leaked'})
            this.resumeScanAfterRide('start')
        }

        // getSelectedAdapters will cache data in this.rideAdapters. Therefore we need t
        this.cleanInternalCache()

        const adapters = this.getRideAdapters()
        this.logEvent({message:'sending start request', retry:false, simulated:this.simulatorEnforced===true, deviceInfo:adapters?.map( this.getAdapterStateInfo.bind(this) )})
        this.emit('start-request', adapters?.map( this.getAdapterStateInfo.bind(this) ))

        const goodToGo = await this.canStartNow()
        if (!goodToGo) 
            return;

        this.storeOriginalCyclingMode()
        
        return this.startAdapters( adapters,'start',props)
    }

    // a simulated ride doesn't wait for real devices that are still connecting in the background
    protected async canStartNow():Promise<boolean> {
        return this.simulatorEnforced || this.waitForPreviousStartToFinish()
    }

    getSport():Sport {
        try {
            const info = this.getControlAdapter()
            const adapter = info?.adapter as ITrainer
            const sports = adapter?.getSupportedSports?.()??['cycling']

            if (sports.length===0) {
                sports.push('cycling')
            }

            this.logEvent( {message:'[DeviceRide] getSports', adapter:info?.adapter.getName(), sports:sports.join(',')})
            return sports?.[0];
        }
        catch(err) {
            this.logError(err,'getSports')
            return 'cycling';
        }
    }

    async startRetry( props:RideServiceDeviceProperties  ):Promise<boolean> {
        this.cancelPendingPause()
        await this.lazyInit();

        // notify the start of all adapters
        const selected = this.getRideAdapters()
        this.logEvent({message:'sending start request', retry:true, simulated:this.simulatorEnforced===true, deviceInfo:selected?.map( this.getAdapterStateInfo.bind(this) )})
        this.emit('start-request', selected?.map( this.getAdapterStateInfo.bind(this) ))

        // only try to start the adapters that are not already started
        const adapters = selected.filter( ai=> !ai.adapter.isStarted())

        const goodToGo = await this.canStartNow()
        if (!goodToGo) 
            return;


        return this.startAdapters( adapters,'start',props)
    }

    /**
     * Restarts a single device while the ride is still starting.
     *
     * Unlike {@link startRetry} this does not touch any other device: no `start-request` is sent
     * (so the display keeps the state of all other rows), and it does not wait for starts of other
     * devices that are still running. If the device itself is still starting, that attempt is
     * stopped first (bounded by `DEVICE_RETRY_STOP_TIMEOUT_MS`). The outcome of the attempt that was
     * replaced is never reported.
     *
     * @param udid the unique device id of the device
     * @param props the properties for the start of the device
     * @param options optional: stop the adapter first (fresh connection), and who requested the restart
     * @returns true if the device was started
     */
    async retryStartDevice(udid:string, props:RideServiceDeviceProperties, options?:DeviceRetryOptions):Promise<boolean> {
        await this.lazyInit();

        const ai = this.getRideAdapters()?.find( a=>a.udid===udid)
        if (!ai) {
            this.logEvent({message:'start device retry skipped', udid, reason:'unknown device'})
            return false
        }

        const tsStart = this.now()
        const retryAttempt = (this.retryCounts.get(udid) ?? 0) + 1
        this.retryCounts.set(udid, retryAttempt)

        // supersedes the attempt that might still be running, so that its late events are dropped
        const token = this.beginStartAttempt(udid)

        const promise = this.runDeviceRetry(ai, props, token, options)
        this.retryPromises.set(udid, promise)

        let retryResult:RetryResult
        try {
            retryResult = await promise
        }
        finally {
            if (this.retryPromises.get(udid)===promise)
                this.retryPromises.delete(udid)
        }

        this.logEvent({
            message:'start device retry result',
            device: ai.adapter.getUniqueName(),
            deviceRole: ai.isControl ? 'trainer' : 'sensor',
            retryResult,
            retryDurationMs: this.now()-tsStart,
            retryAttempt,
            retryTrigger: options?.trigger ?? 'user'
        })
        return retryResult==='started'
    }

    /**
     * Whether the device is already being restarted (health check restart, or a reconnect that the adapter
     * runs itself). Another restart on top of it would interrupt the one in flight.
     *
     * @param udid the unique device id of the device
     */
    isDeviceReconnecting(udid:string):boolean {
        const ai = this.rideAdapters?.find( a=>a.udid===udid)
        return ai?.isRestarting===true || ai?.adapter?.isReconnecting?.()===true
    }

    protected async runDeviceRetry(ai:AdapterRideInfo, props:RideServiceDeviceProperties, token:number, options?:DeviceRetryOptions):Promise<RetryResult> {
        const udid = ai.udid
        try {
            if (ai.adapter.isStarted()) {
                this.emit('start-success', this.getAdapterStateInfo(ai))
                return 'started'
            }

            if (this.inFlightStarts.has(udid) || options?.stopFirst) {
                const stopped = await this.stopWithTimeout(ai, DEVICE_RETRY_STOP_TIMEOUT_MS)
                if (this.startAttempts.get(udid)!==token)
                    return 'cancelled'

                if (!stopped) {
                    this.emit('start-error', this.getAdapterStateInfo(ai), new Error('stop timeout'))
                    return 'stop-timeout'
                }
            }

            const success = await this.startSingleAdapter(ai, [], props, 'start')
            if (this.startAttempts.get(udid)!==token+1)
                return 'cancelled'

            return success ? 'started' : 'failed'
        }
        catch(err) {
            this.logError(err,'retryStartDevice')
            if (this.startAttempts.get(udid)===token || this.startAttempts.get(udid)===token+1)
                this.emit('start-error', this.getAdapterStateInfo(ai), err)
            return 'failed'
        }
    }

    protected stopWithTimeout(ai:AdapterRideInfo, timeout:number):Promise<boolean> {
        return new Promise( resolve => {
            const timer = setTimeout( ()=>{ resolve(false) }, timeout)
            const done = ()=> { clearTimeout(timer); resolve(true) }

            try {
                ai.adapter.stop().then(done, done)
            }
            catch {
                done()
            }
        })
    }

    protected pauseScanForRide(udidCount:number) {
        if (this.scanPausedForRide)
            return
        this.scanPausedForRide = true
        this.logEvent({message:'ride background scan paused', udidCount})
        // the scan is an optimisation: a failure here must never affect the ride
        try {
            this.getDeviceAccess().pauseBackgroundActivity(RIDE_SCAN_PAUSE_REASON, RIDE_SCAN_PAUSE_INTERFACES)
                ?.catch( err=> { this.logError(err,'pauseScanForRide') })
        }
        catch(err) {
            this.logError(err,'pauseScanForRide')
        }
    }

    protected resumeScanAfterRide(exitPath:'stop'|'cancelStart'|'dropPendingStart'|'start') {
        if (!this.scanPausedForRide)
            return
        this.scanPausedForRide = false
        this.logEvent({message:'ride background scan resumed', exitPath})
        try {
            this.getDeviceAccess().resumeBackgroundActivity(RIDE_SCAN_PAUSE_REASON, RIDE_SCAN_PAUSE_INTERFACES)
                ?.catch( err=> { this.logError(err,'resumeScanAfterRide') })
        }
        catch(err) {
            this.logError(err,'resumeScanAfterRide')
        }
    }

    async cancelStart():Promise<boolean> {

        this.resumeScanAfterRide('cancelStart')

        if (!this.startPromises && this.retryPromises.size===0)
            return;

        this.logEvent({message:'cancel start'})
        // the start that is cancelled: a start that begins while the devices are being stopped is not ours to clear
        const cancelled = this.startPromises

        // a per-device retry that is waiting for its device to stop must not start it afterwards
        this.retryPromises.forEach( (_p,udid)=> {
            this.beginStartAttempt(udid)
            this.inFlightStarts.delete(udid)
        })

        const adapters = this.getRideAdapters()
        const cancelledAdapters = this.rideAdapters

        const promises:Array<Promise<boolean>> = []
        adapters?.forEach(ai=> {
            const d = ai.adapter
            this.unsubscribeDeviceEvents(d)
            if (!d.isStarted()){
                this.logEvent({message:'cancel start of device',udid:ai.udid})
                promises.push(d.stop())
            }
            else {
                d.pause()
            }
            
        })

        await Promise.allSettled(promises)
        if (this.startPromises===cancelled)
            this.startPromises = null;

        if (this.rideAdapters===cancelledAdapters)
            delete this.rideAdapters

        return true;
    }

    /**
     * Drops a pending start without waiting for it.
     *
     * Every device that hasn't started yet is stopped, but the stops are only fired: a stop that
     * never settles can't block the caller. Devices that are already started are left as they are.
     * Unlike {@link cancelStart}, the pending start is cleared right away, so the next start doesn't
     * wait for it.
     */
    dropPendingStart():void {
        this.resumeScanAfterRide('dropPendingStart')

        if (!this.startPromises)
            return

        this.logEvent({message:'drop pending start'})

        const adapters = this.getRideAdapters()
        adapters?.forEach(ai=> {
            const d = ai.adapter
            if (d.isStarted())
                return

            this.unsubscribeDeviceEvents(d)
            this.logEvent({message:'drop pending start of device',udid:ai.udid})
            d.stop().catch( err=>{ this.logError(err,'dropPendingStart') })
        })

        this.startPromises = null
        delete this.rideAdapters
    }

     
    registerOnDataHandler(adapters:AdapterRideInfo[]) {
        
        adapters?.forEach(ai=> {
            this.unsubscribeDeviceEvents(ai.adapter)
            this.subscribeDeviceEvents(ai.adapter)
        })
    }

    async stop(udid?:string):Promise<boolean> {
        if (!udid)
            this.logEvent( {message:'stop devices'})
        else 
            this.logEvent( {message:'stop device',udid})


        
        // resumed first: nothing below may keep the scan suspended if it hangs or throws
        if (!udid)
            this.resumeScanAfterRide('stop')

        // before the adapters stop: a stopped adapter drops every further update.
        // A pause that is still waiting for the trainer is finished first instead of sending a second reset
        if (!udid)
            await (this.pendingPause ?? this.releaseTrainer())

        const adapters = this.rideAdapters

        this.emit('stop-ride')

        // health checks must be stopped independent of rideAdapters, which might have been deleted or rebuilt since they were started
        this.stopHealthChecks(udid)

        const promises = adapters?.filter( ai=> udid ? ai.udid===udid : true)        
        .map(ai => {
            this.stopHealthCheck(ai)
            this.unsubscribeDeviceEvents(ai.adapter)
            return ai.adapter.stop()

        })

        if (promises)        
            await Promise.allSettled(promises)

        delete this.rideAdapters
        this.simulatorEnforced = false
        return true
    }

    /**
     * Stops only the given devices.
     *
     * Unlike {@link stop}, all other devices (and the list of devices used for the ride) are left
     * untouched, so devices that are connected keep running.
     *
     * @param udids the unique device ids of the devices to stop
     */
    async stopDevices(udids:string[]):Promise<void> {
        if (!udids?.length)
            return

        const known = this.rideAdapters ?? []
        const configured = this.getAllAdapters() ?? []
        const promises = udids.map( udid => {
            const ai = known.find( a=> a.udid===udid) ?? configured.find( a=> a.udid===udid)
            if (!ai?.adapter)
                return Promise.resolve(true)

            this.logEvent( {message:'stop device',udid})
            this.stopHealthChecks(udid)
            this.unsubscribeDeviceEvents(ai.adapter)
            ai.isStarted = false
            return ai.adapter.stop()
        })

        await Promise.allSettled(promises)
    }

    protected stopHealthChecks(udid?:string) {
        for (const ai of this.healthChecks) {
            if (!udid || ai.udid===udid)
                this.stopHealthCheck(ai)
        }
    }

    async resetLimits() {
        try {
            const mode = this.getCyclingMode()
            const resetRequest = mode?.getBikeInitRequest() ?? {}
            
            await this.sendUpdate({...resetRequest,slope:0,forced:true})
        }
        catch { // ignore
            }
    }

    /**
     * Pauses the devices of the ride when it ends.
     *
     * The trainer is set back to a flat road first (see {@link releaseTrainer}), so the devices are
     * paused once that has been confirmed, or after {@link TRAINER_RESET_TIMEOUT_MS} at the latest.
     *
     * While that is pending, a further pause() does nothing, {@link stop} waits for it, and
     * {@link resume}, {@link start} and {@link startRetry} cancel it, so the late pause cannot
     * pause devices that are used again.
     */
    pause():void {
        if (this.pendingPause!==undefined)
            return

        // the devices of the ride that ends: getRideAdapters() would rebuild them once stop() has removed them
        const adapters = this.getRideAdapters()

        const pending:Promise<void> = this.releaseTrainer()
            .catch( err=> { this.logError(err,'pause') })
            .then( ()=> {
                if (this.pendingPause!==pending)
                    return
                delete this.pendingPause
                this.pauseAdapters(adapters)
            })
            .catch( err=> { this.logError(err,'pause') })
        this.pendingPause = pending
    }

    protected cancelPendingPause():void {
        delete this.pendingPause
    }

    /**
     * Sets the trainer back to a flat road (see {@link resetLimits}), waiting at most
     * {@link TRAINER_RESET_TIMEOUT_MS} for it.
     *
     * Needed before the ride's adapters are paused or stopped: a paused or stopped adapter drops
     * every further update (BLE adapters even a `forced` one), so the trainer would otherwise keep
     * the last gradient of the ride. On a descent, a trainer with a motor (e.g. Tacx Neo) then keeps
     * driving the flywheel after the ride has ended, until it is switched off.
     */
    protected async releaseTrainer():Promise<void> {
        let timer: ReturnType<typeof setTimeout> | undefined
        const timeout = new Promise<void>( resolve => { timer = setTimeout(resolve, TRAINER_RESET_TIMEOUT_MS) })
        try {
            await Promise.race([ this.resetLimits(), timeout ])
        }
        finally {
            clearTimeout(timer)
        }
    }

    protected pauseAdapters(adapters:AdapterRideInfo[]):void {
        adapters?.forEach(ai=> {
            ai.tsLastData = this.now()
            ai.adapter.pause()
            this.unsubscribeDeviceEvents(ai.adapter)
            this.stopHealthCheck(ai)
        })
    }

    resume():void {
        this.cancelPendingPause()
        const adapters = this.getRideAdapters();

        adapters?.forEach(ai=> {
            ai.adapter.resume()
            this.startHealthCheck(ai)
        })
    }

    protected verifySelected( selectedDevices, requested:IncyclistCapability) {
        
        // If there was already a device selected for this capability, then we are done
        if (selectedDevices.some( sd => sd.capability===requested))
            return;


        const verify = ( toCheck:IncyclistCapability):boolean => {
            const found = selectedDevices.find( sd => sd.capability===toCheck)

            if (found) {
                const additional = clone(found)
                additional.capability  = requested
                selectedDevices.push(additional)                
            }
            return found;
        }

        // try to find a device for the requested capability by looking for other capabilities that might provide the same data
        // e.g. Speed can be provided by SmartTrainer or Power Sensor
        // Cadence can be provided by SmartTrainer or Power Sensor
        // Power can be provided by SmartTrainer
        const added = verify(IncyclistCapability.Control)
        if (!added && requested!==IncyclistCapability.Power) 
            verify(IncyclistCapability.Power)
        

    }

    onKeyPressed( deviceSettings:DeviceSettings, event) {
        
        const adapters = this.getRideAdapters();
        // get adapterinfo from the device that is sending data
        const adapterInfo = adapters?.find( ai=>ai.adapter.isEqual(deviceSettings))
        if (!adapterInfo?.capabilities.includes(IncyclistCapability.AppControl) )
            return;

        this.logEvent({message:'Controller key pressed', device:adapterInfo.adapter.getName(), ...event})

        this.emit('key-pressed',event,adapterInfo.udid)
    }

    onData( deviceSettings:DeviceSettings, data:DeviceData) {

        const adapters = this.getRideAdapters();
        const config = this.getDeviceConfiguration()

        // get adapterinfo from the device that is sending data
        const adapterInfo = adapters?.find( ai=>ai.adapter.isEqual(deviceSettings))
        if (!adapterInfo)
            return;

        // register data update for health check
        this.registerData(adapterInfo,data)

        // refresh capabilities from device (might have changed since original scan)
        adapters?.forEach( ai => ai.capabilities = ai.adapter.getCapabilities())


        // get selected devices for each of the capabilities
        const selectedDevices = config.getSelectedDevices()
        this.logEvent({message:'onData - device info', device:adapterInfo.adapter.getName(), udid:adapterInfo.udid, selectedDevices })

        // If we are still using the legacy framework, then there will be no device selected
        // for capabilities Speed and Cadence
        // We need to take these values from either Bike or Power Sensor
        this.verifySelected(selectedDevices, IncyclistCapability.Speed)
        this.verifySelected(selectedDevices, IncyclistCapability.Cadence)
        this.verifySelected(selectedDevices, IncyclistCapability.Power)

        const isSpeedOnlyMode = this.getCyclingMode()?.getName()==='SpeedSensor'




        // get list of capabilities, where the device sending the data was selected by the user
        const { enabledCapabilities, toBeReplaced } = this.getEnabledCapabilities(adapterInfo,selectedDevices);
                    
        this.logEvent({message:'Data Update', device:adapterInfo.adapter.getName(), data, enabledCapabilities})

        this.clearStaleData(selectedDevices, isSpeedOnlyMode)

        enabledCapabilities.forEach( capability=> {
            switch(capability) {
                case IncyclistCapability.HeartRate:
                    this.data.heartrate = data.heartrate
                    break;
                case IncyclistCapability.Power:
                    this.data.power = data.power
                    break;
                case IncyclistCapability.Speed:
                    this.data.speed = data.speed;
                    if (isSpeedOnlyMode) {
                        this.data.power = data.power
                    }
                    break;
                case IncyclistCapability.Cadence:
                    this.data.cadence = data.cadence
                    break;
                case IncyclistCapability.Control:
                    this.data.deviceDistanceCounter = data.deviceDistanceCounter;
                    this.data.deviceTime = data.deviceTime;
                    this.data.distance = data.distance;
                    this.data.internalDistanceCounter = data.internalDistanceCounter;
                    this.data.slope = data.slope;
                    this.data.timestamp = data.timestamp
                    this.data.gearStr = data.gearStr;
                    break;      
            }
        })

        this.emit( 'data', this.data, adapterInfo.udid)
        if (toBeReplaced) {
            toBeReplaced.forEach( udid => {
                this.emit( 'data', this.data, udid)
            })
        }




    }

    /**
     * A device might lose a capability after it has already sent data (e.g. once its features are known).
     * The last power or cadence must not be kept in that case, as it would look as if the user is still pedalling
     */
    protected clearStaleData(selectedDevices: Array<{capability:IncyclistCapability}>, isSpeedOnlyMode:boolean) {
        // the simulator provides all data, without being selected
        if (this.simulatorEnforced)
            return

        const isProvided = (capability:IncyclistCapability) => selectedDevices.some( sd=>sd.capability===capability)

        // in speed only mode the power is calculated by the device that provides the speed
        const hasPower = isProvided(IncyclistCapability.Power) || (isSpeedOnlyMode && isProvided(IncyclistCapability.Speed))

        if (this.data.power!==undefined && !hasPower)
            this.data.power = undefined
        if (this.data.cadence!==undefined && !isProvided(IncyclistCapability.Cadence))
            this.data.cadence = undefined
    }

    protected registerData(adapterInfo: AdapterRideInfo,_data:DeviceData) {
        const udid = adapterInfo.udid
        // the timestamp provided by the device is wall-clock time, which can not be compared with the clock service
        this.lastDataInfo[udid] = this.now()
    }
    protected getLastDataTS(adapterInfo: AdapterRideInfo) {
        const udid = adapterInfo.udid
        return this.lastDataInfo[udid] 
    }
    protected setLastDataTS(adapterInfo: AdapterRideInfo,ts:number) {        
        const udid = adapterInfo.udid
        this.lastDataInfo[udid]  = ts        
    }
    protected clearLastDataTS(adapterInfo: AdapterRideInfo) {        
        const udid = adapterInfo.udid
        delete this.lastDataInfo[udid]
    }

    /**
     * In a simulated ride the simulator is the bike and provides all data.
     * Real sensors can only add heart rate and cadence (if selected for it): speed and power come from the simulator,
     * a sensor that reports them (e.g. a cadence sensor, which reports 0) must not overwrite them
     */
    private getSimulatedEnabledCapabilities(adapterInfo: AdapterRideInfo, selectedDevices: Array<{capability:IncyclistCapability,selected?:string }>): Array<IncyclistCapability> {
        if (adapterInfo.adapter.getName()==='Simulator')
            return [IncyclistCapability.Control, IncyclistCapability.Power, IncyclistCapability.Speed, IncyclistCapability.HeartRate, IncyclistCapability.Cadence]

        return selectedDevices
            .filter(sd => sd.selected===adapterInfo.udid)
            .map(sd => sd.capability)
            .filter(c => c===IncyclistCapability.HeartRate || c===IncyclistCapability.Cadence)
    }

    private getEnabledCapabilities(adapterInfo: AdapterRideInfo, selected?:Array<{capability:IncyclistCapability,selected?:string }> ) {

        this.logEvent({message:'getEnabledCapabilities', device:adapterInfo.adapter.getName(), udid:adapterInfo.udid, selected  })

        const adapters = this.getRideAdapters();
        const config = this.getDeviceConfiguration()

        const selectedDevices = selected ?? config.getSelectedDevices()

        let enabledCapabilities: Array<IncyclistCapability>;

        const duplicates = this.checkAntSameDeviceID(adapters);
        const toBeReplaced = duplicates.filter(dai => dai.udid === adapterInfo.udid).map(dai => dai.info.udid);



        if (this.simulatorEnforced) {
            enabledCapabilities = this.getSimulatedEnabledCapabilities(adapterInfo, selectedDevices)
        }
        else if (duplicates.some(d => d.udid === adapterInfo.udid)) {


            const selected = clone(selectedDevices);
            selected.forEach(cd => {
                if (toBeReplaced.includes(cd.selected))
                    cd.selected = adapterInfo.udid;
            });

            selected.forEach(sd => {
                const duplicate = duplicates.find(dai => dai.info.udid === sd.selected);
                if (duplicate)
                    sd.selected = duplicate.udid;

            });
            enabledCapabilities = selected.map(c => c.capability);


        }
        else {
            enabledCapabilities = selectedDevices.filter(sd => sd.selected === adapterInfo.udid).map(c => c.capability);

        }
        this.logEvent({message:'getEnabledCapabilities result', device:adapterInfo.adapter.getName(), udid:adapterInfo.udid, enabledCapabilities,toBeReplaced })

        return { enabledCapabilities, toBeReplaced };
    }

    isUpdateBusy():boolean {
        return this.promiseSendUpdate!==undefined && this.promiseSendUpdate!==null
    }

    async waitForUpdateFinish():Promise<void> {
        if (this.promiseSendUpdate) {
            try {
                await Promise.allSettled( this.promiseSendUpdate)
            }
            catch { // ignore
            }            
        }
    }


    async sendUpdate( request:UpdateRequest):Promise<void> {

        const adapters = this.getRideAdapters()??[];
        const targets = adapters.filter( ai =>  ai?.adapter?.isControllable() && ai?.adapter?.isStarted() &&  !ai.adapter?.isStopped())

        const tsStart = this.now()

        if (!request.targetPower) {
            if ( request.minPower===request.maxPower) {
                request.targetPower = request.minPower
            }
        }        

        this.promiseSendUpdate = []
        targets?.forEach(ai=> {
            this.promiseSendUpdate.push( ai.adapter.sendUpdate(request) )
        })

        if (!request.targetPowerDelta) {
            this.prevUpdate = request              
        }



        await this.waitForUpdateFinish()

        if (request.gearDelta) {
            
            const t = targets[0]
            const gearStr = t?.adapter?.getCyclingMode().getData().gearStr
            if (gearStr) {
                this.data.gearStr = gearStr

                this.emit('gear-change', this.data.gearStr)
            }
            this.logEvent({message:'gear change confirmed',gear:gearStr, duration:this.now()-tsStart})
        }
        this.promiseSendUpdate = undefined        
    }

    getCyclingMode(udid?:string):ICyclingMode {
        
        const adapters = this.getRideAdapters();       
        let adapter

        if (this.simulatorEnforced) {
            adapter = AdapterFactory.create({interface:'simulator', name:'Simulator'});
        }
        else if (udid) {
            adapter = adapters?.find( ai=> ai.udid===udid)?.adapter
        }
        else {
            adapter = this.getControlAdapter()?.adapter
        }

        return adapter?.getCyclingMode()
    }

    isToggleEnabled():boolean {
        const {adapter,udid} = this.getControlAdapter()??{}; 
        if (!adapter)
            return false


        const settings = useDeviceConfiguration().getModeSettings(udid)
        return settings?.isSIM
        

    }


    async toggleCyclingMode() {
        if (!this.isToggleEnabled())
            return
        const {adapter} = this.getControlAdapter()??{}; 
        if (!adapter)
            return

        const ergRide = (this.originalMode?.isERG())
        const targetMode = ergRide ? adapter.getDefaultCyclingMode() : this.originalMode
        const currentMode = adapter.getCyclingMode() as CyclingMode
        if (!currentMode)
            return

        let mode
        let request
        if (currentMode.isERG())  {
            const slope = adapter.getData().slope
            adapter.setCyclingMode(targetMode)
            this.resetCyclingMode(false).catch( err=>{ this.logError(err,'toggleCyclingMode') })
            const newMode = adapter.getCyclingMode() as CyclingMode
            if (newMode.isSIM()) {
                request = {slope}
                adapter.sendUpdate(request)
                mode='SIM'
            }
        }
        else  {
            const power = adapter.getData().power
            const isERG = this.enforceERG()
            if (isERG) {
                request = {targetPower:power}
                adapter.sendUpdate(request)
                mode  = 'ERG'
            }
        }

        this.emit('cycling-mode-toggle',mode,request)
        
    }


    async resetCyclingMode(sendInit:boolean=false):Promise<{changed:boolean, mode?:CyclingMode}> {
        try {
            const adapterInfo = this.getControlAdapter(); 
            if (!adapterInfo?.adapter)
                return {changed:false}

            const {udid,adapter} = adapterInfo
            const { mode, settings } = this.getConfiguredModeInfo(udid);

            if (mode===adapter.getCyclingMode()?.getName())
                return {changed:false, mode:adapter.getCyclingMode() as CyclingMode};
            
            // We can't switch back to DaumClassic mode on Daum Premium, we would have to sent the whole route mid ride
            if (adapter.getCyclingMode().getModeProperty('eppSupport'))
                return {changed:false};


            adapter.setCyclingMode(mode,settings)
            if (sendInit)
                await adapter.sendInitCommands()
            return {changed:true, mode:adapter.getCyclingMode() as CyclingMode}
        }
        catch(err) {
            this.logEvent({message:'error', fn:'resetCyclingMode', error:err.message, stack:err.stack})
            return {changed:false};
        }

    }

    private getConfiguredModeInfo(udid: string) {
        const config = this.getDeviceConfiguration();
        const modeInfo = config.getModeSettings(udid);
        const mode = modeInfo?.mode;
        const settings = modeInfo?.settings??{};
        return { mode, settings };
    }

    protected addSimulatorAdapter( info:AdapterInfo, adapters:AdapterInfo[]) {
        const existing = adapters?.some(ai => ai.udid.startsWith('Simulator:') || ai.adapter.getName()==='Simulator');
        if (!existing) {
            adapters.push(info)
        }

    }

    /**
     * The adapter level state of the control device and the selected sensors, as the Pairing page left it.
     * Read only: nothing is started, stopped or cached.
     */
    getDeviceSnapshot():DeviceSnapshot {
        const adapters = this.getConfiguredAdapters()
        const control = this.getControlAdapter()
        const stateOf = (adapter:AdapterRideInfo['adapter']):string => {
            if (adapter.isStarted())
                return adapter.isPaused() ? 'paused' : 'started'
            return adapter.isStopped() ? 'stopped' : 'idle'
        }

        const sensors = adapters.filter( ai=> ai.udid!==control?.udid)
        return {
            controlName: control?.adapter?.getUniqueName() ?? '',
            controlInterface: control?.adapter?.getInterface() ?? '',
            isSimulator: control?.adapter?.getName()==='Simulator',
            controlAdapterStarted: control?.adapter?.isStarted() ?? false,
            controlAdapterPaused: control?.adapter?.isPaused() ?? false,
            controlAdapterStopped: control?.adapter?.isStopped() ?? false,
            cntSensors: sensors.length,
            cntSensorsStarted: sensors.filter( ai=>ai.adapter.isStarted()).length,
            sensorStates: sensors.map( ai=>`${ai.adapter.getUniqueName()}:${stateOf(ai.adapter)}`).join(';')
        }
    }

    /**
     * Whether the configured control device (not the simulator) has lost its connection: its adapter is
     * not started, is stopped, or its data health has failed.
     *
     * @returns the state of the control device if it is disconnected, `undefined` otherwise
     */
    getDisconnectedControl():{name:string, started:boolean, stopped:boolean}|undefined {
        const control = this.getControlAdapter(true)
        if (!control?.adapter || control.adapter.getName()==='Simulator')
            return undefined

        const started = control.adapter.isStarted()
        const stopped = control.adapter.isStopped()
        const failed = this.rideAdapters?.find( ai=>ai.udid===control.udid)?.dataStatus==='red'
        if (started && !stopped && !failed)
            return undefined

        return {name:control.adapter.getUniqueName(), started, stopped}
    }

    getControlAdapter(onlyConfigured:boolean = false):AdapterRideInfo {
        const adapters = this.getConfiguredAdapters();


        if (this.simulatorEnforced && !onlyConfigured) {
            const adapterInfo = adapters?.find(ai => ai.udid.startsWith('Simulator:') || ai.adapter.getName()==='Simulator');
            if (adapterInfo) {
                return adapterInfo
            }
            
            const adapter = AdapterFactory.create({interface:'simulator', name:'Simulator'});
            return {adapter,udid:'Simulator:'+Date.now(), capabilities:adapter.getCapabilities(),isStarted:false}            
        }
        else {
            const adapterInfo = adapters?.find(ai => ai.isControl) 
                    ?? adapters.find ( d => d.capabilities.includes('control')) 
                    ?? adapters.find ( d => d.capabilities.includes('power')) 
                    ?? adapters.find ( d => d.capabilities.includes('speed')) 


            return adapterInfo;

        }




    }

    enforceERG():boolean {
        try {
            const adapters = this.getRideAdapters();

            const adapterInfo = adapters?.find( ai=> ai.adapter.hasCapability(IncyclistCapability.Control)) 
            if (!adapterInfo?.adapter)
                return false
            const {udid,adapter} = adapterInfo
            const config = this.getDeviceConfiguration()

            // We can't switch back to DaumClassic mode on Daum Premium, we would have to sent the whole route mid ride
            if (adapter.getCyclingMode().getModeProperty('eppSupport'))
                return false;
            
            const modes = adapter.getSupportedCyclingModes().filter( C => C.supportsERGMode())
            if (modes.length>0)  {
                const mode = new modes[0](adapter)
                const modeInfo = config.getModeSettings(udid,mode.getName())
                const settings = modeInfo.settings

                const device = adapter
                device.setCyclingMode(mode,settings)
                return true
            }
        }
        catch(err) {
            this.logEvent({message:'error',fn:'enforceERG', error:err.message,})
        }

    }


    async onCyclingModeChanged(udid:string,mode:string, settings):Promise<void> {
        const currentMode = this.getCyclingMode(udid)
        if (!currentMode || currentMode.getName()!==mode) { // mode was changed
            
            const adapters = this.getRideAdapters()
            const adapter = adapters?.find( ai=> ai.udid===udid)?.adapter
            if (adapter?.isControllable()) {
                adapter.setCyclingMode(mode,settings)
                await adapter.sendInitCommands()
            }
            else {
                adapter.setCyclingMode(mode,settings)
            }
        }
        else {  // settings changed

            currentMode.setSettings(settings)
        }
    }

    onDeviceDeleted(settings: IncyclistDeviceSettings) {
        if (settings.interface==='serial' || settings.interface==='tcpip') {

            const device = AdapterFactory.create(settings)
            const serial = device.getSerialInterface()
            serial.releaseInUse( device.getPort() )
            
        }
    }

    enforceSimulator(enforced=true) {
        this.simulatorEnforced = enforced
        delete this.rideAdapters
    }

    canEnforceSimulator():boolean {
        return true; 
        // we cannot remove this function right now, as this would break the web-UI
        
    }

    logEvent(event: any): void {
        if (this.logPaused)
            return
        super.logEvent(event)
    }

    protected cleanInternalCache() {
        delete this.rideAdapters
    }

    protected storeOriginalCyclingMode() {
        const {adapter} = this.getControlAdapter()??{}
        if (adapter)
            this.originalMode = adapter.getCyclingMode() as CyclingMode
    }

    protected subscribeDeviceEvents(adapter:IncyclistDeviceAdapter) {
        try {
            adapter.on('data', this.deviceDataHandler);
            adapter.on('key-pressed', this.deviceKeyHandler);
        }
        catch (err) {
            this.logError(err,'subscribeDeviceEvents')
        }
        this.subscribeModeReplaced(adapter)
    }


    protected unsubscribeDeviceEvents(adapter:IncyclistDeviceAdapter) {
        try {
            adapter.off('data', this.deviceDataHandler);
            adapter.off('key-pressed', this.deviceKeyHandler);
        }
        catch (err) {
            this.logError(err,'unsubscribeDeviceEvents')
        }
        this.unsubscribeModeReplaced(adapter)
    }

    // Must be active while the adapter is starting: the event is emitted once the device features have been read.
    // Adapters of older devices versions never emit it, so this is a no-op for them.
    protected subscribeModeReplaced(adapter:IncyclistDeviceAdapter) {
        try {
            this.unsubscribeModeReplaced(adapter)  // avoid duplicate subscriptions
            const handler = (info:ModeReplacedInfo) => { this.onModeReplaced(adapter, info) }
            this.modeReplacedHandlers.set(adapter, handler)
            adapter.on('mode-replaced', handler)
        }
        catch (err) {
            this.logError(err,'subscribeModeReplaced')
        }
    }

    protected unsubscribeModeReplaced(adapter:IncyclistDeviceAdapter) {
        try {
            const handler = this.modeReplacedHandlers.get(adapter)
            if (!handler)
                return
            adapter.off('mode-replaced', handler)
            this.modeReplacedHandlers.delete(adapter)
        }
        catch (err) {
            this.logError(err,'unsubscribeModeReplaced')
        }
    }

    /**
     * The adapter replaced the cycling mode (requested mode is not supported by the device).
     * The adapter has already switched, but has no saved settings for the new mode: persist the new mode,
     * which also emits 'mode-changed' on the device configuration
     */
    protected onModeReplaced(adapter:IncyclistDeviceAdapter, info:ModeReplacedInfo) {
        try {
            const {requestedMode,newMode} = info??{}
            if (!newMode)
                return

            const udid = (this.rideAdapters?.find( ai=>ai.adapter===adapter) ?? this.getDeviceConfiguration().getAllAdapters()?.find( ai=>ai.adapter===adapter))?.udid
            this.logEvent({message:'cycling mode replaced', device:adapter.getName(), udid, requestedMode, newMode})
            if (!udid)
                return

            this.getDeviceConfiguration().setMode(udid,newMode)
        }
        catch(err) {
            this.logError(err,'onModeReplaced')
        }
    }


    /**
     * Converts a timestamp of the clock service into the (current) wall-clock time, for logging only
     */
    protected toWallClock(ts:number):string {
        return new Date(Date.now()-(this.now()-ts)).toISOString()
    }

    @Injectable
    protected getDeviceConfiguration() {
        return useDeviceConfiguration()
    }

    @Injectable
    protected getUserSettings() {
        return useUserSettings()
    }

    @Injectable
    protected getDeviceAccess() {        
        return useDeviceAccess()
    }

    @Injectable
    protected getGoogleMaps() {
        return useGoogleMaps()
    }
 
}


export const useDeviceRide = () => new DeviceRideService()



