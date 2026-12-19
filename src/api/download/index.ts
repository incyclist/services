import {EventEmitter} from "node:events"

export type DownloadProps = {
    i?:string
}
export interface IDownloadSession extends EventEmitter {
    start()
    stop()
    /** optional: the id the binding knows this download by (e.g. the id of the OS download task) */
    id?:string
}

/**
 * State of the partial file of an interrupted download
 * - `complete`: the download had finished, the file only has to be moved into place
 * - `partial`: the download is incomplete
 * - `missing`: there is no file
 * - `unknown`: the binding can not tell
 */
export type PartState = 'complete'|'partial'|'missing'|'unknown'


export interface IDownloadManager {
    createSession(url:string,fileName:string,props?:DownloadProps):IDownloadSession 
    getVideoDir?():string
    /**
     * Whether a download is written to a temporary file that replaces the target when it is complete.
     * A download that fails or is stopped then never changes or removes a file that existed before.
     */
    hasPartFile?():boolean
    /** optional: whether interrupted downloads can be continued after an app restart (see `restoreSession`) */
    supportsResume?():boolean
    /**
     * optional: reconnects to the (OS) download of an earlier app run.
     * @param sessionId the id the session had (see `IDownloadSession.id`)
     * @param file the path of the target file
     * @returns the session, or `undefined` if that download is not running (any more)
     */
    restoreSession?(sessionId:string, file:string):IDownloadSession|undefined
    /** optional: whether the partial file of the download of `url` to `file` is complete */
    getPartState?(file:string, url:string):Promise<PartState>
    /** optional: removes the partial file of the download to `file` */
    deletePart?(file:string):Promise<void>
    /** optional: free bytes on the volume that holds `path` (the video dir if omitted); `undefined` if unknown */
    getFreeSpace?(path?:string):Promise<number|undefined>
}