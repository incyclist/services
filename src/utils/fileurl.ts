import { getBindings } from "../api"

/**
 * Brings a local `file://` or `video://` URL with a Windows drive-letter path into its canonical form
 * with exactly three slashes (`file:///C:\\videos\\a.mp4`): the path of a drive-letter URL has no leading
 * `/` of its own, so the scheme has to bring the third one. `file://C:\\...` would make `C:` the host.
 * A network path that was put into the URL as it is (`file://%5C%5Cnas%5Cvideos%5Ca.mp4`) gets its server as the host,
 * see {@link normalizeNetworkUrl}.
 * Applies on Windows only. On every other platform, and for every other URL (POSIX, relative, other
 * schemes), the URL is returned as it is.
 */
export const normalizeFileUrl = (url?: string): string | undefined => {
    if (!isWindows())
        return url
    return normalizeNetworkUrl(url)?.replace(/^(file|video):\/\/+(?=[A-Za-z]:(?:[\\/%]|$))/, '$1:///')
}

export const isWindows = (): boolean => getBindings().appInfo?.getOS?.()?.platform === 'win32'


/**
 * Repairs the URL of a Windows network path: `file://\\\\nas\\videos\\a.mp4`, with or without percent-encoded separators,
 * becomes `file://nas/videos/a.mp4`. Every other URL is returned as it is.
 */
export const normalizeNetworkUrl = (url?: string): string | undefined => {
    const match = /^(file|video):\/\/(?:\\|%5C){2}(?=[^\\/%?.])(.*)$/i.exec(url ?? '')
    return match ? `${match[1].toLowerCase()}://${match[2].replace(/\\|%5C/gi, '/')}` : url
}

/** Is this a Windows network path (`\\\\server\\share\\...`)? Device paths (`\\\\?\\`, `\\\\.\\`) are none. */
export const isNetworkPath = (path?: string): boolean => /^\\\\[^\\/?.][^\\/]*[\\/]/.test(path ?? '')
