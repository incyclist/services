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

/** size of a video on the server, `undefined` if the server does not tell */
const getRemoteSize = async (url:string):Promise<number|undefined> => {
    const res = await fetch(url, { method:'HEAD', signal:AbortSignal.timeout(REMOTE_SIZE_TIMEOUT) })
    if (!res.ok)
        return undefined

    const size = Number(res.headers.get('content-length'))
    return Number.isNaN(size) ? undefined : size
}

/**
 * Checks if a file in the download folder is the complete video: an interrupted download leaves a partial file
 * behind, so the file is only taken if it has the size of the video on the server.
 *
 * @param file path of the file
 * @param url url of the video on the server
 * @returns `false` if the file does not exist, is smaller than the video or if one of the sizes is not known
 */
export const isCompleteDownload = async (file:string, url:string):Promise<boolean> => {
    try {
        const fs = getBindings()?.fs
        if (!fs?.stat || !(await fs.existsFile(file)))
            return false

        const remoteSize = await getRemoteSize(url)
        if (!remoteSize)
            return false

        const local = await fs.stat(file)
        return local?.size===remoteSize
    }
    catch {
        return false
    }
}
