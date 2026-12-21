import { StravaApi, StravaAppConnection, StravaRoute } from "../../../apps";
import { Route } from "../../base/model/route";
import { RouteInfo } from "../../types";
import { BaseSyncProvider } from "../base/provider";
import { IRouteSyncProvider, RouteSyncSummary } from "../types";
import { GPXParser } from "../../base/parsers/gpx";
import { RouteSyncFactory } from "../factory";
import { sleep } from "../../../utils/sleep";

const PAGE_LIMIT = 50
const SPORTS_FILTER = 'ride'

export class StravaSyncProvider 
        extends BaseSyncProvider<StravaRoute,StravaApi,StravaAppConnection> 
        implements IRouteSyncProvider {

    constructor() {
        super('StravaSync')       
    }


    async loadDetails(route: Route): Promise<Route> {
        try {
            this.logEvent({message:'load route details',  externalApp:this.getApp(),id:route?.description?.id, title:route?.description?.title})

            const id = this.getOriginalId(route)
            if (!id) return route

            const gpxContent = await this.getApi().getRouteAsGPX(id)

            

            if (typeof gpxContent=='string') {
                const applied = await this.addRouteDetails(route,gpxContent)
                if (!applied)
                    return this.skipRouteWithoutPoints(route)

                return route

            }
            else {
                const error = gpxContent.error
                throw new Error( error)
            }
            
        }
        catch(err) {
            this.logError(err,'loadDetails',{externalApp:this.getApp(),id:route?.description?.id, title:route?.description?.title})
            return route   // not decided: the route stays as it is and is checked again next time
        }
        
    }

    protected async loadRoutesFromApi(): Promise<{routes:Array<StravaRoute>,done:boolean,error:boolean}> { 
        const api = this.getApi()      
        let page = 1
        let done = false
        let error = false
        const routes: Array<StravaRoute> = []


        while (!done && !this.stopRequested) {
            try {
                const filters = {sport:this.getSportFilter()}
                const result = await api.getLoggedInAthleteRoutePage({page,per_page:PAGE_LIMIT},filters)
                if ('error' in result) {
                    done = true
                }
                else {
                    routes.push(...result.routes)
                    page++
                    done = result.received===0   // a page can be empty after filtering, while more pages follow
                }

                await sleep(100)

            }
            catch (err){ 
                this.logEvent( {message:'could not load tours', externalApp:this.getApp(), reason:err.message})
                done = true
                error = true
            }

        }
        return {routes,done,error}
    }

    protected async addRouteDetails(route:Route,gpx:string):Promise<boolean> {

        const parser = new GPXParser()
        const parsed = await parser.parseFromString(gpx)
        const points = parsed.details.points

        return await this.applyRoutePoints(route,points)
    }

    protected getSportFilter():string { 
        return SPORTS_FILTER
    }
    protected getRouteSyncSummary(route: StravaRoute): RouteSyncSummary {
        return {
            id: route.id_str??route.id?.toString(),
            lastUpdate: route.updated_at,
            creation: route.created_at
        }
    }


    protected buildRouteInfo(route: StravaRoute): RouteInfo {
        const info:RouteInfo = {
            hasGpx:true,
            hasVideo:false,
            id: 'strava:'+(route.id_str??route.id?.toString()),
            title: route.name,
            elevation: route.elevation_gain,
            distance: route.distance, 
            category: 'external',
            source: 'strava',
            //previewUrl: not available
            tsLastChange: (new Date(route.updated_at)).valueOf()
        }
        return info

        
    }
    protected getApi(): StravaApi {
        return this.getConnection().getApi()
    }
    protected getConnection(): StravaAppConnection {
        return new StravaAppConnection()
    }
}

const factory = new RouteSyncFactory()
factory.add('strava',new StravaSyncProvider())