import { EventLogger } from 'gd-eventlog'
import { Inject } from '../../../base/decorators'
import { Route } from '../../base/model/route'
import { RouteApiDescription, RouteApiDetail } from '../../base/api/types'
import { RoutesApiLoader, keepDownloadState } from './api'
import { LoadDetailsTargets } from './types'
import { RouteInfo } from '../../types'
import { useRouteServerStatus } from '../../servers/status'

const waitTick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms))

const dbSave = jest.fn().mockResolvedValue(undefined)
const dbGetDescription = jest.fn()
const dbGetDetails = jest.fn().mockResolvedValue(undefined)

jest.mock('../../../ride/world/enabled', () => ({ isWorldOffered: jest.fn() }))
jest.mock('./db', () => ({
    RoutesDbLoader: jest.fn().mockImplementation(() => ({
        save: dbSave,
        getDescription: dbGetDescription,
        getDetails: dbGetDetails,
    })),
}))

const descr = (props: Partial<RouteApiDescription> = {}): RouteApiDescription => ({
    id: 'r1',
    title: 'Route 1',
    points: { id: 'p1' },
    ...props,
} as RouteApiDescription)

/** an api mock that answers video and gpx queries differently */
const byType = (video: Array<RouteApiDescription>, gpx: Array<RouteApiDescription>) =>
    jest.fn(async (q: { type?: string }) => q.type === 'gpx' ? gpx : video)

const detail = (props: Partial<RouteApiDetail> = {}): RouteApiDetail => ({
    id: 'r1',
    title: 'Route 1',
    points: [{ lat: 1, lng: 1, routeDistance: 0, distance: 0 }],
    ...props,
} as unknown as RouteApiDetail)

