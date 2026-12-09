import { FileInfo, getBindings } from "../../../../api";
import { getFileName } from "../../../../utils";
import clone from "../../../../utils/clone";
import { RouteApiDetail } from "../../api/types";
import { DISTANCE_PROGRAM, PgmfFile, RlvCourseInfo, RlvFile, SLOPE_PROGRAM } from "../../model/tacx";
import { RouteInfo, RoutePoint, VideoMapping } from "../../types";
import { getRouteHash, validateRoute } from "../../utils/route";
import { PGMFFileReader } from "./pgmf";
import { RLVFileReader } from "./rlv";
import { TacxFileReader } from "./TacxReader";

import type { Parser, ParseResult } from "../types";
import { buildVideoUrl, fixIncorrectFileInfo, replaceExtension } from "../utils";
import { EventLogger } from "gd-eventlog";
import { Injectable } from "../../../../base/decorators";
import { useContainerPaths } from "../../../../fileaccess/container/service";

/**
 * Context object used internally during Tacx file parsing.
 *
 * Holds references to file information, parsed data from both RLV and PGMF files,
 * and the resulting route details.
 */
export interface TacxParserContext {
    /** File information for the RLV file */
    rlvFile: FileInfo
    /** File information for the PGMF file */
    pgmfFile: FileInfo
    /** Parsed route details (populated during parsing) */
    route?: RouteApiDetail
    /** Parsed RLV file data (route profile and video information) */
    rlvData?: RlvFile
    /** Parsed PGMF file data (slope program and distance) */
    pgmfData?: PgmfFile
}

/**
 * Parser for Tacx training files (RLV/PGMF format).
 *
 * Handles parsing of Tacx route files which consist of two complementary files:
 * - RLV file: Contains route profile, video mapping, and course information
 * - PGMF file: Contains slope program and distance information
 *
 * The parser extracts route data including elevation profile, video information,
 * video-to-route synchronization mappings, and segment information.
 */
export class TacxParser implements Parser<ArrayBuffer,RouteApiDetail> {

    protected logger = new EventLogger('TacxParser')

    /**
     * Imports and parses a Tacx route file.
     *
     * @param file - File information for the RLV or PGMF file to parse
     * @param _data - Optional pre-loaded file data as ArrayBuffer
     * @returns Parsed route data and route details
     * @throws Error if files don't contain required slope or distance information
     */
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async import(file: FileInfo, _data?: ArrayBuffer): Promise<ParseResult<RouteApiDetail>> {
        const context = this.buildContext(file)
        
        await this.parseRlv(context)
        await this.parsePgmf(context)

        return this.buildResult(context)
    }

    /**
     * Loads raw file data and converts it to an ArrayBuffer.
     *
     * @param info - File information including filename and location
     * @param _data - Unused parameter (for Parser interface compatibility)
     * @returns File data as ArrayBuffer
     * @throws Error if file cannot be opened or read
     */
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async getData(info: FileInfo, _data?: ArrayBuffer): Promise<ArrayBuffer> {
        const loader = this.getBindings().loader
        info.encoding = 'binary'

        const onError = ()=> {
            throw new Error(`Could not open file: ${getFileName(info)}` )
        }


        try {
            const res = await loader.open(useContainerPaths().rebaseFileOnRead(info,'getData'))
            if (res.error) {
                this.logger.logEvent({message:'[Parser] getData error', error:res.error})
                onError()
            }

            const buf = Buffer.isBuffer(res.data) ? res.data : Buffer.from(res.data as string, 'binary')
            const data: ArrayBuffer = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer

            return data
        }
        catch (err:any) {
            this.logger.logEvent({message:'[Parser] getData error', error:err.message})

            onError()
        }
    }

    /**
     * Checks if the provided data is a valid Tacx file format.
     *
     * @param data - File data to validate
     * @returns True if data is a valid Tacx file format, false otherwise
     */
    supportsContent(data: ArrayBuffer): boolean {
        return TacxFileReader.isValid(data)
    }

    /**
     * Checks if the parser supports the given file extension.
     *
     * @param extension - File extension to check (case-insensitive)
     * @returns True if extension is 'rlv' or 'pgmf', false otherwise
     */
    supportsExtension(extension: string): boolean {
        return (extension.toLowerCase() === 'pgmf' || extension.toLowerCase() === 'rlv');
    }

