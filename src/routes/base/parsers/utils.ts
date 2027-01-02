import { FileInfo,  getBindings} from "../../../api";
import { isNetworkPath, isWindows, normalizeFileUrl } from '../../../utils/fileurl'
import { RouteInfoText } from "../types";
import { JSONObject } from "../../../utils/xml";
import { LocalizedText } from "../../../i18n";

export class BinaryReader {
    protected pos:number
    protected buffer:Buffer

    constructor (data) {
        this.pos =0;
        
        this.buffer = Buffer.from(data)
    }


    get length() {
        return this.buffer.length
    }
    
    setPosition(pos) {
        this.pos = pos;
    }

    ReadUint32() {
        const val = this.buffer.readUInt32LE(this.pos)
        this.pos +=4
        return val;
    }
    
    ReadUint64() {
        const high = this.ReadUint32()
        const low = this.ReadUint32()

        return (high << 32) +low;
    }

    ReadUint16() {
        const val = this.buffer.readUInt16LE(this.pos)
        this.pos +=2
        return val;
    }

    ReadFloat() {
        const val = this.buffer.readFloatLE(this.pos)
        this.pos +=4
        return val;
    }

    ReadDouble() {
        const val = this.buffer.readDoubleLE(this.pos)
        this.pos +=8
        return val;
    }

    ReadInt32() {
        return this.ReadUint32();
    }

    ReadString(cnt:number) {
        const part = Buffer.from(this.buffer.subarray(this.pos,this.pos+cnt))
        this.pos+=cnt

        const str=part.toString('ascii')
        const end = str.indexOf( '\x00' )
        if (end!==-1)
            return str.substring(0,end)
        return str
    }

    ReadNetString(cnt:number) {
        const part = Buffer.from(this.buffer.subarray(this.pos,this.pos+cnt*2))
        this.pos+=cnt*2

        let str=''
        let i = 0
        while (i<cnt) {
            const c = part.readUInt16LE(i*2)
            if (c===0) 
                return str
            str+=String.fromCodePoint(c)
            i++
        }
        return str
    }

    skip(cnt) {
        this.pos+=cnt;
    }

}

export const getReferencedFileInfo = (info:FileInfo, referenced:{ file?:string, url?:string}, scheme:string='file'):string=> {

    // Do we check against a local file ? 
    if (info.type!=='url') {
        return buildUrlFromFile(info,referenced)
    }


    // if the target is a URL, just return that
    if (referenced.url) {
        return referenced.url
    }

    if (!referenced.file) {
        // Target is neither defined as file or URL 
        // -> no need to build a target path
        return
    }

    if (referenced.file && info.filename?.startsWith('content://')) {
        return `${info.dir}${info.delimiter}${referenced.file}`
    }

    // Determine effective scheme: use passed scheme parameter, unless it's default 'file' and input URL has a different scheme
    let effectiveScheme = scheme;
    if (scheme === 'file' && info.url) {
        // Only extract scheme from URL if using default scheme (to preserve schemes like 'incyclist://')
        const schemeMatch = /^([a-z]+):/.exec(info.url);
        if (schemeMatch && schemeMatch[1] !== 'file') {
            effectiveScheme = schemeMatch[1];
        }
    }

    const targetFileName = referenced.file;
    const regex = /([\\/])/g;

    if (targetFileName.startsWith('http://') || targetFileName.startsWith('https://')) {
        return targetFileName
    }
    else if (targetFileName.search(regex)===-1) {
        return buildAbsolutePathTarget(targetFileName,info,effectiveScheme)

    }
    else if (targetFileName.startsWith('.')) {
        return buildRelativePathTarget(targetFileName,info,effectiveScheme)
    }
    else {
        return `${effectiveScheme}:///${targetFileName}`
    }
}

const isAbsolutePath = (path: string): boolean => {
    if (!path) return false;
    // Unix absolute path
    if (path.startsWith('/')) return true;
    // Windows absolute path (C:\ or C:/)
    if (/^[A-Za-z]:[/\\]/.test(path)) return true;
    return false;
}

