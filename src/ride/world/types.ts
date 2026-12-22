import type { WorldTier } from "../../routes/base/api/types"

/** ORW format versions this build can read (0.x versions are not compatible with each other) */
export const SUPPORTED_WORLD_FORMAT_VERSIONS = ['0.1']

/** What the host (web-ui) needs to show the world of the current ride */
export type WorldViewProps = {
    id: string
    build: number
    formatVersion: string
    baseUrl: string
    tier: WorldTier
    eyeHeight?: number
    attribution?: Array<string>
    /** set when the world cannot be shown; the host shows it instead of the view */
    error?: { code: string, message?: string }
}

/** Events the host reports back to the service */
export type WorldViewEvent = 'Loaded' | 'Error' | 'Playback' | 'Waiting' | 'Ready'

export type WorldPlayback = { routeDistance: number, speed: number, ts?: number }

/** Commands the service sends to the view */
export type WorldCommand =
    { type: 'seek', routeDistance: number } |
    { type: 'speed', speed: number } |
    { type: 'pause', paused: boolean }

