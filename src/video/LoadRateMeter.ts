/** the rate is measured over this time */
const WINDOW_MS = 5000
/** shorter measurements are not reliable enough to report a rate */
const MIN_MEASURED_MS = 4000
/** with more buffer than this, the player may pause loading on its own - that says nothing about the source */
const BUFFER_LOW_S = 10
/** a position change beyond this (on top of the fastest playback) is a seek */
const MAX_PLAYBACK_RATE = 4
const TOLERANCE_S = 2

type Sample = { ts:number, position:number, bufferedAhead:number }
type Interval = { ts:number, duration:number, loaded:number }

/**
 * Measures how fast a video is loaded from its source (network or disk), in seconds of video per second.
 * A value below the playback rate means that loading cannot keep up with the playback.
 */
export class LoadRateMeter {

    protected last?: Sample
    protected intervals: Array<Interval> = []

    /**
     * @param bufferedAhead - seconds of video buffered beyond the playback position
     * @param position - playback position in seconds, if known
     */
    update(bufferedAhead?:number, position?:number):void {
        if (typeof bufferedAhead!=='number' || Number.isNaN(bufferedAhead))
            return

        const sample = { ts:Date.now(), bufferedAhead, position: position??this.last?.position??0 }
        const last = this.last
        this.last = sample
        if (!last)
            return

        const duration = sample.ts-last.ts
        const moved = sample.position-last.position
        const loaded = sample.position+sample.bufferedAhead - (last.position+last.bufferedAhead)

        // after a seek, the buffer of a different part of the video is reported
        if (moved<-TOLERANCE_S || moved>duration/1000*MAX_PLAYBACK_RATE+TOLERANCE_S || loaded<-TOLERANCE_S) {
            this.intervals = []
            return
        }

        if (last.bufferedAhead<BUFFER_LOW_S)
            this.intervals.push({ ts:sample.ts, duration, loaded })
        this.prune()
    }

    /** the player does not load on purpose (buffer full or video complete): there is no rate to be measured */
    reset():void {
        delete this.last
        this.intervals = []
    }

    /** seconds of video loaded per second, undefined if it could not be measured */
    getRate():number|undefined {
        if (!this.last)
            return undefined
        this.prune()

        // no report since the last one means that nothing has arrived
        const pending = this.last.bufferedAhead<BUFFER_LOW_S ? Date.now()-this.last.ts : 0
        const duration = this.intervals.reduce( (sum,i)=>sum+i.duration, pending)
        if (duration<MIN_MEASURED_MS)
            return undefined

        const loaded = this.intervals.reduce( (sum,i)=>sum+i.loaded, 0)
        return Math.round(Math.max(0,loaded)/duration*1000*100)/100
    }

    protected prune():void {
        const oldest = Date.now()-WINDOW_MS
        this.intervals = this.intervals.filter( i=>i.ts>oldest)
    }
}