/**
 * Builds a `video://` URL for a given file path, using the correct number of
 * slashes depending on whether the path is absolute or relative.
 *
 * The total slash run after the `video:` scheme must always be 3 for an
 * absolute path and 2 for a relative one:
 * - Windows absolute paths (`C:\path` / `C:/path`) have no leading slash of
 *   their own, so the prefix needs all 3 slashes explicitly: `video:///C:\path`
 * - Unix absolute paths (`/path`) already contribute their own leading slash,
 *   so only 2 explicit slashes are needed: `video://` + `/path` = `video:///path`
 *   (prefixing a 3rd explicit slash here would double up and produce the
 *   malformed 4-slash URL this helper exists to prevent)
 * - Relative paths (e.g. `./path`) use 2 explicit slashes and contribute no
 *   leading slash of their own: `video://./path`
 *
 * This mirrors the equivalent `file://` handling in {@link buildFileUrl} and is the
 * single source of truth for `video://` URL construction across the codebase.
 */
export const buildVideoUrl = (filePath: string): string => {
    if (isAbsolutePath(filePath)) {
        if (/^[A-Za-z]:/.test(filePath)) {
            return `video:///${filePath}`
        }
        return `video://${filePath}`
    }
    return `video://${filePath}`
}

export { normalizeFileUrl }

export const safeDecode = (path: string): string => {
    try {
        return decodeURIComponent(path);
    } catch {
        return path;
    }
}

export const safeEncode =(path:string):string=> {
    const decoded = safeDecode(path)
    const encoded = encodeURI(decoded)
    return encoded
}

/**
 * Finds the MP4 that has the same name as an AVI video, ignoring upper/lower case.
 *
 * @param videoRef path or URL of the AVI video
 * @param fileNames names of the files in the folder of that video
 * @returns `videoRef` pointing to the MP4 instead, or `undefined` if it is no AVI or there is no such MP4
 */
export const findMp4Replacement = (videoRef: string|undefined, fileNames: string[]): string|undefined => {
    if (!videoRef)
        return

    // the name is the part after the last separator, which may be percent-encoded
    const base = videoRef.split(/\/|\\|%2F|%5C/i).at(-1)
    const name = safeDecode(base).toLowerCase()
    if (!name.endsWith('.avi'))
        return

    const target = `${name.slice(0, -'.avi'.length)}.mp4`
    const match = fileNames.find( f => f.toLowerCase()===target)
    if (!match)
        return

    const isEncoded = safeDecode(base)!==base
    return videoRef.slice(0, -base.length) + (isEncoded ? encodeURI(match) : match)
}

/**
 * Strips the fixed `file://` scheme prefix from an already-`file://`-prefixed
 * path and rebuilds it via {@link buildFileUrl}, the single source of truth
 * for `file://` URL construction (Unix absolute, Windows drive-letter absolute,
 * and relative paths).
 *
 * Only the two literal slashes of the `file://` scheme are stripped here — never
 * a third, optional one. An absolute Unix path's own leading `/` (e.g.
 * `file:///private/var/...`) must survive the strip so that re-building via
 * `buildFileUrl` reproduces the correct 3-slash form. The previous implementation
 * used `/^file:\/\/\/?/`, which greedily consumed that third slash whenever
 * present, silently dropping the path's own leading `/` and producing a
 * malformed 2-slash URL (`file://private/var/...`) after rebuild — this made
 * the strip-substitute-rebuild round trip in {@link buildUrlFromFile} lossy on
 * slash count instead of being a no-op.
 */
