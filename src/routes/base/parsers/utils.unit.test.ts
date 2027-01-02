import path from "path"
import { FileInfo, getBindings } from "../../../api"
import { buildFileUrl, buildVideoUrl, fileUrlToPath, getReferencedFileInfo, normalizeFileUrl } from "./utils"

describe('Incyclist Parser Utils',()=>{

    describe('buildVideoUrl',()=>{
        test('Unix absolute path produces a 3-slash video:// URL',()=>{
            const res = buildVideoUrl('/storage/emulated/0/Android/data/com.incyclist.app/files/videos/FR_Galibier_Demo.mp4')
            expect(res).toBe('video:///storage/emulated/0/Android/data/com.incyclist.app/files/videos/FR_Galibier_Demo.mp4')
        })

        test('Windows absolute path (backslash) produces a 3-slash video:// URL',()=>{
            const res = buildVideoUrl('D:\\RLV-Training\\RLV\\ES_Andalusia-1\\ES_Andalusia-1.avi')
            expect(res).toBe('video:///D:\\RLV-Training\\RLV\\ES_Andalusia-1\\ES_Andalusia-1.avi')
        })

        test('Windows absolute path (forward slash) produces a 3-slash video:// URL',()=>{
            const res = buildVideoUrl('C:/Users/user/videos/route.mp4')
            expect(res).toBe('video:///C:/Users/user/videos/route.mp4')
        })

        test('relative path produces a 2-slash video:// URL',()=>{
            const res = buildVideoUrl('./__tests__/data/rlv/IS_West.avi')
            expect(res).toBe('video://./__tests__/data/rlv/IS_West.avi')
        })
    })

    describe('getReferencedFileInfo',()=>{

        beforeAll( ()=>{
            getBindings().path = path
        })

        test('local file system with default scheme',()=>{
            const name= 'test'
            const base= 'test.xml'
            const dir = '/tmp'
            const filename = `${dir}/${base}`

            const fileInfo:FileInfo = {type:'file', filename, name, base, ext:'xml',dir,url:undefined, delimiter:'/'}

            const res = getReferencedFileInfo(fileInfo,{file:'test.gpx'})
            expect(res).toBe('file:///tmp/test.gpx')
        })
        test('local file system with video scheme',()=>{
            const name= 'test'
            const base= 'test.xml'
            const dir = '/tmp'
            const filename = `${dir}/${base}`

            const fileInfo:FileInfo = {type:'file', filename, name,base, ext:'xml',dir,url:undefined, delimiter:'/'}

            const res = getReferencedFileInfo(fileInfo,{file:'test.mp4'},'video')
            expect(res).toBe('file:///tmp/test.mp4')
        })
        test('file scheme URL with file scheme as target',()=>{
            const name= 'test'
            const base= 'test.xml'
            const dir = '/tmp'

            const fileInfo:FileInfo = {type:'url', filename:undefined, name, base, ext:'xml',dir,url:`file://${dir}/${base}`, delimiter:'/'}

            const res = getReferencedFileInfo(fileInfo,{file:'test.gpx'})
            expect(res).toBe('file:///tmp/test.gpx')
        })
        test('file scheme URL with video scheme as target',()=>{
            const name= 'test'
            const base= 'test.xml'
            const dir = '/tmp'

            const fileInfo:FileInfo = {type:'url', filename:undefined, name, base, ext:'xml',dir,url:`file://${dir}/${base}`, delimiter:'/'}

            const res = getReferencedFileInfo(fileInfo,{file:'test.mp4'},'video')
            expect(res).toBe('video:///tmp/test.mp4')
        })

        test('file scheme URL with relative path',()=>{
            const name= 'test'
            const base= 'test.xml'
            const dir = '/tmp'

            const fileInfo:FileInfo = {type:'url', filename:undefined, name, base, ext:'xml',dir,url:`file://${dir}/${base}`, delimiter:'/'}

            const res = getReferencedFileInfo(fileInfo,{file:'../test.gpx'})
            expect(res).toBe('file:///test.gpx')
        })

        test('neither file nor URL is specified',()=>{
            const name= 'test'
            const base= 'test.xml'
            const dir = '/tmp'

            const fileInfo:FileInfo = {type:'url', filename:undefined, name,base, ext:'xml',dir,url:`file:///${dir}/${name}`, delimiter:'/'}

            const res = getReferencedFileInfo(fileInfo,{})
            expect(res).toBeUndefined()

        })

        describe('Linux absolute paths', () => {
            test('referenced file in same directory',()=>{
                const fileInfo:FileInfo = {type:'file', filename:'/home/user/routes/route.xml', name:'route', base:'route.xml', ext:'xml', dir:'/home/user/routes', url:undefined, delimiter:'/'}
                const res = getReferencedFileInfo(fileInfo, {file:'route.gpx'})
                expect(res).toBe('file:///home/user/routes/route.gpx')
            })

            test('referenced file in parent directory',()=>{
                const fileInfo:FileInfo = {type:'file', filename:'/home/user/routes/subdir/route.xml', name:'route', base:'route.xml', ext:'xml', dir:'/home/user/routes/subdir', url:undefined, delimiter:'/'}
                const res = getReferencedFileInfo(fileInfo, {file:'../route.gpx'})
                // Returns file:// URL with absolute path (not normalized)
                expect(res).toBe('file:///home/user/routes/subdir/../route.gpx')
            })

            test('referenced file with relative ./ prefix',()=>{
                const fileInfo:FileInfo = {type:'file', filename:'/home/user/routes/route.xml', name:'route', base:'route.xml', ext:'xml', dir:'/home/user/routes', url:undefined, delimiter:'/'}
                const res = getReferencedFileInfo(fileInfo, {file:'./route.gpx'})
                // Returns file:// URL with absolute path (not normalized)
                expect(res).toBe('file:///home/user/routes/./route.gpx')
            })

            test('referenced file in nested relative path',()=>{
                const fileInfo:FileInfo = {type:'file', filename:'/home/user/routes/route.xml', name:'route', base:'route.xml', ext:'xml', dir:'/home/user/routes', url:undefined, delimiter:'/'}
                const res = getReferencedFileInfo(fileInfo, {file:'./videos/route.mp4'})
                // Returns file:// URL with absolute path (not normalized)
                expect(res).toBe('file:///home/user/routes/./videos/route.mp4')
            })
        })

        describe('Windows absolute paths', () => {
            test('Windows path with forward slashes',()=>{
                const fileInfo:FileInfo = {type:'file', filename:'C:/Users/user/routes/route.xml', name:'route', base:'route.xml', ext:'xml', dir:'C:/Users/user/routes', url:undefined, delimiter:'/'}
                const res = getReferencedFileInfo(fileInfo, {file:'route.gpx'})
                // Windows drive letter paths get 3 slashes: file:///C:/...
                expect(res).toBe('file:///C:/Users/user/routes/route.gpx')
            })

            test('Windows path in parent directory',()=>{
                const fileInfo:FileInfo = {type:'file', filename:'C:/Users/user/routes/subdir/route.xml', name:'route', base:'route.xml', ext:'xml', dir:'C:/Users/user/routes/subdir', url:undefined, delimiter:'/'}
                const res = getReferencedFileInfo(fileInfo, {file:'../route.gpx'})
                // Returns file:// URL with Windows absolute path (not normalized)
                expect(res).toBe('file:///C:/Users/user/routes/subdir/../route.gpx')
            })

            test('Windows path with relative ./ prefix',()=>{
                const fileInfo:FileInfo = {type:'file', filename:'C:/Users/user/routes/route.xml', name:'route', base:'route.xml', ext:'xml', dir:'C:/Users/user/routes', url:undefined, delimiter:'/'}
                const res = getReferencedFileInfo(fileInfo, {file:'./route.gpx'})
                // Returns file:// URL with Windows absolute path (not normalized)
                expect(res).toBe('file:///C:/Users/user/routes/./route.gpx')
            })
        })

        describe('Relative paths (info.type=file)', () => {
            test('relative path without ./ prefix',()=>{
                const fileInfo:FileInfo = {type:'file', filename:'./__tests__/data/route.xml', name:'route', base:'route.xml', ext:'xml', dir:'./__tests__/data', url:undefined, delimiter:'/'}
                const res = getReferencedFileInfo(fileInfo, {file:'route.gpx'})
                // Always returns URL: file:// + relative path
                expect(res).toBe('file://./__tests__/data/route.gpx')
            })

            test('relative path with ./ prefix',()=>{
                const fileInfo:FileInfo = {type:'file', filename:'./__tests__/data/route.xml', name:'route', base:'route.xml', ext:'xml', dir:'./__tests__/data', url:undefined, delimiter:'/'}
                const res = getReferencedFileInfo(fileInfo, {file:'./route.gpx'})
                // Always returns URL: file:// + relative path (not normalized)
                expect(res).toBe('file://./__tests__/data/./route.gpx')
            })

            test('relative path with ../ prefix',()=>{
                const fileInfo:FileInfo = {type:'file', filename:'./__tests__/data/subdir/route.xml', name:'route', base:'route.xml', ext:'xml', dir:'./__tests__/data/subdir', url:undefined, delimiter:'/'}
                const res = getReferencedFileInfo(fileInfo, {file:'../route.gpx'})
                // Always returns URL: file:// + relative path (not normalized)
                expect(res).toBe('file://./__tests__/data/subdir/../route.gpx')
            })

            test('relative path with nested directory',()=>{
                const fileInfo:FileInfo = {type:'file', filename:'./__tests__/data/route.xml', name:'route', base:'route.xml', ext:'xml', dir:'./__tests__/data', url:undefined, delimiter:'/'}
                const res = getReferencedFileInfo(fileInfo, {file:'./videos/route.mp4'})
                // Always returns URL: file:// + relative path (not normalized)
                expect(res).toBe('file://./__tests__/data/./videos/route.mp4')
            })
        })

        describe('URL-based references (info.type=url)', () => {
            test('Linux file URL with relative reference',()=>{
                const fileInfo:FileInfo = {type:'url', filename:undefined, name:'route', base:'route.xml', ext:'xml', dir:'/home/user/routes', url:'file:///home/user/routes/route.xml', delimiter:'/'}
                const res = getReferencedFileInfo(fileInfo, {file:'./route.mp4'})
                // For URL-based references with relative paths, uses buildRelativePathTarget
                expect(res).toMatch(/file:.*route\.mp4$/)
            })

            test('incyclist scheme URL with filename only',()=>{
                const fileInfo:FileInfo = {type:'url', filename:undefined, name:'route', base:'route.xml', ext:'xml', dir:'/data', url:'incyclist:///data/route.xml', delimiter:'/'}
                const res = getReferencedFileInfo(fileInfo, {file:'video.mp4'})
                // For filename without path separators, uses buildAbsolutePathTarget which preserves scheme
                expect(res).toBe('incyclist:///data/video.mp4')
            })
        })

        describe('HTTP URLs', () => {
            test('HTTP URL reference is returned as-is',()=>{
                const fileInfo:FileInfo = {type:'url', filename:undefined, name:'route', base:'route.xml', ext:'xml', dir:'', url:'file:///home/user/routes/route.xml', delimiter:'/'}
                const res = getReferencedFileInfo(fileInfo, {file:'http://example.com/route.gpx'})
                expect(res).toBe('http://example.com/route.gpx')
            })

            test('HTTPS URL reference is returned as-is',()=>{
                const fileInfo:FileInfo = {type:'url', filename:undefined, name:'route', base:'route.xml', ext:'xml', dir:'', url:'file:///home/user/routes/route.xml', delimiter:'/'}
                const res = getReferencedFileInfo(fileInfo, {file:'https://secure.example.com/route.gpx'})
                expect(res).toBe('https://secure.example.com/route.gpx')
            })
        })

        describe('URL references (referenced.url)', () => {
            test('URL reference takes precedence over file',()=>{
                const fileInfo:FileInfo = {type:'file', filename:'/home/user/routes/route.xml', name:'route', base:'route.xml', ext:'xml', dir:'/home/user/routes', url:undefined, delimiter:'/'}
                const res = getReferencedFileInfo(fileInfo, {file:'ignored.gpx', url:'https://example.com/route.gpx'})
                expect(res).toBe('https://example.com/route.gpx')
            })
        })

        // Regression coverage for handleFileUrlPath() / buildUrlFromFile(): when info.filename is
        // already a `file://`-prefixed URL (e.g. discovered via a mobile folder scan), substituting
        // in a referenced companion file and rebuilding the URL must be a no-op on slash count for
        // every path shape - it must not gain or lose a slash relative to the original.
        describe('already file://-prefixed filename (round trip through handleFileUrlPath)', () => {
            test('Unix absolute path keeps exactly 3 slashes after substitution',()=>{
                const dir = '/private/var/mobile/Containers/Data/Application/ABC/Documents/routes'
                const base = 'route.xml'
                const fileInfo:FileInfo = {type:'file', filename:`file://${dir}/${base}`, name:'route', base, ext:'xml', dir, url:undefined, delimiter:'/'}

                const res = getReferencedFileInfo(fileInfo, {file:'video.mp4'})
                expect(res).toBe(`file://${dir}/video.mp4`)
                expect(res).toBe('file:///private/var/mobile/Containers/Data/Application/ABC/Documents/routes/video.mp4')
            })

            test('Windows drive-letter absolute path keeps exactly 3 slashes after substitution',()=>{
                const dir = 'C:/Users/user/Documents/routes'
                const base = 'route.xml'
                const fileInfo:FileInfo = {type:'file', filename:`file:///${dir}/${base}`, name:'route', base, ext:'xml', dir, url:undefined, delimiter:'/'}

                const res = getReferencedFileInfo(fileInfo, {file:'video.mp4'})
                expect(res).toBe(`file:///${dir}/video.mp4`)
            })

            test('relative path keeps exactly 2 slashes after substitution',()=>{
                const dir = './__tests__/data'
                const base = 'route.xml'
                const fileInfo:FileInfo = {type:'file', filename:`file://${dir}/${base}`, name:'route', base, ext:'xml', dir, url:undefined, delimiter:'/'}

                const res = getReferencedFileInfo(fileInfo, {file:'video.mp4'})
                expect(res).toBe(`file://${dir}/video.mp4`)
            })

            test('exact malformed-vs-correct example from the bug report',()=>{
                const dir = '/private/var/mobile/Containers/Data/Application/ABC/Documents/routes'
                const base = 'route.xml'
                const fileInfo:FileInfo = {type:'file', filename:`file://${dir}/${base}`, name:'route', base, ext:'xml', dir, url:undefined, delimiter:'/'}

                const res = getReferencedFileInfo(fileInfo, {file:'video.mp4'})

                // Correct: file:// (scheme) + /private/... (path's own leading slash) = 3 slashes total
                expect(res).toBe('file:///private/var/mobile/Containers/Data/Application/ABC/Documents/routes/video.mp4')
                // Must NOT regress to the malformed 2-slash form the bug produced
                expect(res).not.toBe('file://private/var/mobile/Containers/Data/Application/ABC/Documents/routes/video.mp4')
            })
        })

    })
})

