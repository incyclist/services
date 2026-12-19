import { IDownloadSession } from "../../api/download";
import {  PromiseObserver } from "../../base/types/observer";

export class DownloadObserver extends PromiseObserver<void> {
    protected session:IDownloadSession
    emit(event,...args) {
        super.emit(event,...args)
    }
    setSession(session:IDownloadSession) {
        this.session = session
    }

    stop() {
        super.stop()
        if (this.session)
            this.session.stop()
        
    }

}

/** logs whether the video file of a downloaded route has been deleted or kept */
export type DeleteVideoLog = (event:{ message:string, route?:string, path:string, reason?:string }) => void

/** A route video download that has been started and not finished yet. It is persisted, to recover it after an app restart. */
export type ActiveDownload = {
    routeId: string
    /** version of the route when the download was started */
    version?: number
    /** name of the target file, relative to the video folder (the path of the folder can change, e.g. on iOS) */
    file: string
    /** the remote URL the download was started with */
    url: string
    /** epoch ms */
    started: number
    /** the id the download binding knows the download by, if it has one */
    sessionId?: string
}

/**
 * Result of the request to start the download of a recovered route
 * - `started`: the download of the route has been taken up
 * - `missing`: the route does not exist (any more)
 * - `later`: the route is not ready yet, the record is kept for the next start
 */
export type RecoveryStart = 'started'|'missing'|'later'
