/** Codes that tell Video Studio why a request was not (yet) processed */
export type HandoverErrorCode =
    'FOLDER_NOT_REACHABLE' |
    'NO_PERMISSION' |
    'VIDEO_NOT_FOUND' |
    'INVALID_ROUTE' |
    'NOT_LOCAL' |
    'NOT_SAVED' |
    'ROUTE_NOT_FOUND' |
    'RIDE' |
    'UNSUPPORTED_VERSION' |
    'UNKNOWN'

/** Written by Video Studio. It can only ask to import a route or to show one. */
export interface HandoverRequest {
    version: number
    requestId: string
    /** ISO timestamp */
    createdAt: string
    studioVersion?: string
    type: 'install' | 'open'
    routeId: string
    /** full path of the route file (`install` only) */
    xml?: string
}

/** The answer of Incyclist. `waiting` is preliminary: the request stays and is tried again. */
export interface HandoverReceipt {
    version: number
    requestId: string
    status: 'waiting' | 'done' | 'failed'
    reason?: HandoverErrorCode
    /** the route existed already */
    wasUpdate?: boolean
    /** ISO timestamp */
    updatedAt: string
}

/** Tells Video Studio what this version of Incyclist can do. Fields may be added, but never removed or changed. */
export interface HandoverAppInfo {
    /** supported versions of the requests */
    versions: number[]
    appVersion: string
    uiVersion: string
    /** ISO timestamp */
    startedAt: string
    /** path of the file with the list of routes */
    routes: string
    /** routes can be played from `\\server\share\...` */
    networkPaths: boolean
    /** the program that starts Incyclist, if it is known */
    launch?: string
}
