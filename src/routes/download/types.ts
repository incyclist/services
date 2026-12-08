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
