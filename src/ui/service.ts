import { ConsoleAdapter, EventLogger } from "gd-eventlog";
import { getBindings, IncyclistBindings } from "../api";
import { Injectable, Singleton } from "../base/decorators";
import { IncyclistService } from "../base/service";
import { useUserSettings } from "../settings";
import { IncyclistPlatform } from "./types";
import { v4 as generateUUID } from 'uuid';
import { SerialPortProvider } from 'incyclist-devices';
import { useDeviceAccess } from "../devices/access";
import { useDeviceConfiguration } from "../devices/configuration";
import { useDevicePairing } from "../devices/pairing";
import { initPairingVisitTracker, usePairingVisitTracker } from "../devices/page/base/visit-log-factory";
import { useFreeRideService, useRouteHandover, useRouteList } from "../routes";
import { useWorkoutList } from "../workouts";
import { useActiveRides, useActivityList } from "../activities";
import { IMessageQueueBinding } from "../api/mq";
import { OnlineStateMonitoringService, useOnlineStatusMonitoring } from "../monitoring";
import { AppFeatures, Interfaces, useAppState, useFeatureToggleSync } from "../appstate";
import { IncyclistPageService } from "../base/pages";
import { waitNextTick } from "../utils";
import { sleep } from "../utils/sleep";
import { isMobileApp } from "../utils/platform";
import { useLocalLinkClient } from "../link/client/service";
import { useClock } from "../clock";

const BACKGROUND_PAUSE_TIMEOUT_MS = 300000

// Cap how long onAppExit's device/interface teardown may take before we give up
// waiting on it - a slow or hung BLE disconnect must not be able to prevent the
// app from quitting. Enforced here (not by each caller) so every platform
// (desktop, mobile) gets the same guarantee without its own timeout handling.
const APP_EXIT_TIMEOUT_MS = 5000

@Singleton
export class UserInterfaceServcie extends IncyclistService {

    public bindings: IncyclistBindings
    protected platform!: IncyclistPlatform
    protected version!: string
    protected isTerminating: boolean 
    protected isTerminated: boolean 
    protected queuedMessages: Array< {topic:string, payload:object} > = []
    protected iv!: NodeJS.Timeout
    protected heartbeatIv!: NodeJS.Timeout
    protected appFeatures!: AppFeatures
    protected appState: 'Inactive'|'Active'|'Background'|'Stopped' = 'Inactive'
    protected backgroundTimer: NodeJS.Timeout | undefined
    protected backgroundPausedByService: boolean = false
    // Guards onAppLaunch() against re-running on a JS runtime that is already launched - e.g. a
    // mobile root remount (Activity destroyed/recreated without a process restart) calls it
    // again from App.tsx's mount effect. Without this, a remount double-connects MQ, sends a
    // second session/start message, and re-increments launch stats. Reset by onAppExit(),
    // alongside isTerminated/isTerminating, so a real relaunch after exit still works.
    protected isLaunched: boolean = false
    // Set while a launch is running: isLaunched only becomes true at its end, so it cannot stop a
    // second call that arrives in the meantime.
    protected launchPromise: Promise<void> | undefined


    constructor() {
        super('Incyclist')

        this.bindings = this.getBindings()
        this.isTerminating = false
        this.isTerminated = false
         
    }

    @Injectable
    getBindings( ):IncyclistBindings {
        return getBindings()

    }

    setBindings( bindings: IncyclistBindings) {
        this.bindings = { ...this.bindings, 
            ...bindings
        }
    }

    async onAppLaunch(platform:IncyclistPlatform, version:string, appFeatures?:AppFeatures) {
        if (this.isLaunched) {
            this.logEvent({message:'onAppLaunch skipped', reason:'already-launched'})
            return
        }

        if (this.launchPromise !== undefined) {
            this.logEvent({message:'onAppLaunch skipped', reason:'launch-in-progress'})
            return this.launchPromise
        }

        this.launchPromise = this.launch(platform, version, appFeatures)
        try {
            await this.launchPromise
        }
        finally {
            this.launchPromise = undefined
        }
    }

