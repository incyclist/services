import { EventLogger } from 'gd-eventlog';
import { JSONObject, parseTime } from '../../../utils';
import { RouteApiDetail } from '../api/types';
import { RouteInfo, RoutePoint, VideoMapping } from '../types';
import { validateRoute } from '../utils';
import { fixAnomalies } from '../utils/points';
import { EnhancedRoutePoint, GPXParser } from './gpx';
import { CutInfo } from './types';
import { XMLParser, XmlParserContext } from './xml';
import { GeometryParser } from './geometry';

export interface  IncyclistParserContext  extends XmlParserContext {
    mapping?: Array<VideoMapping>
}

/**
 * Parser for Incyclist XML route format. Extends XMLParser to handle Incyclist-specific
 * features including GPS track loading from companion GPX files, video timing adjustments,
 * elevation corrections, and route cut processing. Supports both GPX and GeoJSON geometry sources.
 */
export class IncyclistXMLParser extends XMLParser{
    static readonly SCHEME = 'gpx-import'

    constructor() {
        super();
        this.logger = new EventLogger('IncyclistParser')
    }


    protected async buildInfo(context: IncyclistParserContext): Promise<RouteInfo> {
        const info = await super.buildInfo(context)

        // this format always loads its points from a companion GPX/GeoJSON file, so the point
        // data comes out of the GPX pipeline even though the container is an XML descriptor
        info.pointsSource = 'gpx'
        return info
    }

    protected async loadDescription(context: IncyclistParserContext): Promise<void> {
        await super.loadDescription(context)

        const title = context.data['title']
        if (title) {

            if (typeof title==='string') {
                context.route.title = title
            }
            else if (typeof title==='object') {
                 const language = Object.keys(title)[0]
                 context.route.title = title[language]
             }

        }
    }

    protected async loadPoints(context: IncyclistParserContext): Promise<void> {
        const {data,fileInfo,route} = context

        const gpxFile = {...fileInfo}


        const xmlBase = fileInfo.base  // 'Stellenbosch.xml'
        const fileName = data['gpx-file-path'] ?? xmlBase.replace('.xml', '.gpx')


        if (fileName.startsWith('file')||fileName.startsWith('/')||fileName.startsWith('\\')||fileName.startsWith('.')) {
            gpxFile.type = 'file'
            gpxFile.filename = fileName
        }
        else if (fileName.startsWith('http')) {
            gpxFile.type = 'url'
            gpxFile.url = fileName
        }
        else if (fileInfo.type==='url') {
                gpxFile.url = gpxFile.url.replace(xmlBase,fileName)
        }
        else {
            // fileInfo.filename/dir may still be percent-encoded even though fileInfo.base is not
            // (e.g. an Android content:// URI - see mobile/src/bindings/path - decodes only the
            // final path segment in path.parse()). A literal `.replace(xmlBase, fileName)` then
            // silently no-ops whenever the control file's name has characters that get
            // percent-encoded (a space being the common case), leaving gpxFile pointed at the XML
            // container itself instead of the companion GPX file. Rebuilding from dir+delimiter
            // instead of substring-replacing the old name sidesteps the encoding mismatch.
            const encodedFileName = fileInfo.delimiter === '%2F' ? encodeURIComponent(fileName) : fileName
            gpxFile.filename = `${fileInfo.dir}${fileInfo.delimiter}${encodedFileName}`
        }

        try {

            let points;
            let duration;

            try {
                if (data['framerate'] && data['end-frame']) {
                    duration = Number(data['end-frame'])/Number(data['framerate']);
                }
                else if (data['duration']) {
                    duration = Number(data['duration']);
                }
            }
            catch { /* intentionally empty */}

            if (fileName.toLowerCase().endsWith('.json')) {
                gpxFile.ext = 'json'
                // we have a GEO JSON file
                const geo = await new GeometryParser().import(gpxFile)
                points  = [...geo.details.points]
                context.mapping = geo.details.mapping
            }
            else {
                const gpx = await new GPXParser({addTime:true,duration}).import(gpxFile)
                points = [...gpx.details.points]
            }


            if (context.data['autoCorrect']) {
                const gpx = await new GPXParser({addTime:true, keepZero:true,duration}).import(gpxFile)
                const points = [...gpx.details.points]

                const {fixed,time,error} = fixAnomalies(points)
                this.logger.logEvent({message: 'gpx file autocorrect',cntFixed:fixed,duration:time, error:error?.message})

                if (error) {
                    route.points = gpx.details.points
                }
                else {
                    route.points = points
                }

                route.points = route.points.filter( p=>p.distance!==0)
                route.points.forEach( (p,idx)=> { p.cnt=idx })
                validateRoute(route)
            }
            else {
                route.points = points

            }

        }
        catch(err) {
            if (!data['gpx-file-path'])
                throw new Error('<gpx-file-path> missing in XML', { cause: err })
            throw err
        }

    }

    /** A cut that cannot be applied is left out: the route is still usable, the video may drift there */
    protected logSkippedCut(route:RouteApiDetail, reason:string, time?:string):void {
        this.logger.logEvent({message:'route cut skipped', route:route.title, reason, cutTime:time})
    }