const handleFileUrlPath = (fileName: string): string => {
    const cleanPath = safeDecode(fileName.replace(/^file:\/\//, ''));
    return buildFileUrl(cleanPath);
}

export const buildFileUrl = (normalizedPath: string): string => {
    if (isNetworkPath(normalizedPath)) {
        // \\server\share\a.mp4: the server is the host of the URL
        return `file://${encodeURI(normalizedPath.slice(2).replaceAll('\\', '/'))}`
    }
    if (isAbsolutePath(normalizedPath)) {
        if (/^[A-Za-z]:/.exec(normalizedPath)) {
            return `file:///${encodeURI(normalizedPath)}`;
        }
        return `file://${encodeURI(normalizedPath)}`;
    }
    return `file://${encodeURI(normalizedPath)}`;
}

/**
 * Converts a local `file:///` or `video:///` URL to the path of the file, as expected by the fs binding:
 * percent-encoding is decoded, an absolute POSIX path keeps its leading `/` and a Windows path has no leading `/`
 * before its drive letter (`file:///C:/videos/a.mp4` -> `C:/videos/a.mp4`). On Windows, a URL with a host is a network
 * path (`file://nas/videos/a.mp4` -> `\\\\nas\\videos\\a.mp4`).
 *
 * @param decode set to `false` to keep the percent-encoding as it is stored in the URL
 * @returns the path, or `undefined` if the URL is no local file URL
 */
export const fileUrlToPath = (url?: string, decode = true): string | undefined => {
    url = normalizeFileUrl(url)
    if (isWindows() && /^(file|video):\/\/[^/\\.][^/\\]*\//.test(url ?? '')) {
        const networkPath = `\\\\${url.slice(url.indexOf('://') + 3).replaceAll('/', '\\')}`
        return decode ? safeDecode(networkPath) : networkPath
    }

    const scheme = ['file:///', 'video:///'].find(prefix => url?.startsWith(prefix))
    if (!scheme)
        return undefined

    // the URL carries the path with its own leading '/'. An extra one (file:////) is a known malformation
    let path = url.slice(scheme.length - 1)
    while (path.startsWith('//'))
        path = path.slice(1)

    if (decode)
        path = safeDecode(path)
    return /^\/[A-Za-z]:[\\/]/.test(path) ? path.slice(1) : path
}

const buildUrlFromFile = (info:FileInfo, referenced:{ file?:string, url?:string}) => {
    if (referenced.url) {
        return referenced.url;
    }

    if (!referenced.file) {
        return undefined;
    }

    if (info.filename?.startsWith('content://')) {
        return `${info.dir}${info.delimiter}${referenced.file}`
    }

    const fileName = info.filename?.replace(info.base, referenced.file)

    if (fileName.startsWith('file://')) {
        return handleFileUrlPath(fileName);
    }

    const normalizedPath = safeDecode(fileName);
    return buildFileUrl(normalizedPath);
}

const buildAbsolutePathTarget = (fileName: string, info: FileInfo, scheme: string) => {
    const inputUrl = info.url;

    if (inputUrl.startsWith('incyclist:') || inputUrl.startsWith('file:')) {
        const parts = inputUrl.split('://');
        const targetPath = parts[1].replace(info.base, fileName)
        // Proper file URL syntax: scheme + :// + path (path already starts with /)
        return normalizeFileUrl(`${scheme}://${targetPath}`)
    }

}

const buildRelativePathTarget = (fileName: string, info: FileInfo, scheme: string) => {
    const target: { file?: string, url?: string } = {}

    const path = getBindings().path;
    fileName = path.join(info.dir, fileName);
    target.file = fileName;

    // If the result is still a relative path (e.g., ./__tests__/...), return as-is
    // Only use file:// URL scheme if path is absolute
    if (isAbsolutePath(fileName)) {
        // Use proper file URL syntax: scheme + :// + path (path already starts with /)
        target.url = normalizeFileUrl(`${scheme}://${fileName}`);
    } else {
        // Return relative path without file:// scheme
        target.url = fileName;
    }

    return target.url;
}


export const parseInformations =( informations?:Array<JSONObject>):Array<RouteInfoText> =>{
    if (!informations || !Array.isArray(informations))
        return;

    return informations.map( i=> {
        
        const distance = Number(i['distance'])
        delete i['distance']

        const localizedText = i as LocalizedText
        const keys = Object.keys(i)
        const text = i[ keys[0]] as string
        return {distance,localizedText,text}

    })

}

/**
 * Replaces the extension at the end of a file name, path or URL, keeping upper case.
 *
 * The name in front of it is not touched: a path or URL may spell it differently than the
 * decoded file name does (an Android `content://` uri percent-encodes it).
 *
 * @param path file name, path or URL
 * @param from extension to be replaced, without the dot, matched ignoring upper/lower case
 * @param to the new extension, without the dot
 * @returns the changed value - unchanged if it does not end with `from`
 */
export const replaceExtension = (path:string|undefined, from:string, to:string):string|undefined => {
    const suffix = `.${from.toLowerCase()}`
    if (!path?.toLowerCase().endsWith(suffix))
        return path

    const current = path.slice(-from.length)
    const extension = current===current.toUpperCase() ? to.toUpperCase() : to
    return `${path.slice(0, -from.length)}${extension}`
}

export const fixIncorrectFileInfo = (file:Partial<FileInfo>) => {
    if (!file.base) {
        file.base = file.name
        file.name = file.base.replace( `.${file.ext}`, '')
    }

    if (!file.filename && file.url) {
        file.filename = file.url.replace('file://','')
    }
    if (!file.filename && file.dir && file.base) {
        file.filename = `file://${file.dir}/${file.base}`
    }

    if (!file.type) {
        file.type = file.url?.startsWith('http') ? 'url' : 'file'
    }
}

const decodeUtf16Be = (data: Buffer): string => {
    const swapped = Buffer.alloc(data.length);
    for (let i = 0; i + 1 < data.length; i += 2) {
        swapped[i] = data[i + 1];
        swapped[i + 1] = data[i];
    }
    return Buffer.from(swapped.toString('utf16le')).toString('utf-8');
};

export const getUtf8Data = (res: string | Buffer): string => {
    // BOM sniffing only ever looks at the first 4 bytes. The previous version re-encoded
    // the *entire* payload via Buffer.from(res,'binary') up front just to read those bytes -
    // on a multi-MB route file, that full-string transcode (especially on RN's Buffer
    // polyfill) cost several seconds. Sniff a small prefix instead, and only materialize
    // a full Buffer inside the (rare) BOM branches that actually need one.
    const prefix = Buffer.isBuffer(res) ? res.subarray(0, 4) : Buffer.from(res.slice(0, 4), 'binary');

    // UTF-16 BE BOM: FE FF
    if (prefix[0] === 0xFE && prefix[1] === 0xFF) {
        const buf = Buffer.isBuffer(res) ? res : Buffer.from(res, 'binary');
        return decodeUtf16Be(buf.subarray(2));
    }

    // UTF-16 LE BOM: FF FE
    if (prefix[0] === 0xFF && prefix[1] === 0xFE) {
        const buf = Buffer.isBuffer(res) ? res : Buffer.from(res, 'binary');
        return Buffer.from(buf.subarray(2).toString('utf16le')).toString('utf-8');
    }

    // Mangled BOM: FE FF or FF FE bytes were decoded as UTF-8 replacement chars (U+FFFD)
    // and re-encoded via 'binary', producing 0xFD 0xFD. Distinguish BE vs LE by null-byte position.
    if (prefix[0] === 0xFD && prefix[1] === 0xFD) {
        const buf = Buffer.isBuffer(res) ? res : Buffer.from(res, 'binary');
        if (prefix[2] === 0x00 && prefix[3] === 0x3C) { // UTF-16 BE: <?
            return decodeUtf16Be(buf.subarray(2));
        }
        if (prefix[2] === 0x3C && prefix[3] === 0x00) { // UTF-16 LE: <?
            return Buffer.from(buf.subarray(2).toString('utf16le')).toString('utf-8');
        }
    }

    // No UTF-16 BOM — treat as UTF-8, stripping the optional UTF-8 BOM.
    // Two cases:
    //   - string properly decoded as UTF-8: BOM appears as single U+FEFF codepoint
    //   - string decoded as binary/latin1: BOM appears as three raw bytes EF BB BF
    const str = typeof res === 'string' ? res : res.toString('utf-8');
    if (str.codePointAt(0) === 0xFEFF) return str.slice(1);
    if (prefix[0] === 0xEF && prefix[1] === 0xBB && prefix[2] === 0xBF) {
        // res was a byte-per-char ("binary"/latin1) string or Buffer, not yet real UTF-8 text -
        // re-decode the bytes after the BOM properly, same as the Buffer input case above.
        const buf = Buffer.isBuffer(res) ? res : Buffer.from(res, 'binary');
        return buf.subarray(3).toString('utf-8');
    }
    return str;

}
