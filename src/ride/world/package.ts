import { getBindings } from "../../api"

/** `file:///C:/x/y/` -> `C:/x/y/`, `file:///home/x/` -> `/home/x/` */
export const fileUrlToPath = (url: string): string =>
    decodeURIComponent(url.substring('file://'.length).replace(/^\/([A-Za-z]:)/, '$1'))

const toArrayBuffer = (data: string | ArrayBuffer | Uint8Array): ArrayBuffer => {
    if (typeof data === 'string')
        return new TextEncoder().encode(data).buffer as ArrayBuffer
    if (data instanceof ArrayBuffer)
        return data
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
}

/**
 * Address of a package file. A new build replaces the files in place, their names stay the same: with the build in the
 * address no cache can mix two builds (the server ignores it).
 */
export const packageFileUrl = (baseUrl: string, path: string, build?: number): string =>
    baseUrl.startsWith('file://') || build === undefined ? baseUrl + path : `${baseUrl}${path}?b=${build}`

/**
 * reads a file of a world package: `file://` through the fs binding, `http(s)://` with fetch
 *
 * @param opts.noCache ask the server, do not use a cached copy (needed for the index, which tells the build)
 */
export const readPackageFile = async (url: string, opts: { noCache?: boolean } = {}): Promise<ArrayBuffer> => {
    if (url.startsWith('file://')) {
        const fs = getBindings()?.fs
        if (!fs)
            throw new Error('file URLs are not supported on this platform')
        return toArrayBuffer(await fs.readFile(fileUrlToPath(url)) as any)
    }

    const res = await fetch(url, opts.noCache ? { cache: 'no-cache' } : undefined)
    if (!res.ok)
        throw new Error(`${res.status} ${url}`)
    return res.arrayBuffer()
}
