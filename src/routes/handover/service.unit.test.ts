import nodePath from 'node:path'
import { Inject } from '../../base/decorators'
import { RouteImportError } from '../library/errors'
import { RouteHandoverService } from './service'

const APP = '/app'
const DIR = `${APP}/video-studio`
const ID = '11111111-1111-4111-8111-111111111111'
const ID2 = '22222222-2222-4222-8222-222222222222'
const XML = '/nas/Videos/Col.xml'

const routeXml = (props: Record<string, string> = {}, root = 'gpx-import') => {
    const tags = {id: 'route-1', 'video-file-path': 'Col.mp4', 'gpx-file-path': 'Col.gpx', preview: 'Col_preview.jpg', ...props}
    return `<?xml version="1.0"?><${root}>${Object.entries(tags).map(([k, v]) => `<${k}>${v}</${k}>`).join('')}</${root}>`
}

describe('RouteHandoverService', () => {

    let service: RouteHandoverService
    let files: Record<string, string>
    let routes: any[]
    let rideState: string
    let now: number
    let scanner: any
    let db: any
    let ui: any
    let fs: any
    let appInfo: any

    const enoent = (path: string) => Object.assign(new Error(`ENOENT: ${path}`), {code: 'ENOENT'})

    const request = (id: string, props: object = {}) => {
        files[`${DIR}/requests/${id}.json`] = JSON.stringify({
            version: 1, requestId: id, createdAt: new Date().toISOString(), studioVersion: '1.0.0', type: 'install', routeId: 'route-1', xml: XML, ...props
        })
    }
    const receipt = (id = ID) => files[`${DIR}/receipts/${id}.json`] && JSON.parse(files[`${DIR}/receipts/${id}.json`])
    const isOpen = (id = ID) => files[`${DIR}/requests/${id}.json`] !== undefined

    beforeEach(() => {
        jest.useFakeTimers()
        files = {
            [XML]: routeXml(), '/nas/Videos/Col.gpx': 'gpx', '/nas/Videos/Col.mp4': 'mp4', '/nas/Videos/Col_preview.jpg': 'jpg'
        }
        routes = []
        rideState = 'Idle'
        now = 1_000_000

        fs = {
            ensureDir: jest.fn(async () => undefined),
            existsFile: jest.fn(async (p: string) => files[p] !== undefined),
            stat: jest.fn(async (p: string) => ({size: files[p]?.length ?? 0})),
            canRename: () => true,
            rename: jest.fn(async (from: string, to: string) => { files[to] = files[from]; delete files[from]; return true }),
            unlink: jest.fn(async (p: string) => { if (files[p] === undefined) throw enoent(p); delete files[p] }),
            writeFile: jest.fn(async (p: string, data: string) => { files[p] = data }),
            readFile: jest.fn(async (p: string) => { if (files[p] === undefined) throw enoent(p); return files[p] }),
            readdir: jest.fn(async (dir: string) => {
                const names = Object.keys(files).filter(f => nodePath.dirname(f) === dir).map(f => nodePath.basename(f))
                if (!names.length && !dir.startsWith(DIR)) throw enoent(dir)
                return names
            })
        }
        appInfo = {
            getChannel: () => 'desktop', getAppDir: () => APP, getAppVersion: () => '26.12.3', getUIVersion: () => '27.1.1',
            getOS: () => ({platform: 'linux'}), getLaunchPath: () => '/apps/Incyclist.AppImage'
        }
        ui = {openPage: jest.fn()}
        scanner = {importRouteFile: jest.fn(async () => {
            const route = {description: {id: 'route-1', isLocal: true}}
            routes = [route]
            return route
        })}
        db = {isListVerified: jest.fn(() => true), saveConfirmed: jest.fn(async () => true)}

        Inject('Bindings', {fs, path: nodePath.posix, appInfo, ui})
        Inject('RouteList', {getAllRoutes: () => routes, getRoute: (id: string) => routes.find(r => r.description.id === id)})
        Inject('RoutesDb', db)
        Inject('RouteLibraryScanner', scanner)
        Inject('RideDisplay', {getState: () => rideState})
        Inject('RoutesRepo', {getPath: () => '/app/routes'})
        Inject('Clock', {getElapsedMs: () => now})

        service = new RouteHandoverService()
        service.logEvent = jest.fn()
    })

    afterEach(() => {
        service.stop()
        ;(RouteHandoverService as any)._instance = undefined
        service.reset()
        ;['baseDir', 'current'].forEach(key => { (service as any)[key] = undefined })
        ;(service as any).waiting.clear()
        ;(service as any).unsent.clear()
        for (const name of ['Bindings', 'RouteList', 'RoutesDb', 'RouteLibraryScanner', 'RideDisplay', 'RoutesRepo', 'Clock'])
            Inject(name, null)
        jest.useRealTimers()
    })

    describe('init', () => {
        test('announces what this version can do', async () => {
            files['/apps/Incyclist.AppImage'] = 'x'
            await service.init()

            expect(JSON.parse(files[`${DIR}/app.json`])).toEqual({
                versions: [1], appVersion: '26.12.3', uiVersion: '27.1.1', startedAt: expect.any(String),
                routes: '/app/routes/db.json', networkPaths: true, launch: '/apps/Incyclist.AppImage'
            })
        })

        test('a program that does not exist is not announced', async () => {
            await service.init()
            expect(JSON.parse(files[`${DIR}/app.json`]).launch).toBeUndefined()
        })

        test('does nothing if the stored list of routes could not be read', async () => {
            db.isListVerified.mockReturnValue(false)
            request(ID)
            await service.init()
            await service.check({focus: true})

            expect(files[`${DIR}/app.json`]).toBeUndefined()
            expect(scanner.importRouteFile).not.toHaveBeenCalled()
            expect(isOpen()).toBe(true)
        })

        test.each(['mobile', 'tv', 'web'])('does nothing on %s', async (channel) => {
            appInfo.getChannel = () => channel
            await service.init()
            expect(fs.ensureDir).not.toHaveBeenCalled()
        })

        test('does not announce anything if the app cannot list a folder', async () => {
            fs.readdir.mockResolvedValue(null)
            await service.init()
            expect(files[`${DIR}/app.json`]).toBeUndefined()
        })

        test('processes requests from the time when the app was closed, and later ones', async () => {
            request(ID)
            await service.init()
            expect(receipt().status).toBe('done')

            request(ID2)
            await jest.advanceTimersByTimeAsync(5000)
            expect(receipt(ID2).status).toBe('done')
        })

        test('removes receipts that nobody has read for 30 days', async () => {
            const day = 24 * 3_600_000
            files[`${DIR}/receipts/${ID}.json`] = JSON.stringify({updatedAt: new Date(Date.now() - 31 * day).toISOString()})
            files[`${DIR}/receipts/${ID2}.json`] = JSON.stringify({updatedAt: new Date(Date.now() - 29 * day).toISOString()})
            await service.init()
            expect(receipt()).toBeUndefined()
            expect(receipt(ID2)).toBeDefined()
        })
    })

    describe('install', () => {
        beforeEach(async () => { await service.init() })

        test('a new route is imported and confirmed after it was stored', async () => {
            db.saveConfirmed.mockImplementation(async () => { expect(receipt()).toBeUndefined(); return true })
            request(ID)
            await service.check()

            expect(scanner.importRouteFile).toHaveBeenCalledWith({type: 'file', url: XML, filename: XML, base: 'Col.xml', name: 'Col', dir: '/nas/Videos', ext: 'xml', delimiter: '/'})
            expect(receipt()).toEqual({version: 1, requestId: ID, status: 'done', wasUpdate: false, updatedAt: expect.any(String)})
            expect(isOpen()).toBe(false)
        })

        test('an existing local route is updated', async () => {
            routes = [{description: {id: 'route-1', isLocal: true}}]
            request(ID)
            await service.check()
            expect(receipt()).toMatchObject({status: 'done', wasUpdate: true})
        })

        test('a converted route without positions is accepted', async () => {
            files[XML] = routeXml({}, 'kwt')
            request(ID)
            await service.check()
            expect(receipt().status).toBe('done')
        })

        test.each([
            {isLocal: false}, {isLocal: true, source: 'komoot'}, {isLocal: true, apiServer: 'x'}, {isLocal: true, linkShared: true}
        ])('a route that is not local is never replaced: %j', async (description) => {
            routes = [{description: {id: 'route-1', ...description}}]
            request(ID)
            await service.check()
            expect(receipt()).toMatchObject({status: 'failed', reason: 'NOT_LOCAL'})
            expect(scanner.importRouteFile).not.toHaveBeenCalled()
        })

        test('fails if the route could not be stored', async () => {
            db.saveConfirmed.mockResolvedValue(false)
            request(ID)
            await service.check()
            expect(receipt()).toMatchObject({status: 'failed', reason: 'NOT_SAVED'})
        })

        test('waits for the end of a ride, and says so once', async () => {
            rideState = 'Active'
            request(ID)
            await service.check()
            expect(receipt()).toMatchObject({status: 'waiting', reason: 'RIDE'})
            expect(isOpen()).toBe(true)

            delete files[`${DIR}/receipts/${ID}.json`]
            await service.check()
            expect(receipt()).toBeUndefined()

            rideState = 'Finished'
            await service.check()
            expect(receipt().status).toBe('done')
        })

        test('a start that was cancelled does not count as a ride', async () => {
            rideState = 'Closing'
            request(ID)
            await service.check()
            expect(receipt().status).toBe('done')
        })

        test('a folder that is not reachable is tried again when the user opens the app, at most once a minute', async () => {
            const content = files
            files = Object.fromEntries(Object.entries(files).filter(([f]) => !f.startsWith('/nas')))
            request(ID)
            await service.check()
            expect(receipt()).toMatchObject({status: 'waiting', reason: 'FOLDER_NOT_REACHABLE'})

            files = {...content, ...files}
            await service.check({focus: true})
            expect(receipt().status).toBe('waiting')

            now += 60_000
            await service.check()
            expect(receipt().status).toBe('waiting')

            await service.check({focus: true})
            expect(receipt().status).toBe('done')
        })

        test('the system does not allow to read the folder', async () => {
            const {readdir} = fs
            fs.readdir = jest.fn(async (dir: string) => {
                if (dir === '/nas/Videos') throw new Error("EPERM: operation not permitted, scandir '/nas/Videos'")
                return readdir(dir)
            })
            request(ID)
            await service.check()
            expect(receipt()).toMatchObject({status: 'failed', reason: 'NO_PERMISSION'})
        })

        test('the video is missing', async () => {
            delete files['/nas/Videos/Col.mp4']
            request(ID)
            await service.check()
            expect(receipt()).toMatchObject({status: 'failed', reason: 'VIDEO_NOT_FOUND'})
        })

        test.each([
            'Col.xml', '/nas/Videos/../Col.xml', 'file:///nas/Videos/Col.xml', 'https://example.com/Col.xml', '/nas/Videos/Col.gpx', String.raw`C:\Videos\Col.xml`, 5, undefined
        ])('the path is not accepted: %s', async (xml) => {
            request(ID, {xml})
            await service.check()
            expect(receipt()).toMatchObject({status: 'failed', reason: 'INVALID_ROUTE'})
            expect(scanner.importRouteFile).not.toHaveBeenCalled()
        })

        test.each([
            [String.raw`C:\Videos\Col.xml`, true], [String.raw`\\nas\Videos\Col.xml`, true],
            [String.raw`\\?\C:\Videos\Col.xml`, false], [String.raw`\\.\C:\Col.xml`, false], ['/nas/Videos/Col.xml', false], [String.raw`C:\Videos\..\Col.xml`, false]
        ])('Windows path %s: %s', (xml, valid) => {
            const {getBindings} = jest.requireActual('../../api')
            getBindings().appInfo = {getOS: () => ({platform: 'win32'})}
            expect((service as any).isRouteFilePath(xml)).toBe(valid)
            getBindings().appInfo = undefined
        })

        test.each([
            {'video-file-path': '/etc/passwd'}, {'video-file-path': 'https://example.com/a.mp4'}, {'video-file-path': '../Col.mp4'},
            {'gpx-file-path': String.raw`\\server\share\a.gpx`}, {preview: 'file:///a.jpg'}, {id: 'other'}
        ])('the route file refers to something else: %j', async (props) => {
            files[XML] = routeXml(props as unknown as Record<string, string>)
            request(ID)
            await service.check()
            expect(receipt()).toMatchObject({status: 'failed', reason: 'INVALID_ROUTE'})
            expect(scanner.importRouteFile).not.toHaveBeenCalled()
        })

        test.each(['no xml', '<other><id>route-1</id></other>'])('the route file is not valid: %s', async (content) => {
            files[XML] = content
            request(ID)
            await service.check()
            expect(receipt()).toMatchObject({status: 'failed', reason: 'INVALID_ROUTE'})
        })

        test('a failed import does not tell any paths in the log', async () => {
            scanner.importRouteFile.mockRejectedValue(new RouteImportError(`cannot parse ${XML}`, 'PARSE_FAILED'))
            request(ID)
            await service.check()
            expect(receipt()).toMatchObject({status: 'failed', reason: 'INVALID_ROUTE'})
            expect(JSON.stringify((service.logEvent as jest.Mock).mock.calls)).not.toContain('nas')
        })
    })

    describe('open', () => {
        beforeEach(async () => { await service.init() })

        test('shows the route', async () => {
            routes = [{description: {id: 'route-1'}}]
            request(ID, {type: 'open', xml: undefined})
            await service.check()
            expect(ui.openPage).toHaveBeenCalledWith('/routes', {autoOpenDetailsId: 'route-1'})
            expect(receipt().status).toBe('done')
        })

        test('a route that waits to be imported is imported first', async () => {
            request(ID, {type: 'open', createdAt: new Date(Date.now() - 1000).toISOString()})
            request(ID2)
            await service.check()
            expect(receipt(ID2).status).toBe('done')
            expect(ui.openPage).toHaveBeenCalledTimes(1)
        })

        test('never interrupts a ride, and does not open afterwards', async () => {
            routes = [{description: {id: 'route-1'}}]
            rideState = 'Paused'
            request(ID, {type: 'open'})
            await service.check()
            expect(receipt()).toMatchObject({status: 'failed', reason: 'RIDE'})

            rideState = 'Idle'
            await service.check()
            expect(ui.openPage).not.toHaveBeenCalled()
        })

        test('the route was deleted', async () => {
            request(ID, {type: 'open'})
            await service.check()
            expect(receipt()).toMatchObject({status: 'failed', reason: 'ROUTE_NOT_FOUND'})
        })

        test('an old request is ignored', async () => {
            routes = [{description: {id: 'route-1'}}]
            request(ID, {type: 'open', createdAt: new Date(Date.now() - 6 * 60_000).toISOString()})
            await service.check()
            expect(ui.openPage).not.toHaveBeenCalled()
            expect(isOpen()).toBe(false)
        })
    })

    describe('invalid requests', () => {
        beforeEach(async () => { await service.init() })

        test.each([
            [{version: 2}, 'UNSUPPORTED_VERSION'], [{requestId: ID2}, 'UNKNOWN'], [{type: 'delete'}, 'UNKNOWN'], [{routeId: undefined}, 'UNKNOWN'], [{createdAt: 'x'}, 'UNKNOWN'],
            [{extra: 'x'.repeat(65 * 1024)}, 'UNKNOWN']
        ])('%#: %s', async (props, reason) => {
            request(ID, props)
            await service.check()
            expect(receipt()).toMatchObject({requestId: ID, status: 'failed', reason})
            expect(isOpen()).toBe(false)
        })

        test('no JSON', async () => {
            files[`${DIR}/requests/${ID}.json`] = '{'
            await service.check()
            expect(receipt()).toMatchObject({status: 'failed', reason: 'UNKNOWN'})
        })

        test('other files are ignored', async () => {
            files[`${DIR}/requests/../x.json`] = '{}'
            files[`${DIR}/requests/${ID}.json.tmp`] = '{}'
            await service.check()
            expect(files[`${DIR}/requests/${ID}.json.tmp`]).toBeDefined()
        })
    })

    test('an answer that could not be written is repeated without importing the route again', async () => {
        await service.init()
        request(ID)
        fs.writeFile.mockRejectedValueOnce(new Error('ENOSPC'))
        await service.check()
        expect(receipt()).toBeUndefined()

        await service.check()
        expect(receipt().status).toBe('done')
        expect(scanner.importRouteFile).toHaveBeenCalledTimes(1)
    })
})
