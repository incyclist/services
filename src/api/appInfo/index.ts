
export type OSInfo = {
    platform: string
    arch: string
    release:string
}


export type AppChannel = 'desktop' | 'mobile' | 'web' | 'tv' | 'backend'

/**
 * Does Incyclist run as the mobile app? That app reports 'mobile' on phones and tablets and 'tv' on TVs. Both
 * have the same bindings (file system, downloads, secrets, native maps), so use this instead of comparing
 * with 'mobile'. Compare with 'tv' only for what differs on a TV.
 *
 * @param channel the channel reported by the appInfo binding
 */
export const isMobileApp = (channel?: string): boolean => channel === 'mobile' || channel === 'tv'


export interface IAppInfo {
    getOS():OSInfo
    getAppVersion():string
    getUIVersion():string
    getAppDir():string
    getSourceDir():string
    getTempDir():string
    isApp():boolean
    getChannel():AppChannel
    session:string

    /**
     * Capability signalled by the native app (mobile), e.g. 'local-link'. Optional and synchronous:
     * an app or binary that does not implement it supports no native capability.
     */
    hasNativeFeature?(name: string): boolean
}