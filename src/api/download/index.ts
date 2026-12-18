import {EventEmitter} from "node:events"

export type DownloadProps = {
    i?:string
}
export interface IDownloadSession extends EventEmitter {
    start()
    stop()
}


export interface IDownloadManager {
    createSession(url:string,fileName:string,props?:DownloadProps):IDownloadSession 
    getVideoDir?():string
    /**
     * optional: whether a download is written to a temporary file that replaces the target when it is complete.
     * A download that fails or is stopped then never changes or removes a file that existed before.
     */
    hasPartFile?():boolean
    /** optional: free bytes on the volume that holds `path` (the video dir if omitted); `undefined` if unknown */
    getFreeSpace?(path?:string):Promise<number|undefined>
}