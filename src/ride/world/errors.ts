/** where the rider is when the error happens */
export type WorldErrorPhase = 'start' | 'ride'

/**
 * Text for the rider. The technical reason (code and detail) goes to the log only.
 *
 * @param code the error code (see `contract.ts` and `orw`)
 * @param detail technical detail, only used to tell a missing file from an unreadable one
 * @param phase `start`: reason shown on the start overlay, `ride`: why a running ride had to end
 * @param streamed the world is read from the internet (not from the disk): a missing part is then a connection problem
 */
export const describeWorldError = (code: string, detail?: string, phase: WorldErrorPhase = 'start', streamed = false): string => {
    if (phase === 'ride')
        return describeRideEnd(code)

    switch (code) {
        case 'format-version':
            return 'This 3D world needs a newer Incyclist version.'
        case 'chunk-failed':
            if (streamed)
                return 'The 3D world could not be loaded. Please check your internet connection and try again.'
            return 'The 3D world for this route is damaged. Please download it again.'
        case 'format':
        case 'hash-mismatch':
            return 'The 3D world for this route is damaged. Please download it again.'
        case 'load-failed':
            return /ENOENT|not found|404/i.test(detail ?? '')
                ? 'The 3D world for this route could not be found. Please update your routes or download it again.'
                : 'The 3D world for this route is damaged. Please download it again.'
        case 'no-webgl2':
        case 'context-lost':
        case 'renderer-error':
            return 'Your computer cannot show 3D worlds.'
        case 'start-timeout':
            return 'The 3D world took too long to load. Please try again.'
        default:
            return 'The 3D world could not be shown. Please try again.'
    }
}

const describeRideEnd = (code: string): string =>
    code === 'chunk-failed'
        ? 'The 3D world cannot be loaded any further. Your ride so far has been saved.'
        : 'Your computer stopped showing the 3D world. Your ride so far has been saved.'

/** one notice per ride, when a part of the world cannot be loaded and the retries go on */
export const WORLD_PART_FAILED_NOTICE = 'Part of the 3D world could not be loaded – retrying.'
/** notice when the view is re-created after the graphics context was lost */
export const WORLD_RELOADING_NOTICE = 'Reloading the 3D world ...'
