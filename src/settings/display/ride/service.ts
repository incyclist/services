import { getBindings } from "../../../api";
import { Injectable, Singleton } from "../../../base/decorators";
import { IncyclistService } from "../../../base/service";
import { Observer } from "../../../base/types";
import { useRideViewRestriction } from "../../../ride/view-restriction/service";
import { IObserver } from "../../../types";
import { UserSettingsService, useUserSettings } from "../../service";
import { worldsEnabled } from "../../../ride/world/enabled";
import { RideSettingsDisplayProps, TRideView, TRideViewOption, TVideoOption, TWorldQuality, TWorldQualityProps } from "./types";

// English-only for now - no i18n system exists yet. Resolving a reason code to display text is
// a WHAT decision (what to tell the user), so it belongs here in services, not in mobile/web-ui.
const UNAVAILABLE_MESSAGES: Record<string,string> = {
    'need.playservices': 'Install Google Play Services to use this view',
}
const DEFAULT_UNAVAILABLE_MESSAGE = 'This view is currently unavailable on your device'
const SIMULATION_MESSAGE = 'Not available in simulated rides'
const WORLD_QUALITY_KEY = 'preferences.world.quality'
// no tier names for the rider: the options say what they are good for
const WORLD_QUALITY_OPTIONS: TWorldQualityProps['options'] = [
    { value: 'auto', label: 'Automatic (recommended)' },
    { value: 'high', label: 'Best looking' },
    { value: 'mid', label: 'Balanced' },
    { value: 'low', label: 'Smoothest' }
]

@Singleton
export class RideSettingsDisplayService extends IncyclistService {

    protected observer:Observer;
    protected isRide?:boolean


    constructor() {
        super('GearSettings')
    }

    open(isRide:boolean=false):IObserver {
        if (this.observer)
            this.close()
        
        this.observer =  new Observer()
        this.isRide = isRide
        return this.observer
    }

    close() {
        this.observer.stop()
        delete this.isRide
        delete this.observer
    }


    getDisplayProps():RideSettingsDisplayProps {
        const restriction = this.getRideViewRestriction().getActiveRestriction()

        const props:RideSettingsDisplayProps = {
            // while restricted, the Map is what is in effect - the saved preference stays untouched
            rideView: restriction ? 'map' : this.getRideView(),
            rideViewOptions:  this.getRideViewOptions(),
            ...this.getVideoOptions()
        }
        if (worldsEnabled())
            props.worldQuality = { value: this.getWorldQuality(), options: WORLD_QUALITY_OPTIONS }
        if (restriction) {
            const view = restriction.preferredView === 'sat' ? 'Satellite View' : 'Street View'
            props.rideViewHelp = { label: `How to get ${view}` }
        }
        return props
    }

    /**
     * Stores the ride view selected by the rider and announces it with a `ride-view-selected`
     * event, so that a ride in progress can switch to it.
     */
    setRideView(rideView:TRideView) {
        try {
            this.getUserSettings().set('preferences.rideView',rideView)       
            this.emit('ride-view-selected',rideView)
        }
        catch(err) {
            this.logError(err,'setRideView')
        }

    }

    setVideoAudioEnabled(enabled:boolean) {
        try {
            this.getUserSettings().set('preferences.video.sound',enabled)           

        }
        catch(err) {
            this.logError(err,'setVideoAudioEnabled')
        }
    }

    getWorldQuality():TWorldQuality {
        const value = this.getUserSettings().get(WORLD_QUALITY_KEY,'auto')
        return WORLD_QUALITY_OPTIONS.some(o => o.value === value) ? value as TWorldQuality : 'auto'
    }

    /** takes effect with the next ride: the quality is not changed while a world is shown */
    setWorldQuality(value:TWorldQuality) {
        try {
            if (!WORLD_QUALITY_OPTIONS.some(o => o.value === value))
                return
            this.getUserSettings().set(WORLD_QUALITY_KEY,value)
            this.emitChanged()
        }
        catch(err) {
            this.logError(err,'setWorldQuality')
        }
    }

    protected getVideoOptions():{showVideo?:boolean, videoOptions?: TVideoOption} {
        
        const enableAudio = this.getUserSettings().getValue('preferences.video.sound',false)           
        return {showVideo:true,videoOptions:{enableAudio}}    
        
    }

    protected emitChanged() {
        if (this.observer)
            this.observer.emit('changed', this.getDisplayProps())
    }


    getRideView():TRideView {
        const rideView = this.getUserSettings().get('preferences.rideView','sv')

        const availability = this.getBindings().mapAvailability?.isAvailable(rideView)
        if (availability?.status === 'unavailable' || availability?.status === 'not-supported')
            return 'map'

        return rideView

    }

    getRideViewOptions():Map<TRideView,TRideViewOption> {
        const map:Map<TRideView,TRideViewOption> = new Map()

        this.addRideViewOption(map,'sv','Street View')
        map.set('map',{label:'Map'})
        this.addRideViewOption(map,'sat','Satellite View')

        return map
    }

    protected addRideViewOption(map:Map<TRideView,TRideViewOption>, key:TRideView, label:string) {
        const availability = this.getBindings().mapAvailability?.isAvailable(key)

        if (availability?.status === 'not-supported')
            return

        if (availability?.status === 'unavailable') {
            const message = UNAVAILABLE_MESSAGES[availability.messageKey??''] ?? DEFAULT_UNAVAILABLE_MESSAGE
            map.set(key,{label, disabled:true, message})
            return
        }

        if (this.getRideViewRestriction().getActiveRestriction()) {
            map.set(key,{label, disabled:true, message:SIMULATION_MESSAGE, reason:'simulation'})
            return
        }

        map.set(key,{label})
    }

    protected isAndroid() {
        return this.getBindings().appInfo?.getOS()?.platform==='android'
    }
    protected isIOS() {
        return this.getBindings().appInfo?.getOS()?.platform==='ios'
    }

    /* istanbul ignore next */
    @Injectable
    protected getRideViewRestriction() {
        return useRideViewRestriction()
    }

    /* istanbul ignore next */
    @Injectable
    protected getUserSettings(): UserSettingsService {
        return useUserSettings()
    }


    /* istanbul ignore next */
    @Injectable
    protected getBindings() {
        return getBindings()
    }

}

export const useRideSettingsDisplay = ()=> new RideSettingsDisplayService()