    protected async launch(platform:IncyclistPlatform, version:string, appFeatures?:AppFeatures):Promise<void> {
        this.isTerminated = false;
        this.isTerminating = false;

        try {
            this.platform = platform
            this.version = version
            if (appFeatures) {
                this.getAppState().setAppFeatures(appFeatures)                
            }

            this.appFeatures = appFeatures
            await this.initUserSettings()
            await this.bindings.secret?.init()

            this.initUser()
            this.initLogging()
            this.logEvent( {message:'App mounted', channel:platform });
            this.initClock()

            this.createUserStats()
            // after createUserStats(): that is where a fresh install is marked as new
            this.initPairingVisits()
            await this.initDeviceServices()


//                // trigger data preload, so that UI pages will start faster
                this.preloadData().catch( err=>{ this.logError(err,'onAppLaunch') })
            //}

            // after MQ has been initialized
            this.onSessionStart()
            this.appState = 'Active'
            this.isLaunched = true

        }
        catch(err) {
            this.logError(err,'onAppLaunch')
        }

    }

    async onAppExit() {

        if (this.isTerminated)
            return;
        try {
            if (!this.isTerminating) {
                this.isTerminating = true
                this.logEvent({message:'onAppExit called'})

                this.stopHeartbeatWorker()
                this.getRouteHandover().stop()
                this.sendAppExitMessage()
                this.closePairingVisitOnExit()
                IncyclistPageService.closePage()

                // Device/interface teardown (BLE disconnect etc.) can take an unbounded amount
                // of time (observed: from tens of ms up to several seconds, occasionally more,
                // depending on how far a connection attempt had progressed). Cap the wait so a
                // slow/hung disconnect can never prevent the app from exiting - enforced here so
                // every caller (desktop, mobile) gets the guarantee for free.
                const cleanup = async () => {
                    await waitNextTick()
                    await useDevicePairing().exit()
                    await useDeviceAccess().terminate()
                }
                await Promise.race([ cleanup(), sleep(APP_EXIT_TIMEOUT_MS) ])

                this.appState = 'Stopped'

                this.logEvent({message:'onAppExit finished'})
                this.isTerminated = true
                this.isLaunched = false

                return true

            }
            return false

        }
        catch(err) {
            this.logError(err,'onAppExit')
            return true;
        }

    }

    async onAppPause() {
        if (this.isTerminated  || this.isTerminating)
            return

        try {
            this.appState = 'Background'
            this.logEvent({message:'onAppPause called'})

            this.stopHeartbeatWorker()
            this.onPairingVisitBackground()

            // Suspended immediately rather than with the teardown below: the interfaces' own
            // background discovery is of no use while the app is not in the foreground, and
            // unlike the teardown it costs nothing to reverse if the user comes straight back.
            useDeviceAccess().pauseBackgroundActivity()
                .catch( (err)=> { this.logError(err,'onAppPause:pauseBackgroundActivity') })
            useLocalLinkClient().onBackground()

            this.backgroundTimer = setTimeout(()=> {
                // Cleared here too, not just in onAppResume(): once this fires, the handle is
                // stale (already fired), but stays truthy - left set, the next onAppResume()
                // would see it as "still pending, cleared before firing" and wrongly skip
                // resume(), leaving devices/MQ disconnected after pause() just ran.
                this.backgroundTimer = undefined
                this.backgroundPausedByService = true
                this.pause().catch( (err)=> { this.logError(err,'onAppPause:pause') })
            },BACKGROUND_PAUSE_TIMEOUT_MS)
        }
        catch(err) {
            this.logError(err,'onAppPause')
        }        
        return true;
    }

    async onAppResume() {

        if (this.isTerminated) {
            await this.onAppLaunch( this.platform, this.version, this.appFeatures)            
            return;
            
        }
        this.isTerminated = false;
        this.isTerminating = false;

        try {
            let resumeRequired = true
            // resume within timeout
            if (this.backgroundTimer) {
                clearTimeout(this.backgroundTimer)
                this.backgroundTimer = undefined
                resumeRequired = false
            }
            this.logEvent({message:'onAppResume called'})
            this.onPairingVisitForeground()

            this.startHeartbeatWorker()
            this.backgroundPausedByService = false
            this.appState = 'Active'

            useDeviceAccess().resumeBackgroundActivity()
                .catch( (err)=> { this.logError(err,'onAppResume:resumeBackgroundActivity') })
            useLocalLinkClient().onForeground()

            if (resumeRequired) {
                this.resume().catch( (err)=> { this.logError(err,'onAppResume:resume') })
            }
        }
        catch(err) {
            this.logError(err,'onAppPause')
        }        
        return true;
    }