    /**
     * Returns the primary file extension for Tacx route files.
     *
     * @returns Primary extension: 'rlv'
     */
    getPrimaryExtension(): string {
        return 'rlv'
    }
    /**
     * Returns companion file extensions required for parsing.
     *
     * Tacx routes require both RLV and PGMF files; this returns the companion
     * extensions beyond the primary RLV file.
     *
     * @returns Array of companion extensions: ['pgmf']
     */
    getCompanionExtensions(): string[]    {
        return ['pgmf']
    }


    protected buildContext(file: FileInfo): TacxParserContext {

        fixIncorrectFileInfo(file)

        if (file.ext === 'rlv') {
            return { rlvFile: file, pgmfFile: this.buildCompanionFile(file, 'rlv', 'pgmf') }
        }
        else if (file.ext === 'pgmf') {
            return { rlvFile: this.buildCompanionFile(file, 'pgmf', 'rlv'), pgmfFile: file }
        }
        else {
            throw new Error(`Unsupported file type ${file.ext}`)
        }
    }

    


    /** The other file of the RLV/PGMF pair: same location and name, different extension */
    protected buildCompanionFile(file: FileInfo, from: string, to: string): FileInfo {
        const companion = clone(file)
        companion.ext = to
        companion.base = replaceExtension(file.base, from, to)
        companion.filename = replaceExtension(file.filename, from, to)
        companion.url = replaceExtension(file.url, from, to)
        return companion
    }

    protected async parseRlv(context: TacxParserContext): Promise<void> {
        const data = await this.getData(context.rlvFile)

        const reader = new RLVFileReader()
        context.rlvData = reader.parse(data)
    }

    protected async parsePgmf(context: TacxParserContext): Promise<void> {
        const data = await this.getData(context.pgmfFile)

        const reader = new PGMFFileReader()
        context.pgmfData = reader.parse(data)        
    }

    protected getCountryPrefix(title?:string):string|undefined {
        if (!title)
            return

        if (title.match(/^[A-z]{2}[-_].*/g)) {
            return title.substring(0,2)
        }
    }

    protected buildVideoUrl(filePath: string): string {
        return buildVideoUrl(filePath)
    }


    protected async buildResult(context: TacxParserContext): Promise<ParseResult<RouteApiDetail>> { 

        if (!context.rlvData || !context.pgmfData) {
            throw new Error(`Could not parse ${context.pgmfFile.name} or ${context.rlvFile.name}`)
        }

        if (context.pgmfData.generalInfo?.wattSlopePulse!==SLOPE_PROGRAM) {
            throw new Error(`File does not contain slope information`)
        }
        if (context.pgmfData.generalInfo?.timeDist!==DISTANCE_PROGRAM) {
            throw new Error(`File does not contain distance information`)
        }


        const data: RouteInfo = this.buildGeneralInfo(context);
        await this.buildVideoFileInfo(context, data); 
        this.buildTrackInfo(context, data);
        this.buildSegments(context.rlvData.courseInfo,data)       

        const {title,originalName,localizedTitle,country,distance,elevation,points,videoUrl, videoFormat} =data

        const route:RouteApiDetail = { id:title, title,originalName,localizedTitle,country,distance,elevation,
                                       points, gpxDisabled:true,
                                       video: {url:videoUrl,file:videoUrl,format:videoFormat,mappings:[],framerate:25,selectableSegments:undefined} }

        const routeHash = getRouteHash(route)
        route.id = data.id = routeHash
        route.routeHash = data.routeHash = routeHash
        context.route = route        

        validateRoute(route)

        this.addVideoInformation(context,data)
        
        return {
            data,
            details: route
        }
    }
    

    protected buildGeneralInfo(context: TacxParserContext) {
        const data: RouteInfo = {
            hasGpx: false,
            hasVideo: context.rlvData !== undefined,
            isLoop: false,
            category: 'Imported',
            isLocal: true,
            isDemo: false,
            requiresDownload: false,
            tsImported: Date.now(),
            originalName: context.pgmfData?.generalInfo?.courseName,
            title: context.pgmfData?.generalInfo?.courseName
        };

        const countryPrefix = this.getCountryPrefix(data.title);
        if (countryPrefix) {
            data.title = data.title.substring(3);
            data.country = countryPrefix.toUpperCase();
            data.localizedTitle = { en: data.title };
        }
        return data;
    }

