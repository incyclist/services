import type { IAppInfo } from '../api/appInfo'

type ChannelSource = Pick<IAppInfo, 'getChannel'>

/**
 * Does Incyclist run as the mobile app? That app reports 'mobile' on phones and tablets and 'tv' on TVs. Both
 * have the same bindings (file system, downloads, secrets, native maps), so use this instead of comparing
 * the channel with 'mobile'.
 *
 * @param appInfo the appInfo binding. Pass the one of the calling class, which might have been injected
 */
export const isMobileApp = (appInfo?: ChannelSource): boolean => {
    const channel = appInfo?.getChannel?.()
    return channel === 'mobile' || channel === 'tv'
}

/**
 * Does Incyclist run on a TV, where it is used with a remote instead of touch? Use this only for what differs
 * from phones and tablets.
 *
 * @param appInfo the appInfo binding. Pass the one of the calling class, which might have been injected
 */
export const isTV = (appInfo?: ChannelSource): boolean => appInfo?.getChannel?.() === 'tv'

/**
 * Does Incyclist run as the desktop app, or as its UI in a browser?
 *
 * @param appInfo the appInfo binding. Pass the one of the calling class, which might have been injected
 */
export const isDesktopApp = (appInfo?: ChannelSource): boolean => {
    const channel = appInfo?.getChannel?.()
    return channel === 'desktop' || channel === 'web'
}