    protected onSessionStart() {
        try {
            this.startQueueWorker();
            this.startHeartbeatWorker()

            let sent = false

            const user = this.getUserSettings().getValue('user',{})
            const id = this.getUserSettings().getValue('uuid',undefined)

            // subscribe before publishing the session-start trigger, so that we don't miss
            // a near-immediate push from the backend in response to it
            this.getFeatureToggleSync().start(id)

            const {username,weight,ftp,gender} = user
            const topic = `incyclist/session/${this.session}/start`
            const os = this.getBindings().appInfo?.getOS()?.platform
            const payload = {
                user: {name:username,weight,ftp,gender,id},
                channel: this.platform,
                os,
                version: this.version,
                started: new Date().toISOString()
            }

            
            if (isMobileApp(this.getBindings()?.appInfo)|| this.isOnline()) {
                sent = this.sendMessage(topic,payload)
            }

            if (!sent) {
                this.queueMessage(topic,payload)

            }

        }
        catch ( err) {
            this.logError(err,'onSessionStart')
        }
    }

    protected async pause() {
        // Each step is guarded separately: a failure in one must not skip the others, as
        // that would silently leave device interfaces scanning and the message queue connected.
        this.logEvent({message:'pause started'})

        try {
            await IncyclistPageService.pausePage()
        }
        catch(err) {
            this.logError(err,'pause:pausePage')
        }

        try {
            await useDeviceAccess().disconnect()
        }
        catch(err) {
            this.logError(err,'pause:disconnect')
        }

        try {
            if (this.getMessageQueue().disconnect)
                this.getMessageQueue().disconnect()
        }
        catch(err) {
            this.logError(err,'pause:mqDisconnect')
        }

        this.logEvent({message:'pause finished'})
    }

    protected async resume() {
        // Guarded per step for the same reason as pause(): one failing step must not
        // leave the app half-resumed.
        this.logEvent({message:'resume started'})

        try {
            if (this.getMessageQueue().connect)
                this.getMessageQueue().connect().catch( err=>{ this.logError(err,'resume:mqConnect') })
        }
        catch(err) {
            this.logError(err,'resume:mqConnect')
        }

        try {
            await useDeviceAccess().connect()
        }
        catch(err) {
            this.logError(err,'resume:connect')
        }

        try {
            await IncyclistPageService.resumePage()
        }
        catch(err) {
            this.logError(err,'resume:resumePage')
        }

        this.logEvent({message:'resume finished'})
    }

    protected startHeartbeatWorker() {
        if (this.heartbeatIv)
            return

        // send heartbeat once a minute
        this.heartbeatIv = setInterval( this.sendHeartbeat.bind(this), 60*1000)

    }

    protected stopHeartbeatWorker() {
        if (!this.heartbeatIv)
            return

        clearInterval(this.heartbeatIv)
        delete this.heartbeatIv
    }

    protected sendHeartbeat() {
        try {
            const user = this.getUserSettings().getValue('user',{})
            const id = this.getUserSettings().getValue('uuid',undefined)
            const {username,weight,ftp,gender} = user
            const topic = `incyclist/session/${this.session}/heartbeat`
            const payload = {
                user: {name:username,weight,ftp,gender,id},
                platform: this.platform,
                os: this.getBindings().appInfo?.getOS()?.platform,
                version: this.version,
            }

            
            this.sendMessage(topic,payload)                

        }
        catch {
            /* ignore */
        }


    }

    protected sendAppExitMessage() {
        if (!this.isOnline()) {
            return;
        }

        this.logEvent({message:'sending app exit message'})

        const topic = `incyclist/session/${this.session}/app-exit`
        this.sendMessage(topic,{})                
    }

    protected startQueueWorker():void {
        if (this.iv)
            return

        this.iv = setInterval( this.resendQueue.bind(this), 1000)
    }

    protected stopQueueWorker():void {
        if (!this.iv)
            return

        clearInterval(this.iv)
        this.iv = undefined
    }

    protected resendQueue():void {
        try {
            if (!this.iv || !this.isOnline() || this.queuedMessages.length===0) {
                return
            }

            const failed: Array< {topic:string, payload:object} > = []
            while (this.queuedMessages.length>0) {
                const {topic,payload} = this.queuedMessages.pop()
                const success = this.sendMessage(topic,payload)
                if (!success) {
                    failed.push( {topic,payload})
                }
            }

            this.queuedMessages.push( ...failed)
        }
        catch  { // ignore
            }
    }