    /**
     * Processes route cuts (segments to remove from video playback).
     * Adjusts route distances and video mappings to account for cut sections.
     * @param data The parsed XML data containing cut information
     * @param route The route to process cuts for
     */
    protected processCuts(data:JSONObject,route:RouteApiDetail):void {
        const cuts = data['cuts']
        cuts?.forEach( cut => {
            const timeStr = cut['time']
            if (!timeStr) {
                this.logSkippedCut(route, 'cut without time')
                return
            }
            const time = parseTime(timeStr)
            const cutInfo:CutInfo = {time, startFrame:cut['start-frame'], endFrame:cut['end-frame']}

            const mappings = route.video.mappings
            const points = route.points
            if (!mappings || !points)
                return;

            const mappingAtCutIdx = mappings.findIndex( p => p.time===cutInfo.time)
            // a cut is corrected using the mapping at its time and the one before it
            if (mappingAtCutIdx<1) {
                this.logSkippedCut(route, mappingAtCutIdx<0 ? 'no video mapping at cut time' : 'no video mapping before cut', timeStr)
                return
            }
            const mappingAtCut = mappings[mappingAtCutIdx]
            const mappingBeforeCut = mappings[mappingAtCutIdx-1]

            // find nearest point in points based on route.routeDistance and mappings.distance
            const distanceToCut = points.map( (p,index)=> {
                const distance = Math.abs(p.routeDistance-mappingAtCut.distance)
                return {index,distance}
            }).sort( (a,b) => a.distance-b.distance)

            const pointAtCut = points[distanceToCut[0].index]
            const pointBeforeCut = points[distanceToCut[0].index-1]
            if (!pointBeforeCut) {
                this.logSkippedCut(route, 'no route point before cut', timeStr)
                return
            }

            const v = mappingAtCut.videoSpeed/3.6
            const t = mappingAtCut.time-mappingBeforeCut.time
            const distanceAtCutStart = pointAtCut.routeDistance-v*t
            const offset = distanceAtCutStart-pointBeforeCut.routeDistance

            pointAtCut.routeDistance-=offset
            pointAtCut.distance-=offset
            pointAtCut.isCut = true
            points.forEach( (p,idx) => {
                if (idx>distanceToCut[0].index) {
                    p.routeDistance-=offset
                }
            })


            mappingBeforeCut.videoSpeed = mappingAtCut.videoSpeed
            mappings.forEach( (m,idx) => {
                if (idx>=mappingAtCutIdx) {
                    m.distance-=Math.round(offset)
                }
            })


        })

        route.distance = route.points.at(-1).routeDistance

    }


    protected async parseVideo(context: IncyclistParserContext): Promise<void> {

        await super.parseVideo(context)

        const {data,route,mapping} = context

        // we already got the mapping from geometry
        if (mapping) {
            route.video.mappings = mapping

        }
        else {
            const points = route.points as Array<EnhancedRoutePoint>

            route.video.mappings =  points.map( (p,idx) => {
                const time = p.time

                let videoSpeed;
                if (idx!==points.length-1) {
                        videoSpeed = (points[idx+1].routeDistance-p.routeDistance)/(points[idx+1].time-p.time)*3.6;
                }
                else {
                    videoSpeed = points[idx-1].videoSpeed
                }

                const distance = Math.round(p.routeDistance);
                const frame = Math.round(p.time*route.video.framerate);

                delete p.time;

                return {time,videoSpeed,distance,frame};
            })

        }



        if (data['cuts']) {
            this.processCuts(data,route)
        }

        if (data['elevation-shift']) {
            const applied = this.processElevationShift( Number(data['elevation-shift']) ,route.points)
            if (applied)
                route.elevationShifted = true
        }



    }

    /**
     * Shifts elevation values along the route by a specified number of points.
     * Used to correct elevation timing misalignment in video playback.
     * @param elevationShift The number of points to shift elevation data
     * @param points The route points to apply the shift to
     * @returns true if the shift was actually applied
     */
    protected processElevationShift(elevationShift:number,points:RoutePoint[]):boolean {


        if (!elevationShift ||!points || points.length<2 || points.length<elevationShift)
            return false;

        const cuts = points.filter( p => p.isCut) || []
        const lastPoints = []
        cuts.forEach(cut => {
            lastPoints.push( points[cut.cnt-1])
        })
        lastPoints.push(points.at(-1))

        let idx = 0;
        lastPoints.forEach( lp => {

            const lastIdx = lp.cnt;
            const lastSlope = lp.slope
            let lastElevation = lp.elevation
            while (idx+elevationShift<=lastIdx) {
                points[idx].elevation = points[idx+elevationShift].elevation
                points[idx].slope = points[idx+elevationShift].slope
                points[idx].elevationGain = points[idx+elevationShift].elevationGain
                idx++
            }
            while(idx<=lastIdx) {
                points[idx].elevation = lastElevation+lastSlope*points[idx].distance/100;
                points[idx].elevationGain += (points[idx].elevation-lastElevation)
                lastElevation = points[idx].elevation
                idx++
            }
        })

        return true;
    }

}
