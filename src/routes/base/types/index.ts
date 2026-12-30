import { LocalizedText } from "../../../i18n";
import { LatLng } from "../../../utils/geo";

export type RouteType = 'gpx' | 'video';
export type RouteCategory = 'Imported' | 'Free' | 'Demo' | 'personal' | 'alternatives' | 'selected' | 'external' ;
export type RouteState = 'prepared' | 'loading' | 'loaded' | 'error';

export type RouteProvider = {
    name: string;
    url: string;
    logo: string;
};

export type VideoMapping = {
    videoSpeed: number
    time: number
    frame?: number
    distance: number
    fps?: number
}

export type RouteInfoText = {
    distance: number
    localizedText:LocalizedText
    text: string 
}

export type VideoDescription = {
    file: string;
    url: string;
    framerate: number;
    width?: number;
    height?: number;
    segments?;
    informations?;
    mappings: Array<VideoMapping>;
    format: string;
    selectableSegments: Array<RouteSegment>
    next?:string
};

export type DaumEppProgramEntry = {
    elevation:number,
    x?: number,
    distance:number
}

export type DaumEpp = {
    header:string
    version:number
    time:number
    name:string,
    description: string
    programType: number
    min:number,
    max:number,
    cnt:number,
    sampleRate:number,
    validFor:number  // //BITs: 1: bike, 2: lyps, 4: run
    elevationStart: number,
    powerLimit: number
    hrmLimit: number,
    speedLimit:number
    programData: Array<DaumEppProgramEntry>
    minElevation?:number,
    maxElevation?:number,
}


export interface RoutePoint extends LatLng {
    time?:number,       // time since start 
    segment?:string,
    cnt?: number,
    heading?: number,
    routeDistance: number;
    elevation: number;
    elevationGain?:number
    slope?: number;
    distance?:number
    videoSpeed?:number,
    videoTime?:number
    isCut?:boolean
};

export interface VideoRoutePoint extends RoutePoint {
    videoSpeed: number;
    videoTime: number;
}

export type RouteSegment = {
    start:number;    
    end:number;
    name:string;
};

export interface RouteBase  {
    id?: string;   
    title?: string;
}


export interface    RouteInfo extends RouteBase{
    localizedTitle?: LocalizedText
    country?: string;
    isLoop?:boolean;
    distance?: number;
    elevation?: number;    
    category?: RouteCategory
    provider?: RouteProvider
    routeHash?:string,
    isLocal?:boolean;
    hasGpx?: boolean;
    /**
     * Where the route's points originally came from. Optional: absence means "unknown",
     * which is the case for every route imported before this field existed.
     */
    pointsSource?: 'gpx'|'strava'|'embedded';
    hasVideo?: boolean;
    /** the route can be ridden in a modelled 3D world (details carry the `world` block) */
    hasWorld?: boolean;
    /** build of the world the stored details belong to */
    build?: number;
    isDemo?: boolean;
    requiresDownload?: boolean;
    videoFormat?: string;   
    videoUrl?:string;
    originalVideoUrl?:string;
    downloadUrl?:string,
    previewUrl?:string;
    /**
     * Original, external location of the preview image, kept while a private copy is still
     * pending (or could not be made). Never set on platforms without the fileAccess binding.
     */
    previewSource?:string;
    points?: Array<RoutePoint>,
    segments?:Array<RouteSegment>,
    tsImported?: number,
    tsLastChange?:number,
    tsLastStart?: number,
    tsReleased?:number,
    next?:string,
    legacyId?:string,
    isDownloaded?:boolean
    isDeleted?:boolean
    originalName?:string
    version?:number,
    source?:string,
    apiServer?:string,
    isLoopVerified?:boolean
    sourceTreeUri?: string
    /**
     * Created on this device from the catalog of a paired computer; the details arrive lazily when
     * the route is first opened, ridden or copied.
     */
    linkShared?: boolean
    /**
     * The `linkId`s of the paired computers whose catalog offers this route's video. Written by the
     * route sharing sync into the description (never by the user, never derived from the API), so
     * the list can tell where a route's video can come from without loading its details.
     * Absent or empty: no computer offers it.
     */
    linkSources?: string[]
}


export interface AppStatus {
    isOnline?: boolean;
}

