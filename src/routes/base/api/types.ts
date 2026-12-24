import type { WorldTier } from "../../../ride/world/orw/types"
export type { WorldTier }
import { LocalizedText } from "../../../i18n"
import { LatLng } from "../../../utils/geo"
import { DaumEpp, RouteBase, RouteCategory, RouteInfoText, RoutePoint, RouteProvider, RouteSegment, RouteType, VideoDescription } from "../types"

export type RouteDescriptionQuery = {
    category?: string
    categories?: Array<string>
    type:RouteType
}

export interface RouteApiDescription extends RouteBase {
    routeId?: string;   
    hash?: string;
    routeHash?: string;
    title: string;
    private?: boolean;
    country?: string;
    distance?: number;
    elevation?: number
    points?: { id: string};
    version?:number;
    category?: RouteCategory
    provider?: RouteProvider
    video?: VideoDescription   
    /** the route can be ridden in a 3D world (the details carry the `world` block) */
    hasWorld?: boolean
    hasGpx?: boolean
    /** app version that is needed to ride the world */
    minVersion?: string
    /** build of the world: goes up when only the content of the world has changed (`version` stays) */
    build?: number
    world?: WorldDescription
    type?: RouteType,
    localizedTitle?:LocalizedText,
    previewUrl?:string,
    downloadUrl?:string,
    requiresDownload?:boolean,
    isDeleted?:boolean
    selectableSegments?: Array<RouteSegment>
    apiServer?:string

    
}

export type LegacyRouteGpxRepoDescription = {
    id: string;   
    hash?: string; 
    routeHash?: string; 
    title: string; //
    private?: boolean;
    distance?: number;
    elevation?: number
    author?: { id:string} 
    points?: { id: string}; 
    __v:number;
    category?: RouteCategory 
}


/** App-facing summary of a virtual world package (the package's own index stays in the package) */
export type WorldDescription = {
    format: 'orw'
    formatVersion: string
    id: string
    build: number
    /** root of the package, ends with '/'. `http(s)://` or `file://` */
    baseUrl: string
    coverage?: { from: number, to: number }
    tiers: Partial<Record<WorldTier, { bytes?: number, downloadUrl?: string, downloadBytes?: number }>>
    attribution?: Array<string>
}

export type RouteApiDetail = {
    id: string;   
    originalName?:string;
    routeId?: string; 
    hash?: string;
    routeHash?: string;
    title: string;
    private?: boolean;
    country?: string;
    distance?: number;
    elevation?: number
    points?: Array<RoutePoint> 
    requiresDownload?: boolean
    downloadUrl?:string
    downloadType?: string
    gpxDisabled?: boolean
    /**
     * True when the Incyclist-XML import applied an author-specified `elevation-shift` (a fixed
     * correction for video/GPS timing misalignment in that specific recording). Unrelated to the
     * route-smoothing feature's own algorithm, but a route whose elevation timing was already
     * hand-corrected this way is not offered smoothing - see isSmoothingEligible().
     */
    elevationShifted?: boolean
    version?:string;
    category?: RouteCategory
    provider?: RouteProvider
    video?: VideoDescription   
    world?: WorldDescription
    epp?:DaumEpp
    infoTexts?:Array<RouteInfoText>
    localizedTitle?:LocalizedText|string
    previewUrl?:string
    previewUrlLocal?:string
    description?:LocalizedText
    next?:string
    
    // deprecated
    selectableSegments?: Array<RouteSegment> 
}    


export interface IIncyclistRoutesApi  {
    getRouteDescriptions(query:RouteDescriptionQuery, throws:boolean): Promise<Array<RouteApiDescription>>
    getRouteDetails( routeId: string): Promise<RouteApiDetail> 
    getRoutePreview( routeId: string): Promise<string>
    getCountry?(query:LatLng|Array<LatLng>):Promise<string|undefined>
    reload():Promise<void>
    setSource?(source:string):void
}