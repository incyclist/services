import type { WorldDescription } from '../../routes/base/api/types'
import type { WorldCommand, WorldLoad } from './contract'
import type { WorldTier } from './orw'

/** what the controller of one world ride needs from its host */
export type WorldControllerProps = {
    world: WorldDescription
    routeId?: string
    routeHash?: string
    /** the tier the rider asked for; `auto`: chosen from the graphics adapter once the view is mounted */
    wantedTier: WorldTier | 'auto'
    qualitySetting?: string
    /** route distance the ride starts at */
    start: number
    /** a circuit that is ridden in laps */
    loop?: boolean
    emit: (cmd: WorldCommand) => void
    /** the start is ready: the scenery is shown */
    onReady: () => void
    onError: (code: string, message?: string) => void
    onWarning: (text: string, data?: any) => void
    /** the view has to be re-created (graphics context lost); the new view reports `mounted` */
    onReload?: () => void
    /** progress of the start (changes of the whole percent only) */
    onProgress?: (load: WorldLoad) => void
    /** how far ahead of the start position the content must be there (m) */
    startAhead?: number
    logEvent: (event: object) => void
    readFile?: (url: string, opts?: { noCache?: boolean }) => Promise<ArrayBuffer>
    now?: () => number
}
