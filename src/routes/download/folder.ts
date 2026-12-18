import { getBindings } from '../../api'
import { useUserSettings } from '../../settings'

/**
 * The folder that downloaded videos are stored in
 *
 * On mobile this is the app's own, fixed download folder, on desktop the folder the user has chosen.
 *
 * @returns the folder, or `undefined` if none is known
 */
export const getDownloadFolder = ():string|undefined => {
    const bindings = getBindings()
    if (bindings?.appInfo?.getChannel()==='mobile')
        return bindings.downloadManager?.getVideoDir?.()
    return useUserSettings().get('videos.directory', null) ?? undefined
}

const REMOTE_SIZE_TIMEOUT = 5000

/** outcome of the check of a file in the download folder; the reason is set if the file cannot be taken */
export type DownloadCheck = { complete:boolean, reason?:string, localSize?:number, remoteSize?:number }

/** size of a video on the server: the size, or the reason why it is not known */
const getRemoteSize = async (url:string):Promise<{size?:number, reason?:string}> => {
    const controller = new AbortController()
    const timer = setTimeout( ()=>controller.abort(), REMOTE_SIZE_TIMEOUT)
    try {
        const res = await fetch(url, { method:'HEAD', signal:controller.signal })
        if (!res.ok)
            return { reason:`http-${res.status}` }

        const size = Number(res.headers.get('content-length'))
        return size>0 ? { size } : { reason:'remote-size-unknown' }
    }
    catch {
        return { reason:'remote-size-unavailable' }
    }
    finally {
        clearTimeout(timer)
    }
}

/**
 * Checks if a file in the download folder is the complete video: an interrupted download leaves a partial file
 * behind, so the file is only taken if it has the size of the video on the server.
 *
 * @param file path of the file
 * @param url url of the video on the server
 * @returns whether the file is complete and, if it is not, why it cannot be taken
 */
export const checkDownload = async (file:string, url:string):Promise<DownloadCheck> => {
    try {
        const fs = getBindings()?.fs
        if (!fs?.stat)
            return { complete:false, reason:'no-stat' }
        if (!(await fs.existsFile(file)))
            return { complete:false, reason:'no-file' }

        const { size:remoteSize, reason } = await getRemoteSize(url)
        if (!remoteSize)
            return { complete:false, reason }

        const localSize = (await fs.stat(file))?.size
        return localSize===remoteSize ? { complete:true } : { complete:false, reason:'size-mismatch', localSize, remoteSize }
    }
    catch {
        return { complete:false, reason:'check-failed' }
    }
}

/** @returns `true` if the file is the complete video, see {@link checkDownload} */
export const isCompleteDownload = async (file:string, url:string):Promise<boolean> => (await checkDownload(file,url)).complete