    protected buildTrackInfo(context: TacxParserContext, data: RouteInfo):RoutePoint[] {
        const points:RoutePoint[] = [];
        let distance = 0;
        let elevation = context.pgmfData.generalInfo?.altitudeStart;

        let pElevation = elevation;
        let pDistance = distance;
        let totalElevation = 0;

        context.pgmfData.program.forEach(p => {
            distance += p.durationDistance;
            const slope = p.slope;
            const gain = slope * p.durationDistance / 100;
            elevation += gain;
            if (gain > 0)
                totalElevation += gain;


            points.push({ routeDistance: pDistance, elevation: pElevation, slope, lat:undefined, lng:undefined });
            pElevation = elevation;
            pDistance = distance;
        });

        const minElevation = Math.min(...points.map(p=>p.elevation))
        if (minElevation < 0) {
            points.forEach(p=>{
                p.elevation -= minElevation;
            })
        }

        data.elevation = totalElevation;
        data.distance = distance;
        data.points = points

        return points
    }

    /** The video is next to the PGMF file: replaces the file name at the end of its uri */
    protected buildMobileVideoUrl(pgmfFile: FileInfo, videoName: string): string {
        const { filename, base } = pgmfFile
        // the name is percent-encoded in Android content uris, but not in file uris
        const encode = (name: string) => filename.startsWith('content://') ? encodeURIComponent(name) : name

        return `${filename.slice(0, -encode(base).length)}${encode(videoName)}`
    }

    protected async buildVideoFileInfo(context: TacxParserContext, data: RouteInfo ):Promise<void> {
        const fileName = context.rlvData.rlvInfo.videoFile
        if (!fileName) 
            return

        const {path,fs} = this.getBindings()

        const file = path.parse(fileName) as Partial<FileInfo>
        data.videoFormat = file.ext.split('.').pop().toLowerCase();

        if (this.isMobile()) {
            fixIncorrectFileInfo(file);
            data.videoUrl = this.buildMobileVideoUrl(context.pgmfFile, file.base)
            return;
        }



        const winFile = file.name.split('\\');
        const uxFile = file.name.split('/');

        let name;
        if (winFile.length > 1) {
            name = fileName.split('\\').pop();
        }
        else if (uxFile.length > 1) {
            name = fileName.split('/').pop();
        }
        else {
            name = `${file.base}`;

        }

        data.videoUrl = this.buildVideoUrl(fileName)
        const exists = await fs.existsFile(fileName)
        if (!exists) {
            let fallbackPath = path.join(context.pgmfFile.dir, name)
            // Restore leading ./ if it was normalized away by path.join
            if (context.pgmfFile.dir.startsWith('./') && !fallbackPath.startsWith('.')) {
                fallbackPath = './' + fallbackPath
            }
            data.videoUrl = this.buildVideoUrl(fallbackPath)
        }
        
        

    }

    protected buildSegments(courseInfo:RlvCourseInfo, data: RouteInfo) { 
        if (!courseInfo)
            return;

        data.segments = []
        courseInfo.forEach( s => {
            data.segments.push({
                name: s.segmentName,
                start: Math.round(s.start),
                end: Math.round(s.end)
            })
            
        })
    }

    protected addVideoInformation(context: TacxParserContext,data: RouteInfo) {
        
    
        const route = context.route;

        if (!route)
            return

        const framerate = context.rlvData.rlvInfo.framerate
        
        const mappings:VideoMapping[] = []
        let speed = 0;
        let time = 0;
        let distance =0
        let frame = 0

        context.rlvData?.mapping.forEach( (m,idx) => {
            if (idx===0) {
                
                speed = m.distancePerFrame*framerate
                mappings.push({
                    time,
                    videoSpeed:speed*3.6,
                    distance: 0,
                    frame: 0
                })

                distance += (m.distancePerFrame*m.frameNumber)
                time += m.frameNumber/framerate
            }
            else {
                const frames = m.frameNumber-frame
                const t = frames/framerate
                const s = speed*t

                distance += s;
                time += t
                
                if (frames>1) {
                    mappings.push({
                        time, 
                        videoSpeed:speed*3.6,  
                        distance:Math.round(distance), 
                        frame:m.frameNumber
                    })
                }

            }

            speed = m.distancePerFrame*framerate
            frame = m.frameNumber

            
        })

        route.video = {
            file:data.videoUrl,
            format: data.videoFormat,
            url:data.videoUrl,
            framerate,
            mappings,
            selectableSegments:data.segments
        }



    }


    protected isMobile():boolean {
        return this.getBindings().appInfo?.getChannel()==='mobile'
    }

    @Injectable
    protected getBindings() {
        return getBindings()
    }
}