    protected isOnline( ) {
        return this.getOnlineStatusMonitoring().onlineStatus

    }

    protected sendMessage(topic:string, payload:object) {
        const mq = this.getMessageQueue();

        if (!mq?.enabled())
            return

        try {
            mq.publish(topic, payload)
            return true
        }
        catch  {
            return false
        }

    }

    protected queueMessage(topic:string, payload:object) { 
        this.queuedMessages.push({topic,payload})
    }

    



    protected async initUserSettings() {
        if (!this.bindings.settings) {
            throw new Error('Missing binding: settings (IUserSettingsBinding)')
        }
        const us = this.getUserSettings()
        us.setBinding(this.bindings.settings)

        
        await us.init()        
    }

    protected initUser() {
        let uuid = this.getUserSettings().get('uuid',null);

        if (uuid === null || uuid === 'undefined' || uuid === 'reset') {
            uuid = generateUUID();
            this.getUserSettings().set('uuid', uuid);
        }
    }

    /**
     * Starts the clock service, so that its time base is the app launch (and it is not created by the first ride).
     * Must run after the logging was initialized, so that its init message is logged.
     */
    protected initClock() {
        try {
            useClock()
        }
        catch(err) {
            this.logError(err,'initClock')
        }
    }

    protected initLogging() {
        this.logger = new EventLogger('Incyclist')

        try {
            const appInfo =  this.getBindings().appInfo
            const settings = this.getUserSettings()
            const {createAdapter} = this.getBindings().logging

            const mode = settings.getValue('mode','production');
            const adapter = createAdapter({mode})

            const LOG_BLACKLIST = [ 'user','auth','cacheDir','baseDir','pageDir','appDir']
            EventLogger.setGlobalConfig('lazyLoading',true)
            EventLogger.setKeyBlackList( LOG_BLACKLIST);
            

            if (adapter) {
                EventLogger.registerAdapter(adapter);
                if (mode==='development' && adapter===null) {
                    EventLogger.registerAdapter( new ConsoleAdapter( {depth:1}))   
                }
                
            }


            const globals ={
                version:this.version,
                appVersion: appInfo.getAppVersion(),
                uuid:this.getUserSettings().get('uuid',undefined),
                session: this.session,
                'app-channel': this.platform
            }
            this.logger.logEvent( {message:'setting globals',...globals})
            this.logger.setGlobal(globals);
        }
        catch(err) {
            this.logError(err,'initLogging')
        }
  
    }    

    protected get session():string {
        return this.getBindings().appInfo.session
    }

    protected get uuid():string {
        return this.getUserSettings().get('uuid',null)
    }

    protected isSupported( ifName: Interfaces) {
        return this.appFeatures?.interfaces==='*' || this.appFeatures?.interfaces?.includes(ifName)
    }

    async initDeviceServices() {
        try {
            const deviceConfiguration = useDeviceConfiguration()
            const deviceAccess = useDeviceAccess();

            const {serial: serialFactory,ant,ble,wifi} = this.getBindings()

            let serial, tcpip
            
            if (this.isSupported('serial') ) {
                serial = serialFactory.getSerialBinding('serial')
                SerialPortProvider.getInstance().setBinding('serial',serial)
            }

            if (this.isSupported('tcpip') ) {
                tcpip =  serialFactory.getSerialBinding('tcpip')
                SerialPortProvider.getInstance().setBinding('tcpip',tcpip)
            }

            await deviceConfiguration.init()

            deviceAccess.setDefaultInterfaceProperties({scanTimeout:30000})

            const configureInterface = (i,b) => {
                
                if (this.isSupported(i) ) {
                    this.configureInterface(i,b)
                }

            }

            configureInterface('ant',ant)           
            configureInterface('serial',serial)
            configureInterface('tcpip',tcpip)
            configureInterface('ble',ble)
            configureInterface('wifi',wifi)

            deviceAccess.connect().catch( err=>{ this.logError(err, 'initDeviceServices') });

        }
        catch(err) {
          this.logError(err, 'initDeviceServices')
        }
      
    } 
    

