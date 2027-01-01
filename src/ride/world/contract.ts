import type { OrwEnvironment, WorldTier } from './orw/types'

/**
 * Contract between services (what and when) and a front end that renders the world (how and where).
 * Everything is JSON-serialisable except `init.rideLine`, so it also works across a WebView bridge.
 */
export const WORLD_PROTOCOL = 1

/** services -> view */
export type WorldCommand =
    { type: 'init', protocol: number, worldId: string, tier: WorldTier, rideLine: Float32Array, eyeHeight: number,
      environment?: OrwEnvironment, attribution?: Array<string>, routeDistance: number,
      /** a circuit: the end of the ride line runs into its start. All route distances are within the lap (0 <= s < end of the ride line) */
      loop?: boolean,
      /** build of the package: file names stay the same from build to build, so it goes into every address (caches) */
      build?: number } |
    /** load one chunk; `url` is relative to the package root. With `ranges` the chunk is shown only while the playhead is inside one of them */
    { type: 'load', id: string, url: string, offset: [number, number, number], kind: 'near' | 'far', ranges?: Array<[number, number]> } |
    { type: 'free', id: string } |
    /**
     * end of the loaded content: the view stops there and reports `waiting`. In a circuit it can lie beyond the join
     * (up to one lap ahead of the playhead); without `routeDistance` nothing is missing on the whole lap
     */
    { type: 'limit', routeDistance?: number } |
    { type: 'seek', routeDistance: number } |
    /** m/s */
    { type: 'speed', speed: number } |
    { type: 'pause', paused: boolean } |
    /** the scenery is only shown once services says so (nothing pops up while it is built) */
    { type: 'visible', visible: boolean }

/** view -> services */
export type WorldEvent =
    /** `gpu`: name of the graphics adapter; services chooses the tier from it before the view is initialised */
    { type: 'mounted', gpu?: string } |
    /** `gpu`: name of the graphics adapter as the browser reports it (to tell software rendering from a real GPU) */
    { type: 'initialized', gpu?: string } |
    /** `bytes` includes the textures the chunk pulled in */
    /** the files of a chunk (chunk and textures) are here; the chunk is not yet prepared for drawing */
    { type: 'fetched', id: string, bytes: number } |
    /** first frame with the scenery visible: includes the upload of the textures and geometry to the GPU */
    { type: 'firstFrame', ms: number } |
    { type: 'loaded', id: string, bytes: number, ms: number, readMs?: number, textureMs?: number, parseMs?: number } |
    { type: 'failed', id: string, error: string } |
    { type: 'freed', id: string } |
    { type: 'playback', routeDistance: number, speed: number, ts?: number } |
    { type: 'waiting', routeDistance: number } |
    { type: 'resumed', routeDistance: number, waitingMs: number } |
    { type: 'error', code: string /* e.g. 'renderer-error', 'no-webgl2', 'context-lost' */, message?: string } |
    /** every 10 s; hitches are frames > 50 ms, stalls > 100 ms (while the scenery is shown and the ride runs); `withChunk` ones follow a chunk that was just added */
    { type: 'stats', fpsAvg: number, frameP95Ms: number, memMB: number, drawCalls?: number, triangles?: number,
      pixelRatio?: number, fpsLimit?: number, frames?: number, stepDowns?: number, antialias?: boolean, canvas?: string,
      hitches?: number, stalls?: number, worstFrameMs?: number, hitchesWithChunk?: number } |
    /** once per second: live numbers for the stats display */
    { type: 'hud', fps: number, tier: string, pixelRatio: number, canvas: string, drawCalls: number, triangles: number, chunks: number,
      hitches: number, stalls: number, worstMs: number, hitchesWithChunk: number, routeDistance: number }

/** what the host (web-ui) needs to show the world of the current ride */
export type WorldViewProps = {
    id: string
    build: number
    formatVersion: string
    /** root of the package: the host reads chunk and texture bytes from here */
    baseUrl: string
    tier: WorldTier
    attribution?: Array<string>
    /** show live fps, tier and stutter numbers on the view (user setting `preferences.world.stats`, for testing) */
    showStats?: boolean
    /** changes when the host has to re-create the view (graphics context lost) */
    viewKey?: number
    /** set when the world cannot be shown; the host shows it instead of the view */
    error?: { code: string, message?: string }
}

/** what the start overlay shows while the world is made ready */
export type WorldLoad = {
    /** `loading`: getting the files, `preparing`: decoding and building the scenery */
    phase: 'loading' | 'preparing'
    /** 0..100, per phase, never goes backwards */
    percent: number
    /** preparing takes long */
    slow: boolean
}
