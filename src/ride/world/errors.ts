/**
 * Text for the rider. The technical reason (code and detail) goes to the log only.
 */
export const describeWorldError = (code: string, detail?: string): string => {
    switch (code) {
        case 'format-version':
            return 'This 3D world was made for a newer version of Incyclist. Please update the app.'
        case 'format':
            return 'The data of this 3D world is damaged.'
        case 'hash-mismatch':
            return 'This 3D world does not belong to this route. Please update your routes.'
        case 'load-failed':
            return /ENOENT|not found|404/i.test(detail ?? '')
                ? 'The files of this 3D world were not found. The route may be out of date.'
                : 'The files of this 3D world could not be read.'
        case 'chunk-failed':
            return 'A part of the 3D world could not be loaded. Please check your connection and try again.'
        case 'out-of-coverage':
            return 'You have reached the end of the 3D world.'
        case 'no-webgl2':
            return 'Your computer does not support the 3D graphics that this world needs.'
        case 'context-lost':
            return 'The graphics card stopped the 3D view. Please restart the ride.'
        case 'start-timeout':
            return 'The 3D world did not get ready in time. Your computer may be too slow for it.'
        default:
            return 'The 3D world could not be shown.'
    }
}