describe('fileUrlToPath', () => {
    test.each([
        ['file:///data/user/0/videos/a.mp4', '/data/user/0/videos/a.mp4'],
        ['video:///home/me/videos/a.mp4', '/home/me/videos/a.mp4'],
        ['file:///private/var/mobile/a.mp4', '/private/var/mobile/a.mp4'],
    ])('POSIX path keeps its leading slash: %s', (url, expected) => {
        expect(fileUrlToPath(url)).toBe(expected)
    })

    test.each([
        ['file:///C:/Users/me/a.mp4', 'C:/Users/me/a.mp4'],
        ['video:///D:\\Videos\\a.mp4', 'D:\\Videos\\a.mp4'],
    ])('Windows path has no slash before the drive letter: %s', (url, expected) => {
        expect(fileUrlToPath(url)).toBe(expected)
    })

    test('percent-encoding is decoded', () => {
        expect(fileUrlToPath('file:///data/My%20Videos/Z%C3%BCrich%20%2350.mp4')).toBe('/data/My Videos/Zürich #50.mp4')
        expect(fileUrlToPath('file:///C:/My%20Videos/a.mp4')).toBe('C:/My Videos/a.mp4')
    })

    test('invalid encoding is left as it is', () => {
        expect(fileUrlToPath('file:///data/100%.mp4')).toBe('/data/100%.mp4')
    })

    test('extra leading slash (known malformation) is collapsed', () => {
        expect(fileUrlToPath('file:////data/a.mp4')).toBe('/data/a.mp4')
        expect(fileUrlToPath('video:////C:/a.mp4')).toBe('C:/a.mp4')
    })

    test('round trip with buildFileUrl', () => {
        expect(fileUrlToPath(buildFileUrl('/data/My Videos/a.mp4'))).toBe('/data/My Videos/a.mp4')
        expect(fileUrlToPath(buildFileUrl('C:\\Videos\\a b.mp4'))).toBe('C:\\Videos\\a b.mp4')
    })

    test.each([undefined, '', 'https://example.com/a.mp4', 'content://media/a.mp4', 'file://relative/a.mp4', 'video://./a.mp4'])('no local file url: %s', (url) => {
        expect(fileUrlToPath(url)).toBeUndefined()
    })
})

