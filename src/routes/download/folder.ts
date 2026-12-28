import { getBindings } from '../../api'
import { isMobileApp } from '../../api/appInfo'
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
    if (isMobileApp(bindings?.appInfo?.getChannel()))
        return bindings.downloadManager?.getVideoDir?.()
    return useUserSettings().get('videos.directory', null) ?? undefined
}

const REMOTE_SIZE_TIMEOUT = 5000
