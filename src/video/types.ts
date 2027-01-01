export type RLVPlaybackStatus = {
    /** current plabnack rate */
    rate: number
    rateRequested?: number
    tsLastRateRequest?: number

    /** current playback time of mediasource */
    time: number
    timeRequested?: number
    tsLastTimeRequest?: number

    /** position of video playback in the route */
    routeDistance: number   

    /** recording speed */
    speed: number;          

    /** ts of last update*/
    ts: number,
    tsVideoUpdate?: number
    /** ts of the last update in which the video position advanced */
    tsProgress?: number
    tsResume?: number

    lap: number
    lapRequested?: boolean

    isStalled?: boolean    
    tsStalled?: number
}

export type RLVActivityStatus = {
    /** current rider position in the route */
    routeDistance: number

    /** current rider speed */
    speed: number;          
    
    /** ts of last update*/
    ts: number,

    lap: number
}

export type ConversionCpuInfo = {
    cpu?: number,
    user?:number,
    nice?: number,
    sys?: number,
    irq?:number,
    idle?: number,
    ts?:number
}

/**
 * Information about a streaming conversion, reported by the platform when the stream has started
 */
export type ConversionStartInfo = {
    /** MIME type incl. codecs of the stream, e.g. `video/mp4; codecs="avc1.64001F, mp4a.40.2"` -
     *  only provided by platforms supporting audio in conversions (capability `video.convert.audio`) */
    mime?: string
}

export type ConversionInfo = {
    target: number,
    current: number,
    completed: number,
    frames: number,
    timemark?:string,
    cpu?: ConversionCpuInfo
    priority?:number

}
export type VideoSourceType = 'local' | 'remote' | 'converted'

export type ConnectionMeasurement = {
    /** Mbit/s, undefined if it could not be measured */
    speed?: number
    /** what was downloaded to measure it */
    bytes: number
    durationMs?: number
    /** HTTP status: 200 instead of 206 means, that the server ignored which part of the file was requested */
    status?: number
    /** size of the complete file in bytes */
    fileSize?: number
    error?: string
}

export type FreezeMonitorState = {
    /** playback is not paused or stopped, a rate >= 0.1 was requested and no seek is pending */
    expectedPlaying: boolean
    videoTime?: number
    requestedRate?: number
    playerRate?: number
    bufferedAhead?: number
    readyState?: number
    networkState?: number
    /** the window is minimised or covered, undefined if the platform does not know it */
    windowHidden?: boolean
    videoSource?: VideoSourceType
    /** highest playback rate that the video was measured to play with */
    measuredRateMax?: number
    /** speed that the connection of a remote video delivered while the player had to wait for data */
    deliveryRate?: number
    /** time over which this speed was measured */
    deliverySeconds?: number
    /** number of forwards that were skipped as the buffer of a remote video was starving */
    forwardsSuppressed?: number
    /** number of attempts to wake up a player that did not play */
    stallRecoveries?: number
    /** number of stalls which these attempts did not resolve */
    stallRecoveryFailures?: number
    /** number of times the video had to be loaded again */
    reloads?: number
}

export type StallRecovery = {
    /** nudge: stalled while playing, resume: did not continue after a pause */
    kind: 'nudge' | 'resume'
    attempts: number
    tsAttempt: number
    tsStalled: number
    /** video time that the first attempt has requested */
    time: number
    failed?: boolean
}