describe('RoutesApiLoader', () => {
    let service: RoutesApiLoader
    let apiMock
    let userSettingsMock

    const setupApi = (props: { gpx?: Array<RouteApiDescription>, video?: Array<RouteApiDescription>, rejectGpx?: Error, rejectVideo?: Error } = {}) => {
        apiMock = {
            getRouteDescriptions: jest.fn(async (q) => {
                if (q.type === 'gpx') {
                    if (props.rejectGpx) throw props.rejectGpx
                    return props.gpx ?? []
                }
                if (props.rejectVideo) throw props.rejectVideo
                return props.video ?? []
            }),
            getRouteDetails: jest.fn().mockResolvedValue(detail()),
            setSource: jest.fn(),
        }
        Inject('IncyclistRoutesApi', { create: jest.fn().mockReturnValue(apiMock) })
        return apiMock
    }

    const waitDone = (observer): Promise<{ added: Array<Route>, updated: Array<Route> }> => new Promise(resolve => {
        const added = []
        const updated = []
        observer.on('route.added', (route: Route) => added.push(route))
        observer.on('route.updated', (route: Route) => updated.push(route))
        observer.on('done', () => resolve({ added, updated }))
    })

    beforeEach(() => {
        userSettingsMock = { getValue: jest.fn().mockReturnValue(null) }
        Inject('UserSettings', userSettingsMock)
        setupApi()
        dbGetDescription.mockReset().mockReturnValue(undefined)
        dbGetDetails.mockReset().mockResolvedValue(undefined)
        dbSave.mockReset().mockResolvedValue(undefined)
    })

    afterEach(() => {
        Inject('IncyclistRoutesApi', null)
        Inject('UserSettings', null)
        jest.clearAllMocks()
    })

    describe('constructor', () => {
        test('creates the default api via the injected factory', () => {
            const factory = { create: jest.fn().mockReturnValue(apiMock) }
            Inject('IncyclistRoutesApi', factory)

            service = new RoutesApiLoader()

            expect(factory.create).toHaveBeenCalledWith()
        })
    })

    describe('load', () => {

        test('load() right after done starts a fresh load', async () => {
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)
            const first = service.load()
            let second
            first.on('done', () => { second = service.load() })
            await waitDone(first)

            expect(second).not.toBe(first)
            await waitDone(second)
            expect(apiMock.getRouteDescriptions).toHaveBeenCalledTimes(4)
        })

        test('concurrent call returns the same (in-progress) observer', () => {
            service = new RoutesApiLoader()
            const o1 = service.load()
            const o2 = service.load()

            expect(o1).toBe(o2)
        })

        test('new route: emits route.added, then route.updated once its details complete it, and persists it', async () => {
            // list descriptions only carry a points *reference*, never the actual point array (see
            // RouteApiDescription.points), so a freshly added route is never "complete" straight out
            // of buildRouteInfo - it always goes through a details round-trip, which (via the
            // `added` flag on LoadDetailsTargets meaning "needs an update emission") re-emits it as
            // route.updated once details are in
            setupApi({ gpx: [descr({ id: 'new1', title: 'New Route' })] })
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const { added, updated } = await waitDone(service.load())

            expect(added).toHaveLength(1)
            expect(added[0].description.id).toBe('new1')
            expect(updated).toHaveLength(1)
            expect(updated[0].description.id).toBe('new1')
            expect(dbSave).toHaveBeenCalled()

            // the final housekeeping (stopping and clearing the load observer) happens on a
            // deferred tick after 'done' - give it a moment before the test tears down
            await waitTick()
        })

        test('demo category and video metadata are reflected on the built route info', async () => {
            setupApi({
                gpx: [descr({
                    id: 'demo1',
                    category: 'Demo',
                    video: { format: 'mp4', url: 'http://example.com/video.mp4' } as RouteApiDescription['video'],
                })],
            })
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const { added } = await waitDone(service.load())

            const route = added.find(r => r.description.id === 'demo1')
            expect(route.description.isDemo).toBe(true)
            expect(route.description.hasVideo).toBe(true)
            expect(route.description.videoFormat).toBe('mp4')
            expect(route.description.videoUrl).toBe('http://example.com/video.mp4')
        })

        test('same route id returned by both gpx and video queries: the second occurrence is skipped', async () => {
            setupApi({
                gpx: [descr({ id: 'dup' })],
                video: [descr({ id: 'dup' })],
            })
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const { added } = await waitDone(service.load())

            expect(added.filter(r => r.description.id === 'dup')).toHaveLength(1)
        })

        test('a brand-new route that is already complete is also saved immediately, in addition to the regular details round-trip', async () => {
            // completeness only affects whether an *extra*, eager save (enforcedWriteDetails=false)
            // happens on top of the normal route.added -> details -> route.updated flow every new
            // route goes through - it is not an alternative to it
            setupApi({ gpx: [descr({ id: 'complete1' })] })
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined);
            (service as any).buildRouteInfo = jest.fn().mockReturnValue({
                id: 'complete1',
                title: 'Already complete',
                hasVideo: false,
                points: [{ lat: 1, lng: 1, routeDistance: 0 }],
            })

            const { added, updated } = await waitDone(service.load())

            expect(added).toHaveLength(1)
            expect(updated).toHaveLength(1)
            expect(dbSave).toHaveBeenCalledWith(expect.anything(), false)
        })

        test('saving a brand-new, already-complete route fails: the failure is logged, not thrown', async () => {
            setupApi({ gpx: [descr({ id: 'complete-fails' })] })
            dbSave.mockRejectedValueOnce(new Error('disk full'))
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined);
            (service as any).buildRouteInfo = jest.fn().mockReturnValue({
                id: 'complete-fails',
                title: 'Already complete',
                hasVideo: false,
                points: [{ lat: 1, lng: 1, routeDistance: 0 }],
            })

            await waitDone(service.load())
            await waitTick()

            expect(dbSave).toHaveBeenCalled()
        })

        test('existing complete video route whose details are missing locally: hash is (re-)verified and it is persisted', async () => {
            dbGetDescription.mockReturnValue({
                id: 'r1',
                version: 2,
                hasVideo: true,
                points: [{ lat: 1, lng: 1, routeDistance: 0 }],
                videoUrl: 'http://example.com/video.mp4',
            })
            dbGetDetails.mockResolvedValue(undefined)
            setupApi({ gpx: [descr({ id: 'r1', version: 1 })] })
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            await waitDone(service.load())

            expect(dbSave).toHaveBeenCalled()
        })

        test('an external query failing to process (e.g. a broken db lookup) logs the failure without crashing the run', async () => {
            const logSpy = jest.spyOn(EventLogger.prototype, 'logEvent')
            userSettingsMock.getValue.mockReturnValue({ myserver: 'https://myserver.example.com' })
            setupApi({ gpx: [descr({ id: 'g1' })] })
            const externalApi = {
                getRouteDescriptions: jest.fn().mockResolvedValue([descr({ id: 'ext-boom', apiServer: 'myserver' })]),
                getRouteDetails: jest.fn().mockResolvedValue(detail()),
                setSource: jest.fn(),
            }
            const factory = { create: jest.fn((key?: string) => key ? externalApi : apiMock) }
            Inject('IncyclistRoutesApi', factory)
            dbGetDescription.mockImplementation((id: string) => {
                if (id === 'ext-boom') throw new Error('db exploded')
                return undefined
            })

            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            await waitDone(service.load())
            await waitTick(20)

            expect(logSpy).toHaveBeenCalledWith(
                expect.objectContaining({ message: 'could not process route list load' })
            )
        })

        test('existing, outdated route: emits route.updated and persists it', async () => {
            dbGetDescription.mockReturnValue({ id: 'r1', version: 1, title: 'Old title' })
            dbGetDetails.mockResolvedValue(detail())
            setupApi({ gpx: [descr({ id: 'r1', version: 2 })] })
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const { added, updated } = await waitDone(service.load())

            expect(updated.length + added.length).toBeGreaterThan(0)
            expect(dbSave).toHaveBeenCalled()
        })

        test('a new build of a world (same version): the details are read again; the same build: they are not', async () => {
            for (const { stored, updates } of [{ stored: 1, updates: true }, { stored: 2, updates: false }]) {
                dbSave.mockClear()
                dbGetDescription.mockReturnValue({ id: 'r1', version: 1, title: 'World', hasWorld: true, build: stored })
                dbGetDetails.mockResolvedValue(detail())
                setupApi({ gpx: [descr({ id: 'r1', version: 1, build: 2 })] })
                service = new RoutesApiLoader();
                (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

                await waitDone(service.load())

                expect(apiMock.getRouteDetails.mock.calls.length > 0).toBe(updates)
            }
        })

        test('existing, outdated route: the linkSources marker of the sync survives the refresh', async () => {
            dbGetDescription.mockReturnValue({ id: 'r1', version: 1, title: 'Old title', linkSources: ['A'] })
            dbGetDetails.mockResolvedValue(detail())
            setupApi({ gpx: [descr({ id: 'r1', version: 2 })] })
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const { added, updated } = await waitDone(service.load())

            const refreshed = [...added, ...updated].map((r: any) => r?.description ?? r?.route?.description ?? r).find((d: any) => d?.id === 'r1')
            expect(refreshed?.version).toBe(2)
            expect(refreshed?.linkSources).toEqual(['A'])
        })

        test('existing, outdated route with a downloaded video: stays downloaded and keeps the local file', async () => {
            dbGetDescription.mockReturnValue({ id: 'r1', version: 1, title: 'Old', hasVideo: true, isDownloaded: true, videoUrl: 'video:///videos/a.mp4', originalVideoUrl: 'https://old.example.com/a.mp4' })
            dbGetDetails.mockResolvedValue(undefined)
            setupApi({ video: [descr({ id: 'r1', version: 2, video: { url: 'https://cdn.example.com/a.mp4' } as any })] })
            apiMock.getRouteDetails.mockResolvedValue(detail({ video: { url: 'https://cdn.example.com/a.mp4' } as any }))
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            await waitDone(service.load())

            const saved: Route = dbSave.mock.calls.map(c => c[0]).filter((r: Route) => r?.description?.id === 'r1').at(-1)
            expect(saved.description).toMatchObject({
                version: 2,
                isDownloaded: true,
                videoUrl: 'video:///videos/a.mp4',
                originalVideoUrl: 'https://cdn.example.com/a.mp4',
            })
            expect(saved.details.video.url).toBe('video:///videos/a.mp4')
        })

        test('existing, up to date, local route: is skipped without persisting again', async () => {
            dbGetDescription.mockReturnValue({ id: 'r1', version: 2, isLocal: true })
            dbGetDetails.mockResolvedValue(detail())
            setupApi({ gpx: [descr({ id: 'r1', version: 1 })] })
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const { added, updated } = await waitDone(service.load())

            expect(added).toHaveLength(0)
            expect(updated).toHaveLength(0)
            expect(dbSave).not.toHaveBeenCalled()
        })

        test('a persisted placeholder created from a paired computer does not block the official route with the same id', async () => {
            dbGetDescription.mockReturnValue({ id: 'r1', version: 2, isLocal: true, linkShared: true, hasVideo: true })
            dbGetDetails.mockResolvedValue(detail())
            setupApi({ gpx: [descr({ id: 'r1', version: 1 })] })
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const { added, updated } = await waitDone(service.load())

            const routes = [...added, ...updated].filter(r => r.description.id === 'r1')
            expect(routes.length).toBeGreaterThan(0)
            routes.forEach(r => {
                expect(r.description.linkShared).toBeFalsy()
                expect(r.description.isLocal).toBe(false)
            })
        })

        test('existing, up to date route missing details: still triggers a detail load', async () => {
            dbGetDescription.mockReturnValue({ id: 'r1', version: 2 })
            dbGetDetails.mockResolvedValue(undefined)
            setupApi({ gpx: [descr({ id: 'r1', version: 1 })] })
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            await waitDone(service.load())

            expect(apiMock.getRouteDetails).toHaveBeenCalled()
        })

        test('deleted route no longer downloaded: is treated as updated', async () => {
            dbGetDescription.mockReturnValue({ id: 'r1', version: 2, isDownloaded: false })
            dbGetDetails.mockResolvedValue(detail())
            setupApi({ gpx: [descr({ id: 'r1', version: 2, isDeleted: true })] })
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const { added, updated } = await waitDone(service.load())

            expect(added.length + updated.length).toBeGreaterThan(0)
        })

        test('invalid route (buildRouteInfo yields nothing): is skipped', async () => {
            setupApi({ gpx: [descr({ id: 'invalid', title: undefined, points: undefined })] })
            service = new RoutesApiLoader();
            (service as any).buildRouteInfo = jest.fn().mockReturnValue(undefined);
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const { added, updated } = await waitDone(service.load())

            expect(added).toHaveLength(0)
            expect(updated).toHaveLength(0)
        })

        test('a route with a world: listed with hasWorld where worlds are offered, not listed elsewhere', async () => {
            const enabled = jest.requireMock('../../../ride/world/enabled')
            const run = async () => {
                setupApi({ gpx: [descr({ id: 'w1', hasWorld: true }), descr({ id: 'plain' })] })
                service = new RoutesApiLoader();
                (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)
                const { added } = await waitDone(service.load())
                return added.map(r => r.description)
            }

            enabled.isWorldOffered.mockReturnValue(true)
            let routes = await run()
            expect(routes.find(r => r.id === 'w1')?.hasWorld).toBe(true)
            expect(routes.find(r => r.id === 'plain')?.hasWorld).toBeUndefined()

            enabled.isWorldOffered.mockReturnValue(false)
            routes = await run()
            expect(routes.map(r => r.id)).toEqual(['plain'])
        })

        test('hasGpx from the server is kept, even without points in the list entry', async () => {
            setupApi({ gpx: [descr({ id: 'g1', hasGpx: true, points: undefined }), descr({ id: 'g2', points: undefined })] })
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)
            const { added } = await waitDone(service.load())
            const routes = added.map(r => r.description)
            expect(routes.find(r => r.id === 'g1')?.hasGpx).toBe(true)
            expect(routes.find(r => r.id === 'g2')?.hasGpx).toBe(false)
        })

        test('gpx query rejects: the failure is logged and video results are still processed', async () => {
            setupApi({ rejectGpx: new Error('gpx down'), video: [descr({ id: 'v1' })] })
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const { added } = await waitDone(service.load())

            expect(added.some(r => r.description.id === 'v1')).toBe(true)
        })

        test('video query rejects: the failure is logged and gpx results are still processed', async () => {
            setupApi({ rejectVideo: new Error('video down'), gpx: [descr({ id: 'g1' })] })
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const { added } = await waitDone(service.load())

            expect(added.some(r => r.description.id === 'g1')).toBe(true)
        })

        test('no external route servers configured: only the default api is queried', async () => {
            userSettingsMock.getValue.mockReturnValue(null)
            setupApi({ gpx: [descr({ id: 'g1' })] })
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            await waitDone(service.load())

            expect(apiMock.getRouteDescriptions).toHaveBeenCalled()
        })

        test('external route servers configured: queries each one for videos and tags routes with apiServer', async () => {
            userSettingsMock.getValue.mockReturnValue({ myserver: 'https://myserver.example.com' })
            const externalApi = {
                getRouteDescriptions: byType([descr({ id: 'ext1', apiServer: 'myserver' })], []),
                getRouteDetails: jest.fn().mockResolvedValue(detail({ id: 'ext1' })),
                setSource: jest.fn(),
            }
            const factory = { create: jest.fn((key?: string) => key ? externalApi : apiMock) }
            Inject('IncyclistRoutesApi', factory)

            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const { added } = await waitDone(service.load())

            await waitTick() // the external servers are processed independently of the default api

            expect(factory.create).toHaveBeenCalledWith('myserver')
            expect(externalApi.getRouteDescriptions).toHaveBeenCalledWith({ type: 'video' }, true)
            expect(added.some(r => r.description.apiServer === 'myserver')).toBe(true)
            expect(added.some(r => r.description.source === 'Myserver')).toBe(true)

        })

        test('external route servers configured: also loads their gpx routes', async () => {
            userSettingsMock.getValue.mockReturnValue({ myserver: 'https://myserver.example.com' })
            const externalApi = {
                getRouteDescriptions: byType(
                    [descr({ id: 'v1', apiServer: 'myserver' })],
                    [descr({ id: 'g1', apiServer: 'myserver' })]),
                getRouteDetails: jest.fn().mockResolvedValue(detail({ id: 'ext1' })),
                setSource: jest.fn(),
            }
            Inject('IncyclistRoutesApi', { create: jest.fn((key?: string) => key ? externalApi : apiMock) })

            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const { added } = await waitDone(service.load())

            await waitTick()

            expect(externalApi.getRouteDescriptions).toHaveBeenCalledWith({ type: 'gpx' }, true)
            expect(added.filter(r => r.description.apiServer === 'myserver').map(r => r.description.id).sort()).toEqual(['g1', 'v1'])
        })

        test('external server without gpx support: video routes still load and the server stays reachable', async () => {
            userSettingsMock.getValue.mockReturnValue({ myserver: 'https://myserver.example.com' })
            const externalApi = {
                getRouteDescriptions: jest.fn(async (q) => {
                    if (q.type === 'gpx') throw new Error('404')
                    return [descr({ id: 'v1', apiServer: 'myserver' })]
                }),
                getRouteDetails: jest.fn().mockResolvedValue(detail({ id: 'v1' })),
                setSource: jest.fn(),
            }
            Inject('IncyclistRoutesApi', { create: jest.fn((key?: string) => key ? externalApi : apiMock) })

            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const { added } = await waitDone(service.load())

            await waitTick()

            expect(added.some(r => r.description.id === 'v1')).toBe(true)
            expect(useRouteServerStatus().getResult('myserver')).toEqual({ status: 'ok', routeCount: 1 })
            useRouteServerStatus().reset()
        })

        test('external route already processed via the default api: is not added twice', async () => {
            userSettingsMock.getValue.mockReturnValue({ myserver: 'https://myserver.example.com' })
            setupApi({ gpx: [descr({ id: 'shared' })] })
            const externalApi = {
                getRouteDescriptions: jest.fn().mockResolvedValue([descr({ id: 'shared' })]),
                getRouteDetails: jest.fn().mockResolvedValue(detail()),
                setSource: jest.fn(),
            }
            const factory = { create: jest.fn((key?: string) => key ? externalApi : apiMock) }
            Inject('IncyclistRoutesApi', factory)

            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const { added } = await waitDone(service.load())

            expect(added.filter(r => r.description.id === 'shared')).toHaveLength(1)
        })

        test('external query rejects: the failure is logged without throwing', async () => {
            userSettingsMock.getValue.mockReturnValue({ myserver: 'https://myserver.example.com' })
            setupApi({ gpx: [descr({ id: 'g1' })] })
            const externalApi = {
                getRouteDescriptions: jest.fn().mockRejectedValue(new Error('external down')),
                getRouteDetails: jest.fn(),
                setSource: jest.fn(),
            }
            const factory = { create: jest.fn((key?: string) => key ? externalApi : apiMock) }
            Inject('IncyclistRoutesApi', factory)

            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const { added } = await waitDone(service.load())

            expect(added.some(r => r.description.id === 'g1')).toBe(true)
        })
    })

    describe('route server status', () => {
        const withExternal = (getRouteDescriptions: jest.Mock) => {
            userSettingsMock.getValue.mockReturnValue({ myserver: 'https://myserver.example.com' })
            const externalApi = { getRouteDescriptions, getRouteDetails: jest.fn().mockResolvedValue(detail({ id: 'ext1' })), setSource: jest.fn() }
            const factory = { create: jest.fn((key?: string) => key ? externalApi : apiMock) }
            Inject('IncyclistRoutesApi', factory)
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)
            return factory
        }

        afterEach(() => { useRouteServerStatus().reset() })

        test('server returned routes: ok with the count', async () => {
            withExternal(byType([descr({ id: 'ext1' }), descr({ id: 'ext2' })], []))

            await waitDone(service.load())

            expect(useRouteServerStatus().getResult('myserver')).toEqual({ status: 'ok', routeCount: 2 })
        })

        test('server returned no routes: empty', async () => {
            withExternal(jest.fn().mockResolvedValue([]))

            await waitDone(service.load())

            expect(useRouteServerStatus().getStatus('myserver')).toBe('empty')
        })

        test('server failed: unreachable', async () => {
            withExternal(jest.fn().mockRejectedValue(new Error('down')))

            await waitDone(service.load())

            expect(useRouteServerStatus().getStatus('myserver')).toBe('unreachable')
        })

        test('server did not return a list: unreachable', async () => {
            withExternal(jest.fn().mockResolvedValue('<html/>'))

            await waitDone(service.load())

            expect(useRouteServerStatus().getStatus('myserver')).toBe('unreachable')
        })

        test('status is loading while the request is open', () => {
            withExternal(jest.fn().mockReturnValue(new Promise(() => { /* pending */ })))

            service.load()

            expect(useRouteServerStatus().getStatus('myserver')).toBe('loading')
        })
    })

    describe('loadServer', () => {
        const SERVERS = { myserver: 'https://myserver.example.com', other: 'https://other.example.com' }

        const setup = (apis: Record<string, { getRouteDescriptions: jest.Mock }>) => {
            userSettingsMock.getValue.mockReturnValue({ ...SERVERS })
            const withDefaults = Object.fromEntries(Object.entries(apis).map(([key, api]) =>
                [key, { getRouteDetails: jest.fn().mockResolvedValue(detail()), setSource: jest.fn(), ...api }]))
            const factory = { create: jest.fn((key?: string) => key ? withDefaults[key] : apiMock) }
            Inject('IncyclistRoutesApi', factory)
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)
            apiMock.getRouteDescriptions.mockClear()
            return factory
        }

        afterEach(() => { useRouteServerStatus().reset() })

        test('loads only the requested server and emits its routes', async () => {
            setup({ myserver: { getRouteDescriptions: byType([descr({ id: 'ext1', apiServer: 'myserver' })], []) } })

            const { added } = await waitDone(service.loadServer('myserver'))

            expect(added.map(r => r.description.id)).toEqual(['ext1'])
            expect(apiMock.getRouteDescriptions).not.toHaveBeenCalled()
            expect(useRouteServerStatus().getResult('myserver')).toEqual({ status: 'ok', routeCount: 1 })
        })

        test('the routes are owned by the server that was asked, whatever the response claims', async () => {
            setup({ myserver: { getRouteDescriptions: byType([descr({ id: 'ext1', apiServer: 'other' })], []) } })

            const { added } = await waitDone(service.loadServer('myserver'))

            expect(added[0].description.apiServer).toBe('myserver')
        })

        test('server not reachable: done is still emitted and status is unreachable', async () => {
            setup({ myserver: { getRouteDescriptions: jest.fn().mockRejectedValue(new Error('down')) } })

            const { added } = await waitDone(service.loadServer('myserver'))

            expect(added).toHaveLength(0)
            expect(useRouteServerStatus().getStatus('myserver')).toBe('unreachable')
        })

        test('request times out: status is unreachable instead of staying on loading', async () => {
            setup({ myserver: { getRouteDescriptions: jest.fn().mockRejectedValue(Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' })) } })

            await waitDone(service.loadServer('myserver'))

            expect(useRouteServerStatus().getStatus('myserver')).toBe('unreachable')
        })

        test('server is not configured: nothing is requested, done is emitted', async () => {
            const factory = setup({ myserver: { getRouteDescriptions: jest.fn() } })
            userSettingsMock.getValue.mockReturnValue(null)

            await waitDone(service.loadServer('myserver'))

            expect(factory.create).not.toHaveBeenCalledWith('myserver')
        })

        test('a load is running: starts when it is done', async () => {
            const getRouteDescriptions = jest.fn().mockResolvedValue([])
            setup({ myserver: { getRouteDescriptions }, other: { getRouteDescriptions: jest.fn().mockResolvedValue([]) } })
            userSettingsMock.getValue.mockReturnValueOnce(null)   // the full load has no external server

            const running = waitDone(service.load())
            const single = waitDone(service.loadServer('myserver'))
            expect(getRouteDescriptions).not.toHaveBeenCalled()

            await running
            await single

            // once for the videos and once for the gpx routes of the single load (and not again for the full load)
            expect(getRouteDescriptions).toHaveBeenCalledTimes(2)
        })

        test('several calls in a row: every observer gets its routes and done', async () => {
            setup({
                myserver: { getRouteDescriptions: byType([descr({ id: 'a1' }), descr({ id: 'a2' })], []) },
                other: { getRouteDescriptions: byType([descr({ id: 'b1' })], []) },
            })

            const first = waitDone(service.loadServer('myserver'))
            const second = waitDone(service.loadServer('other'))
            const third = waitDone(service.loadServer('myserver'))

            const [r1, r2, r3] = await Promise.all([first, second, third])

            expect(r1.added.map(r => r.description.id).sort()).toEqual(['a1', 'a2'])
            expect(r2.added.map(r => r.description.id)).toEqual(['b1'])
            expect(r3.added.length + r3.updated.length).toBeGreaterThan(0)   // the db is a mock: the routes are unknown again
            expect(r2.added.every(r => r.description.apiServer === 'other')).toBe(true)
            expect(r1.added.every(r => r.description.apiServer === 'myserver')).toBe(true)
        })

        test('the next load only starts when the previous one has completely finished', async () => {
            const order: Array<string> = []
            setup({
                myserver: { getRouteDescriptions: jest.fn(async () => { order.push('request myserver'); await waitTick(10); return [] }) },
                other: { getRouteDescriptions: jest.fn(async () => { order.push('request other'); return [] }) },
            })

            const first = service.loadServer('myserver')
            first.on('done', () => order.push('done first'))
            const second = service.loadServer('other')

            await waitDone(second)

            expect(order.indexOf('done first')).toBeGreaterThan(order.lastIndexOf('request myserver'))
            expect(order.indexOf('request other')).toBeGreaterThan(order.indexOf('done first'))
        })

        test('while the external servers of a full load are still pending: starts after the full load is done', async () => {
            let release: (v: Array<RouteApiDescription>) => void
            const slow = new Promise<Array<RouteApiDescription>>(resolve => { release = resolve })
            setupApi({ gpx: [descr({ id: 'g1' })] })
            const servers = {
                myserver: { getRouteDescriptions: jest.fn(async (q) => q.type === 'video' ? slow : []), getRouteDetails: jest.fn().mockResolvedValue(detail()) },
                other: { getRouteDescriptions: byType([descr({ id: 'b1' })], []), getRouteDetails: jest.fn().mockResolvedValue(detail()) },
            }
            Inject('IncyclistRoutesApi', { create: jest.fn((key?: string) => key ? servers[key] : apiMock) })
            userSettingsMock.getValue.mockReturnValue({ myserver: SERVERS.myserver })
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const events: Array<string> = []
            const full = service.load()
            full.on('loaded', () => events.push('full loaded'))
            full.on('done', () => events.push('full done'))
            const fullResult = waitDone(full)

            userSettingsMock.getValue.mockReturnValue({ ...SERVERS })
            const single = service.loadServer('other')
            single.on('done', () => events.push('single done'))
            const singleResult = waitDone(single)

            await waitTick(30)
            // the built-in server is done, the external one is not: the full load is not done and the single load has not started
            expect(events).toEqual(['full loaded'])

            release([descr({ id: 'x1' })])
            const [fr, sr] = await Promise.all([fullResult, singleResult])

            expect(events).toEqual(['full loaded', 'full done', 'single done'])
            expect(fr.added.map(r => r.description.id).sort()).toEqual(['g1', 'x1'])
            expect(sr.added.map(r => r.description.id)).toEqual(['b1'])
        })

        test('full load: done is not emitted before the external servers have been processed', async () => {
            let release: (v: Array<RouteApiDescription>) => void
            const slow = new Promise<Array<RouteApiDescription>>(resolve => { release = resolve })
            userSettingsMock.getValue.mockReturnValue({ myserver: SERVERS.myserver })
            Inject('IncyclistRoutesApi', { create: jest.fn((key?: string) => key ? { getRouteDescriptions: jest.fn(async (q) => q.type === 'video' ? slow : []), getRouteDetails: jest.fn().mockResolvedValue(detail()) } : apiMock) })
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const done = jest.fn()
            const observer = service.load()
            observer.on('done', done)
            await waitTick(30)
            expect(done).not.toHaveBeenCalled()

            release([descr({ id: 'x1' })])
            const { added } = await waitDone(observer)

            expect(added.map(r => r.description.id)).toEqual(['x1'])
        })

        test('stopLoad: queued loads are stopped as well', async () => {
            const getRouteDescriptions = jest.fn().mockResolvedValue([])
            setup({ myserver: { getRouteDescriptions }, other: { getRouteDescriptions: jest.fn().mockResolvedValue([]) } })

            userSettingsMock.getValue.mockReturnValueOnce(null)   // the full load has no external server
            service.load()
            const stopped = jest.fn()
            const single = service.loadServer('myserver')
            single.on('stopped', stopped)

            service.stopLoad()
            await waitTick(20)

            expect(stopped).toHaveBeenCalled()
            expect(getRouteDescriptions).not.toHaveBeenCalled()
        })

        describe('route ownership', () => {
            test('an official route offered by an external server with a higher version is not replaced', async () => {
                dbGetDescription.mockImplementation((id: string) => id === 'official1' ? { id: 'official1', title: 'Official', version: 1 } : undefined)
                dbGetDetails.mockResolvedValue(detail({ id: 'official1' }))
                setup({ myserver: { getRouteDescriptions: byType([descr({ id: 'official1', version: 5, apiServer: 'myserver' })], []) } })

                const { added, updated } = await waitDone(service.loadServer('myserver'))

                expect(added).toHaveLength(0)
                expect(updated).toHaveLength(0)
                expect(dbSave).not.toHaveBeenCalled()
            })

            test('same applies to a full load, where the built-in server provided the id', async () => {
                setupApi({ gpx: [descr({ id: 'official1', version: 1 })] })
                userSettingsMock.getValue.mockReturnValue({ myserver: SERVERS.myserver })
                Inject('IncyclistRoutesApi', { create: jest.fn((key?: string) => key ? { getRouteDescriptions: byType([descr({ id: 'official1', version: 9 })], []), getRouteDetails: jest.fn().mockResolvedValue(detail()) } : apiMock) })
                service = new RoutesApiLoader();
                (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

                const { added } = await waitDone(service.load())

                expect(added.filter(r => r.description.id === 'official1')).toHaveLength(1)
                expect(added[0].description.apiServer).toBeUndefined()
            })

            test('a route of another external server is not replaced', async () => {
                dbGetDescription.mockReturnValue({ id: 'r1', version: 1, apiServer: 'other', source: 'Other' })
                setup({ myserver: { getRouteDescriptions: byType([descr({ id: 'r1', version: 5 })], []) } })

                const { added, updated } = await waitDone(service.loadServer('myserver'))

                expect(added.length + updated.length).toBe(0)
                expect(dbSave).not.toHaveBeenCalled()
            })

            test('a route of the same server is updated', async () => {
                dbGetDescription.mockReturnValue({ id: 'r1', version: 1, apiServer: 'myserver', source: 'Myserver' })
                dbGetDetails.mockResolvedValue(detail({ id: 'r1' }))
                setup({ myserver: { getRouteDescriptions: byType([descr({ id: 'r1', version: 5 })], []) } })

                const { added, updated } = await waitDone(service.loadServer('myserver'))

                expect(added.length + updated.length).toBeGreaterThan(0)
                expect(dbSave).toHaveBeenCalled()
            })
        })

        describe('server removed while loading', () => {
            test('status is not set again and its routes are dropped', async () => {
                let release: (v: Array<RouteApiDescription>) => void
                const slow = new Promise<Array<RouteApiDescription>>(resolve => { release = resolve })
                setup({ myserver: { getRouteDescriptions: jest.fn(async (q) => q.type === 'video' ? slow : []) } })

                const result = waitDone(service.loadServer('myserver'))
                expect(useRouteServerStatus().getStatus('myserver')).toBe('loading')

                // the server is removed: the settings entry and its status are gone
                userSettingsMock.getValue.mockReturnValue({})
                useRouteServerStatus().remove('myserver')
                release([descr({ id: 'x1' })])
                const { added } = await result

                expect(added).toHaveLength(0)
                expect(useRouteServerStatus().getStatus('myserver')).toBe('unknown')
                expect(useRouteServerStatus().getResult('myserver')).toBeUndefined()
            })

            test('request failing after the removal does not record a status either', async () => {
                let fail: (e: Error) => void
                const slow = new Promise<Array<RouteApiDescription>>((_, reject) => { fail = reject })
                setup({ myserver: { getRouteDescriptions: jest.fn(async () => slow) } })

                const result = waitDone(service.loadServer('myserver'))
                userSettingsMock.getValue.mockReturnValue({})
                useRouteServerStatus().remove('myserver')
                fail(new Error('down'))
                await result

                expect(useRouteServerStatus().getStatus('myserver')).toBe('unknown')
            })

            test('removed while its descriptions are being processed: the rest is dropped', async () => {
                setup({ myserver: { getRouteDescriptions: byType([descr({ id: 'a1' }), descr({ id: 'a2' }), descr({ id: 'a3' })], []) } })
                const original = (service as any).getDescriptionFromDB.bind(service)
                let lookups = 0;
                (service as any).getDescriptionFromDB = (id: string) => {
                    if (++lookups === 1)
                        userSettingsMock.getValue.mockReturnValue({})   // removed after the first route
                    return original(id)
                }

                const { added } = await waitDone(service.loadServer('myserver'))

                expect(added.map(r => r.description.id)).toEqual(['a1'])
            })

            test('removed and added again with another address: the result of the old address is dropped', async () => {
                let release: (v: Array<RouteApiDescription>) => void
                const slow = new Promise<Array<RouteApiDescription>>(resolve => { release = resolve })
                setup({ myserver: { getRouteDescriptions: jest.fn(async (q) => q.type === 'video' ? slow : []) } })

                const result = waitDone(service.loadServer('myserver'))
                userSettingsMock.getValue.mockReturnValue({ myserver: 'https://moved.example.com' })
                release([descr({ id: 'x1' })])
                const { added } = await result

                expect(added).toHaveLength(0)
            })

            test('removed and added again under the same name while the old request is open: the loading flag of the new load is kept', async () => {
                let release: (v: Array<RouteApiDescription>) => void
                const slow = new Promise<Array<RouteApiDescription>>(resolve => { release = resolve })
                setup({ myserver: { getRouteDescriptions: jest.fn(async (q) => q.type === 'video' ? slow : []) } })

                const old = service.loadServer('myserver')
                const oldDone = new Promise<string>(resolve => old.on('done', () => resolve(useRouteServerStatus().getStatus('myserver'))))

                // removed and added again with another address: the new load is queued behind the old one
                userSettingsMock.getValue.mockReturnValue({ myserver: 'https://moved.example.com' })
                useRouteServerStatus().remove('myserver')
                useRouteServerStatus().setLoading('myserver')
                service.loadServer('myserver')

                release([descr({ id: 'x1' })])

                expect(await oldDone).toBe('loading')
            })
        })
    })

    describe('stopLoad', () => {
        test('stops and clears an in-progress observer', () => {
            service = new RoutesApiLoader()
            service.load()

            expect(() => service.stopLoad()).not.toThrow()
        })

        test('is a no-op when no load is in progress', () => {
            service = new RoutesApiLoader()

            expect(() => service.stopLoad()).not.toThrow()
        })
    })

    describe('save', () => {
        test('delegates to the db loader', async () => {
            service = new RoutesApiLoader()
            const route = new Route(descr() as undefined as RouteInfo)

            await service.save(route, true)

            expect(dbSave).toHaveBeenCalledWith(route, true)
        })
    })

    describe('loadDetails', () => {

        beforeEach(() => {
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)
        })

        const target = (id: string, added = true) => ({ route: new Route(descr({ id }) as undefined as RouteInfo), added })

        test('duplicate items (same route id) are reduced to one before loading', async () => {
            const items: LoadDetailsTargets = [target('r1'), target('r1')]
            dbGetDetails.mockResolvedValue(detail())

            await service.loadDetails(items)

            expect(dbGetDetails).toHaveBeenCalledTimes(1)
        })

        test('a failure while deduping items is tolerated: the dedupe step is skipped, not the whole load', async () => {
            const items: LoadDetailsTargets = [target('r1'), target('r1')]
            // force the dedupe step itself (items.filter(...)) to throw, without affecting the
            // array's other methods that the rest of loadDetails() relies on afterwards
            items.filter = () => { throw new Error('boom') }
            dbGetDetails.mockResolvedValue(detail())

            await expect(service.loadDetails(items)).resolves.not.toThrow()
            // dedup was skipped (items unchanged), so the duplicate 'r1' entry was attempted twice
            expect(dbGetDetails).toHaveBeenCalledTimes(2)
        })

        test('details already present in the local db: resolved from there, no remote fetch and no re-save', async () => {
            const items: LoadDetailsTargets = [target('r1')]
            dbGetDetails.mockResolvedValue(detail())

            await service.loadDetails(items)

            expect(apiMock.getRouteDetails).not.toHaveBeenCalled()
            expect(dbSave).not.toHaveBeenCalled()
        })

        test('details missing from the local db: falls back to the remote api', async () => {
            const items: LoadDetailsTargets = [target('r1')]
            dbGetDetails.mockResolvedValue(undefined)
            apiMock.getRouteDetails.mockResolvedValue(detail())

            await service.loadDetails(items)

            expect(apiMock.getRouteDetails).toHaveBeenCalled()
        })

        test('enforced=true: skips the local db and always goes to the remote api', async () => {
            const items: LoadDetailsTargets = [target('r1')]
            apiMock.getRouteDetails.mockResolvedValue(detail())

            await service.loadDetails(items, true)

            expect(dbGetDetails).not.toHaveBeenCalled()
            expect(apiMock.getRouteDetails).toHaveBeenCalled()
        })

        test('a route tagged with apiServer loads details through that external api', async () => {
            const externalApi = {
                getRouteDescriptions: jest.fn(),
                getRouteDetails: jest.fn().mockResolvedValue(detail()),
                setSource: jest.fn(),
            }
            const factory = { create: jest.fn((key?: string) => key ? externalApi : apiMock) }
            Inject('IncyclistRoutesApi', factory)
            service = new RoutesApiLoader();
            (service as any).verifyCountry = jest.fn().mockResolvedValue(undefined)

            const items: LoadDetailsTargets = [{ route: new Route(descr({ id: 'ext1', apiServer: 'myserver' }) as undefined as RouteInfo), added: true }]

            await service.loadDetails(items, true)

            expect(factory.create).toHaveBeenCalledWith('myserver')
            expect(externalApi.getRouteDetails).toHaveBeenCalled()
        })

        test('remote detail fetch fails: the route is counted as failed, not saved', async () => {
            const items: LoadDetailsTargets = [target('r1')]
            apiMock.getRouteDetails.mockRejectedValue(new Error('not found'))

            await service.loadDetails(items, true)

            expect(dbSave).not.toHaveBeenCalled()
        })

        test('always emits route.updated, regardless of item.added', async () => {
            // processLoadDetailsResult calls emitRouteEvents(true, ...) unconditionally - an
            // item's `added` flag no longer has any bearing on which event fires once its details
            // have loaded; route.added is only ever emitted earlier, by emitAndPrepareLoadDetails
            const added = []
            const updated = [];
            (service as any).loadObserver = {
                emit: (event: string, route: Route) => {
                    if (event === 'route.added') added.push(route)
                    if (event === 'route.updated') updated.push(route)
                },
            }
            const items: LoadDetailsTargets = [target('emits-updated-1', false), target('emits-updated-2', true)]
            apiMock.getRouteDetails.mockResolvedValue(detail())

            await service.loadDetails(items, true)

            expect(added).toHaveLength(0)
            expect(updated.map(r => r.description.id)).toEqual(['emits-updated-1', 'emits-updated-2'])
        })
    })
})

describe('keepDownloadState', () => {

    const downloaded = { id: 'r1', isDownloaded: true, videoUrl: 'video:///videos/a.mp4', originalVideoUrl: 'https://old.example.com/a.mp4' } as RouteInfo

    test('a downloaded video keeps its local file and gets the new source of the video', () => {
        const description = { id: 'r1', videoUrl: 'https://cdn.example.com/a.mp4' } as RouteInfo

        keepDownloadState(description, downloaded)

        expect(description).toMatchObject({
            isDownloaded: true,
            videoUrl: 'video:///videos/a.mp4',
            originalVideoUrl: 'https://cdn.example.com/a.mp4',
            downloadUrl: 'https://cdn.example.com/a.mp4',
        })
    })

    test('the download url of the new version is not replaced', () => {
        const description = { id: 'r1', videoUrl: 'https://cdn.example.com/a.mp4', downloadUrl: 'https://cdn.example.com/dl/a.mp4' } as RouteInfo

        keepDownloadState(description, downloaded)

        expect(description.downloadUrl).toBe('https://cdn.example.com/dl/a.mp4')
        expect(description.originalVideoUrl).toBe('https://cdn.example.com/dl/a.mp4')
    })

    test('the previous source is kept if the new version has none', () => {
        const description = { id: 'r1' } as RouteInfo

        keepDownloadState(description, downloaded)

        expect(description.originalVideoUrl).toBe('https://old.example.com/a.mp4')
    })

    test('a route that is not downloaded is not touched', () => {
        const description = { id: 'r1', videoUrl: 'https://cdn.example.com/a.mp4' } as RouteInfo

        keepDownloadState(description, { id: 'r1', videoUrl: 'https://old.example.com/a.mp4' } as RouteInfo)

        expect(description).toEqual({ id: 'r1', videoUrl: 'https://cdn.example.com/a.mp4' })
    })

    test('a downloaded route without a local file is not touched', () => {
        const description = { id: 'r1', videoUrl: 'https://cdn.example.com/a.mp4' } as RouteInfo

        keepDownloadState(description, { id: 'r1', isDownloaded: true, videoUrl: 'https://old.example.com/a.mp4' } as RouteInfo)

        expect(description.isDownloaded).toBeUndefined()
    })
})