    async preloadData() {
        try {
            const routes = useRouteList()
            const freeRide = useFreeRideService()
            const workouts = useWorkoutList()
            const activities = useActivityList()

            // Constructing ActiveRidesService registers its routeList 'opened'/'closed' listeners
            // (see its constructor) - without this, that only happened once a ride was first
            // started in the process, so the route list's "N live" pill never populated if opened
            // before any ride had run.
            useActiveRides()

            const promises = [
                routes.preload().wait().then( ()=> this.getRouteHandover().init()),
                freeRide.init(),
                workouts.preload().wait(),
                activities.preload().wait()
            ]

            await Promise.all(promises)
            
        }
        catch (err) {
            this.logError(err,'preloadData')
        }
    }


    configureInterface(ifName:string, binding:any) {
        const deviceAccess = useDeviceAccess();
        const deviceConfiguration = useDeviceConfiguration()
    
        if(!binding) {
            deviceAccess.disableInterface(ifName).catch( err=>{ this.logError(err,'configureInterface') })
            return;
        }


        const settings = deviceConfiguration.getInterfaceSettings(ifName)

        if (!settings)
            return

        deviceAccess.initInterface(ifName,binding,{enabled:settings.enabled})

        const {enabled , port, protocol} = settings

        if (settings.enabled) {
            const portNo = ifName==='tcpip' ? Number(port) : undefined
            
            deviceAccess.enableInterface(ifName,binding,{protocol,port:portNo,enabled}).catch( err=>{ this.logError(err,'configureInterface') })
        }
        else
            deviceAccess.disableInterface(ifName).catch( err=>{ this.logError(err,'configureInterface') })
    }

    protected createUserStats() {

        const settings = this.getUserSettings()
      
        const stats = settings.get('stats', {});

        if (stats.firstLaunch === undefined) {
            stats.firstLaunch = new Date().toISOString()
            const recovered = settings.get('recovered',undefined);
            if (recovered) {

                const created = settings.get('created',undefined);
                let recoveredStr, createdStr;
                try {
                    recoveredStr = recovered ? new Date(recovered).toISOString() : undefined
                    createdStr = created ? new Date(created).toISOString() : undefined
                } catch { // ignore
            }

                this.logEvent({ message: 'recovered user', recovered: recoveredStr, created: createdStr })
            }
            else {
                settings.markAsNew()
                this.onNewUser()
                this.logEvent({ message: 'new user', preferences:settings.get('preferences',undefined)})
            }
        }
        else {
            this.logEvent({ message: 'app stats', stats })
        }
        stats.prevLaunch = new Date().toISOString()
        stats.launches = (stats.launches || 0) + 1;

        
        settings.set('stats', stats);
    
    }    

    protected onNewUser() {
        // nothing to do right now
    }

    protected initPairingVisits() {
        try {
            const isNewUser = this.getUserSettings().isNewUser() ?? false
            initPairingVisitTracker(this.platform).onAppLaunch(isNewUser)
        }
        catch(err) {
            this.logError(err,'initPairingVisits')
        }
    }

    protected closePairingVisitOnExit() {
        try {
            const canStartRide = useDevicePairing().getState()?.canStartRide ?? false
            usePairingVisitTracker().onAppExit(canStartRide)
        }
        catch(err) {
            this.logError(err,'closePairingVisitOnExit')
        }
    }

    protected onPairingVisitBackground() {
        try {
            const canStartRide = useDevicePairing().getState()?.canStartRide
            usePairingVisitTracker().onBackground({canStartRide})
        }
        catch(err) {
            this.logError(err,'onPairingVisitBackground')
        }
    }

    protected onPairingVisitForeground() {
        try {
            usePairingVisitTracker().onForeground()
        }
        catch(err) {
            this.logError(err,'onPairingVisitForeground')
        }
    }


    @Injectable
    protected getRouteHandover() {
        return useRouteHandover()
    }

    @Injectable
    protected getMessageQueue ():IMessageQueueBinding {
        return getBindings().mq
    }

    @Injectable
    protected getUserSettings() {
        return useUserSettings()
    }

    @Injectable
    protected getOnlineStatusMonitoring ():OnlineStateMonitoringService {
        return useOnlineStatusMonitoring()
    }

    @Injectable
    protected getAppState() {
        return useAppState()
    }

    @Injectable
    protected getFeatureToggleSync() {
        return useFeatureToggleSync()
    }




}

export const useIncyclist = ()=> new UserInterfaceServcie()