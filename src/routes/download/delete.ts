import { getBindings } from '../../api'
import { useUserSettings } from '../../settings'
import { fileUrlToPath } from '../base/parsers/utils'
import { RouteInfo } from '../base/types'
import { DeleteVideoLog } from './types'

const decode = (value:string):string => {
    try {
        return decodeURIComponent(value)
    }
    catch {
        return value
    }
}

/** uses `/` as the only separator, so that paths and URLs can be compared */
const unified = (path:string):string => path.replaceAll('\\', '/')

const trimTrailingSeparator = (path:string):string => path.endsWith('/') ? trimTrailingSeparator(path.slice(0, -1)) : path

const fileName = (path:string):string => decode(unified(path.split('?')[0]).split('/').at(-1) ?? '')

const getDownloadFolder = ():string|undefined => {
    const bindings = getBindings()
    if (bindings?.appInfo?.getChannel()==='mobile')
        return bindings.downloadManager?.getVideoDir?.()
    return useUserSettings().get('videos.directory', null) ?? undefined
}

/** @returns why the file has to be kept, or `undefined` if it is the file that was downloaded for this route */
const reasonToKeep = (path:string, descr:RouteInfo):string|undefined => {
    const source = [descr.downloadUrl, descr.originalVideoUrl].find( url => url?.startsWith('http'))
    if (!source)
        return 'no download source'

    const folder = getDownloadFolder()
    if (!folder)
        return 'no download folder'

    // Windows does not distinguish between upper and lower case
    const comparable = /^[A-Za-z]:/.test(path) ? (value:string) => value.toLowerCase() : (value:string) => value

    const file = unified(path)
    const parent = file.slice(0, file.lastIndexOf('/'))
    if (comparable(parent)!==comparable(trimTrailingSeparator(unified(folder))))
        return 'not in download folder'

    if (comparable(fileName(path))!==comparable(fileName(source)))
        return 'name differs from download'
}

/**
 * Deletes the video file of a downloaded route - but only if it is the file that has been downloaded.
 *
 * The video of a downloaded route can point to a file of the user (e.g. one that was selected later),
 * which must never be removed. In case of doubt the file is kept.
 *
 * @param descr description of the route
 * @param logEvent used to log whether the file has been deleted or kept
 */
export const deleteDownloadedVideo = async (descr:RouteInfo, logEvent:DeleteVideoLog):Promise<void> => {
    const path = fileUrlToPath(descr?.videoUrl)
    const fs = getBindings()?.fs
    if (!path || !fs)
        return

    const reason = reasonToKeep(path, descr)
    if (reason) {
        logEvent({ message:'video file kept', route:descr.title, path, reason })
        return
    }

    const exists = await fs.existsFile(path)
    if (!exists)
        return

    logEvent({ message:'deleting downloaded video', route:descr.title, path })
    await fs.unlink(path)
}