const setPlatform = (platform: string) => {
    getBindings().appInfo = { getOS: () => ({ platform }) } as any
}

describe('normalizeFileUrl', () => {
    beforeEach(() => setPlatform('win32'))
    afterEach(() => { getBindings().appInfo = undefined })

    test.each(['linux', 'darwin', 'android', 'ios'])('is a no-op on %s', (platform) => {
        setPlatform(platform)
        expect(normalizeFileUrl('file://C:\\Videos\\a.mp4')).toBe('file://C:\\Videos\\a.mp4')
        expect(fileUrlToPath('file://C:\\Videos\\a.mp4')).toBeUndefined()
    })

    test('is a no-op when the platform is unknown', () => {
        getBindings().appInfo = undefined
        expect(normalizeFileUrl('file://C:/a.mp4')).toBe('file://C:/a.mp4')
    })

    test.each([
        ['file://C:\\Videos\\a.mp4', 'file:///C:\\Videos\\a.mp4'],
        ['file://C:/Videos/a.mp4', 'file:///C:/Videos/a.mp4'],
        ['file://P:%5CMultimedia%5Ca.mp4', 'file:///P:%5CMultimedia%5Ca.mp4'],
        ['video://D:\\Videos\\a.mp4', 'video:///D:\\Videos\\a.mp4'],
        ['file:////C:/Videos/a.mp4', 'file:///C:/Videos/a.mp4'],
    ])('a drive-letter path gets exactly three slashes: %s', (url, expected) => {
        expect(normalizeFileUrl(url)).toBe(expected)
    })

    test.each([
        'file:///C:/Videos/a.mp4',
        'file:///home/me/a.mp4',
        'file://./relative/a.mp4',
        'video:///data/a.mp4',
        'https://example.com/a.mp4',
        'content://media/a.mp4',
        'incyclist:///data/a.mp4',
    ])('other urls stay as they are: %s', (url) => {
        expect(normalizeFileUrl(url)).toBe(url)
    })

    test.each([undefined, ''])('empty input is returned as it is: %s', (url) => {
        expect(normalizeFileUrl(url)).toBe(url)
    })
})

