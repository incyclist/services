import { GpxDisplayService } from "./GpxDisplayService";

export class FollowRouteDisplayService extends GpxDisplayService {
    
    getLogProps(): object {

        const route = this.route
        const settings  = this.startSettings
        const rideView = this.getRideView()
        const bikeProps = this.getBikeLogProps()
        const smoothingLevel = this.getRouteList().getAppliedSmoothingLevel()

        const props =  {
            mode:'follow route',
            rideView,
            route: route.description.title,
            start: settings.startPos,
            realityFactor: `${settings.realityFactor}%`,
            smoothingLevel,
            showPrev: settings.showPrev,
            finishAtEndOfLoop: settings.loopOverwrite,
            ...this.getMapsLogProps(),
            ...bikeProps
        }
        
        return props
    }

    protected savePosition(startPos?:number) {

        
        try {
            const { lapDistance  } = this.position??{}
            const routeId = this.route?.description?.id
            if (routeId && lapDistance!==undefined) {
                this.getUserSettings().set(`routeSelection.followRoute.prevSetting.${routeId}.startPos`,startPos??lapDistance)
            }

        }
        /* istanbul ignore catch */
        catch (err) {
            this.logEvent({ message: 'error', fn: 'savePosition()', position: this.position, error:err.message, stack:err.stack })
        }

    }




    
}