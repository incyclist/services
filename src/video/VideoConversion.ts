import { getBindings } from "../api";
import { Injectable } from "../base/decorators";
import { IncyclistService } from "../base/service";
import { Observer } from "../base/types";
import { Route } from "../routes/base/model/route";
import { ConversionInfo, ConversionStartInfo } from "./types";

export class VideoConversion extends IncyclistService {
    protected observer: Observer
    protected conversion: any
    protected url: string
    protected startPos: number
    protected route: Route
    protected isStarted: boolean

    constructor(url: string, route?:Route) {
        super('VideoConversion')
        this.url = url
        this.observer = new Observer()
        this.startPos = 0
        this.route = route
        this.isStarted = false
        
    }

    getObserver() {
        return this.observer
    }

    /** @returns the url of the video file that is converted */
    getUrl():string {
        return this.url
    }

    setStartPos(pos:number) {
        this.startPos = pos
    }


    async convert( props?) {
        const video = this.getVideoBindings()

        this.logEvent( {message:'start video conversion', url:this.url})


        try {
            // the audio track is included whenever the platform can stream it, so the sound can be switched on during the ride
            const audio = this.isAudioSupported() ? { audio:true } : {}
            const p = props??{}
            this.conversion = await video.convertOnline(this.url,{ progressInterval: 1,...audio,...p})
            this.conversion.on('started', this.onConvertStart.bind(this) );
            this.conversion.on('progress', this.onConvertProgress.bind(this));
            this.conversion.once('error', this.onConvertError.bind(this));
        }
        catch (err) {
            // the platform can reject with a plain string (e.g. 'file not found: ...'), not only with an Error
            const {message,stack} = this.getErrorInfo(err)
            this.logEvent ( {message: 'error',fn:'convert', url:this.url, error:message, stack})
            this.observer.emit('convert-error',message )
        }
        
    }

    protected getErrorInfo(err:unknown):{message:string, stack?:string} {
        if (typeof err==='string')
            return {message:err}
        if (err instanceof Error)
            return {message:err.message, stack:err.stack}

        if (typeof err==='object' && err!==null) {
            const {message,stack} = err as {message?:unknown, stack?:unknown}
            if (typeof message==='string')
                return {message, stack: typeof stack==='string' ? stack : undefined}
        }
        return {message:'unknown error'}
    }

    async getNextSegment() {

        if (this.isStarted) {
            const next = await this.conversion.next()
            return next
        }
        else {
            return new Promise( done => {
                this.conversion.once('started',()=>{
                    this.conversion.next()
                        .then( done)
                })

            })
        }
    }

    async stop() {
 
        if (this.conversion)
            await this.conversion.stop()        
        delete this.conversion
        this.isStarted = false
    }

    // the start info (e.g. the stream's MIME type) is passed on, so the player can set up its
    // MediaSource for the tracks the stream actually contains
    protected onConvertStart(info?:ConversionStartInfo) {
        // set before emitting: listeners request the first segment synchronously, and getNextSegment()
        // would otherwise wait for a 'started' event that has already been fired
        this.isStarted = true
        this.observer.emit('convert-start', info)
    }

    protected onConvertProgress (info:ConversionInfo) {

        // convert time format hh:mm:ss[.mmm] into XXXXs
        const parseTime = (str: string):number => {
            if (!str || typeof str !== 'string') return undefined

            const clean = str.trim()
            const parts = clean.split(':')
            let seconds: number
            if (parts.length === 3) {
                const [h, m, s] = parts
                seconds = Number(h) * 3600 + Number(m) * 60 + Number.parseFloat(s)
            } else if (parts.length === 2) {
                const [m, s] = parts
                seconds = Number(m) * 60 + Number.parseFloat(s)
            } else {
                seconds = Number.parseFloat(clean)
            }
            if (Number.isNaN(seconds)) return undefined

            return Math.round(seconds)
        }

        const mapping = this.route.details.video?.mappings
        const frames = mapping?.length>0 ? Math.max( ...mapping.map(m=>m.frame))  : 0
        const framerate = this.route.details?.video?.framerate
        const time =  framerate ? Math.round(info.frames/framerate) : parseTime(info.timemark);
        const pct = (frames && !Number.isNaN(frames)) ? Math.floor(info.frames/frames *100) : undefined
        const cpu = this.getCpuStats(info)
        
        if (frames||time) {
            this.observer.emit('convert-progress',pct, info.frames, time)
            this.logEvent({message:'video conversion progress',pct,frames:{converted:info.frames, total: frames},time, ffmpegTime:info.timemark, cpu})
        }
        
    }

    protected getCpuStats(info:ConversionInfo) {
        let cpu={};
        if (info.cpu) {
            cpu = {
            cpu: info.cpu.cpu.toFixed(1),
            usr: info.cpu.user.toFixed(1),
            nice: info.cpu.nice.toFixed(1),
            sys: info.cpu.sys.toFixed(1),
            irq: info.cpu.irq.toFixed(1),
            idle: info.cpu.idle.toFixed(1),
            priority: info.priority
            }  
        }

        return cpu
    }

    protected onConvertError (err:Error) {
        this.stop().catch( stopErr=>{ this.logError(stopErr,'onConvertError') })
        this.logEvent ( {message: 'video conversion error', url:this.url, error:err.message, stack:err.stack})
        this.observer.emit('convert-error',err.message)
    }


    /**
     * Indicates whether the platform can include the audio track in converted (streamed) videos
     */
    isAudioSupported():boolean {
        try {
            return this.getVideoBindings()?.isConvertAudioSupported?.() ?? false
        }
        catch {
            return false
        }
    }

    @Injectable
    protected getVideoBindings() {
        return getBindings().video
    }


}