describe('fileUrlToPath with a two-slash Windows url', () => {
    beforeEach(() => setPlatform('win32'))
    afterEach(() => { getBindings().appInfo = undefined })

    test.each([
        ['file://C:\\Videos\\a.mp4', 'C:\\Videos\\a.mp4'],
        ['file://P:%5CMultimedia%5Ca%20b.mp4', 'P:\\Multimedia\\a b.mp4'],
        ['video://D:/Videos/a.mp4', 'D:/Videos/a.mp4'],
    ])('%s', (url, expected) => {
        expect(fileUrlToPath(url)).toBe(expected)
    })
})

describe('Windows network paths', () => {
    beforeEach(() => setPlatform('win32'))
    afterEach(() => { getBindings().appInfo = undefined })

    test('the server becomes the host of the URL', () => {
        expect(buildFileUrl('\\\\nas\\My Videos\\Zürich.mp4')).toBe('file://nas/My%20Videos/Z%C3%BCrich.mp4')
        expect(buildFileUrl('\\\\nas\\videos/a.mp4')).toBe('file://nas/videos/a.mp4')
    })

    test.each([
        ['file://nas/My%20Videos/a.mp4', '\\\\nas\\My Videos\\a.mp4'],
        ['video://nas/videos/a.avi', '\\\\nas\\videos\\a.avi'],
        ['file://%5C%5Cnas%5Cvideos%5Ca%20b.mp4', '\\\\nas\\videos\\a b.mp4'],
        ['video://\\\\nas\\videos\\a.mp4', '\\\\nas\\videos\\a.mp4'],
    ])('%s is converted back to the path', (url, expected) => {
        expect(fileUrlToPath(url)).toBe(expected)
    })

    test('the URL that older versions have stored is repaired', () => {
        expect(normalizeFileUrl('file://%5C%5Cnas%5Cvideos%5Ca%20b.mp4')).toBe('file://nas/videos/a%20b.mp4')
    })

    test('a URL with a host is no local file on other systems', () => {
        setPlatform('linux')
        expect(fileUrlToPath('file://nas/videos/a.mp4')).toBeUndefined()
    })

    test('a route file on a network path refers to the video next to it', () => {
        const info = {type:'file', filename:'\\\\nas\\videos\\Col.xml', base:'Col.xml', name:'Col', dir:'\\\\nas\\videos', ext:'xml', delimiter:'/'} as FileInfo
        expect(getReferencedFileInfo(info, {file:'Col_v2.mp4'}, 'video')).toBe('file://nas/videos/Col_v2.mp4')
    })
})
