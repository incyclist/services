import { EventEmitter } from 'node:events'
import path from 'path'
import { getBindings } from '../../api'
import { Inject } from '../../base/decorators'
import { Route } from '../base/model/route'
import { RouteDownloadService } from './service'
import { ActiveDownload, DownloadObserver } from './types'

describe('RouteDownloadService: download recovery', () => {

    const oldUrl = 'https://cdn.example.com/routes/v1/FR_Galibier.mp4'
    const newUrl = 'https://cdn.example.com/routes/v2/FR_Galibier_v2.mp4'
    const dir = '/videos'
    const DAY = 24 * 3600 * 1000

    let service: RouteDownloadService
    let persisted: Record<string, any>
    let session: EventEmitter & { start: jest.Mock, stop: jest.Mock, id?: string }
    let downloadManager: Record<string, jest.Mock>
    let unlink: jest.Mock

    const AppStateMock = {
        getPersistedState: (key: string) => persisted[key],
        setPersistedState: (key: string, value: any) => { persisted[key] = value },
    }

    const createRoute = (id: string, videoUrl = newUrl) => new Route({ id, title: `Route ${id}`, hasVideo: true, videoUrl, version: 2 } as any)

    const createRecord = (extra: Partial<ActiveDownload> = {}): ActiveDownload =>
        ({ routeId: 'r1', version: 1, file: 'FR_Galibier.mp4', url: oldUrl, started: Date.now() - 1000, sessionId: 's1', ...extra })

    const records = (): ActiveDownload[] => persisted['downloads.active'] ?? []

    const download = async (route: Route) => {
        const observer = new DownloadObserver(Promise.resolve())
        const emit = jest.spyOn(observer, 'emit')
        await service['downloadRoute'](route, dir, observer)
        return { observer, emit }
    }

    const recover = (result: 'started' | 'missing' | 'later' = 'started') => {
        const start = jest.fn().mockResolvedValue(result)
        return { start, done: service.recoverDownloads(start) }
    }

    beforeEach(() => {
        persisted = {}
        session = new EventEmitter() as any
        session.start = jest.fn()
        session.stop = jest.fn()
        unlink = jest.fn().mockResolvedValue(undefined)
        downloadManager = {
            createSession: jest.fn(() => session),
            getVideoDir: jest.fn(() => dir),
            hasPartFile: jest.fn(() => true),
        }
        getBindings().path = path
        getBindings().fs = { existsFile: jest.fn().mockResolvedValue(false), unlink } as any
        getBindings().downloadManager = downloadManager as any
        getBindings().appInfo = { getChannel: () => 'mobile' } as any
        service = new RouteDownloadService()
        Inject('AppState', AppStateMock)
    })

    afterEach(() => {
        Inject('AppState', null)
        getBindings().path = undefined
        getBindings().fs = undefined
        getBindings().downloadManager = undefined
        getBindings().appInfo = undefined
        service?.reset?.()
        jest.restoreAllMocks()
    })

    describe('records', () => {

        test('a started download is recorded with its target file relative to the video folder', async () => {
            session.id = 'task-1'
            await download(createRoute('r1'))

            expect(service.getCurrentDownloads()).toEqual([
                { routeId: 'r1', version: 2, file: 'FR_Galibier_v2.mp4', url: newUrl, started: expect.any(Number), sessionId: 'task-1' }
            ])
        })

        test('the record is removed when the download is done', async () => {
            await download(createRoute('r1'))
            expect(records()).toHaveLength(1)

            session.emit('done')

            expect(records()).toHaveLength(0)
        })

        test('the record is removed when the download fails', async () => {
            const { observer } = await download(createRoute('r1'))
            observer.on('error', () => undefined)

            session.emit('error', new Error('network'))

            expect(records()).toHaveLength(0)
        })

        test('the record is removed when the download is stopped', async () => {
            const { observer } = await download(createRoute('r1'))

            observer.emit('stopped')

            expect(records()).toHaveLength(0)
        })

        test('a new start of a route replaces its record', async () => {
            persisted['downloads.active'] = [createRecord({ routeId: 'r1', url: 'https://old/x.mp4' })]
            await download(createRoute('r1'))

            expect(records()).toHaveLength(1)
            expect(records()[0].url).toBe(newUrl)
        })

        test('at most 20 records are kept, the oldest are dropped together with their partial file', async () => {
            persisted['downloads.active'] = Array.from({ length: 20 }, (_, i) => createRecord({ routeId: `o${i}`, file: `old${i}.mp4` }))

            await download(createRoute('r1'))
            await new Promise(resolve => setImmediate(resolve))

            expect(records()).toHaveLength(20)
            expect(records().map(r => r.routeId)).not.toContain('o0')
            expect(records().at(-1)?.routeId).toBe('r1')
            expect(unlink).toHaveBeenCalledWith('/videos/old0.mp4.part')
        })

        test('getCurrentDownloads() ignores malformed entries and returns copies', () => {
            persisted['downloads.active'] = [createRecord(), { routeId: 5 }, null]

            const current = service.getCurrentDownloads()
            expect(current).toHaveLength(1)

            current[0].file = 'changed'
            expect(service.getCurrentDownloads()[0].file).toBe('FR_Galibier.mp4')
        })

        test('forgetDownload() removes the record of a deleted route', () => {
            persisted['downloads.active'] = [createRecord()]

            service.forgetDownload(createRoute('r1'))

            expect(records()).toHaveLength(0)
        })
    })

    describe('recoverDownloads', () => {

        test('starts the download of the route of each record', async () => {
            persisted['downloads.active'] = [createRecord(), createRecord({ routeId: 'r2', file: 'b.mp4' })]
            const { start, done } = recover()

            await expect(done).resolves.toEqual(['r1', 'r2'])
            expect(start).toHaveBeenCalledWith('r1')
            expect(start).toHaveBeenCalledWith('r2')
            expect(records()).toHaveLength(2)
        })

        test('an expired record is dropped together with its partial file', async () => {
            persisted['downloads.active'] = [createRecord({ started: Date.now() - 15 * DAY })]
            const { start, done } = recover()

            await expect(done).resolves.toEqual([])
            expect(start).not.toHaveBeenCalled()
            expect(records()).toHaveLength(0)
            expect(unlink).toHaveBeenCalledWith('/videos/FR_Galibier.mp4.part')
        })

        test('the record of a route that does not exist any more is dropped', async () => {
            persisted['downloads.active'] = [createRecord()]
            const { done } = recover('missing')

            await expect(done).resolves.toEqual([])
            expect(records()).toHaveLength(0)
            expect(unlink).toHaveBeenCalledWith('/videos/FR_Galibier.mp4.part')
        })

        test('the record of a route that is not ready is kept', async () => {
            persisted['downloads.active'] = [createRecord()]
            const { done } = recover('later')

            await expect(done).resolves.toEqual([])
            expect(records()).toHaveLength(1)
            expect(unlink).not.toHaveBeenCalled()
        })

        test('a failure to start one route does not affect the next record and keeps its record', async () => {
            persisted['downloads.active'] = [createRecord(), createRecord({ routeId: 'r2', file: 'b.mp4' })]
            const start = jest.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue('started')

            await expect(service.recoverDownloads(start)).resolves.toEqual(['r2'])
            expect(records().map(r => r.routeId)).toEqual(['r1', 'r2'])
        })

        test('a route is recovered only once per app start', async () => {
            persisted['downloads.active'] = [createRecord()]
            const first = recover()
            await first.done
            const second = recover()

            await expect(second.done).resolves.toEqual([])
            expect(second.start).not.toHaveBeenCalled()
        })

        test('concurrent calls share one recovery', async () => {
            persisted['downloads.active'] = [createRecord()]
            const first = recover()
            const second = recover()

            await Promise.all([first.done, second.done])
            expect(first.start).toHaveBeenCalledTimes(1)
            expect(second.start).not.toHaveBeenCalled()
        })
    })

    describe('the recovered download', () => {

        const recovering = async (record: ActiveDownload, route = createRoute('r1')) => {
            persisted['downloads.active'] = [record]
            await recover().done
            return download(route)
        }

        test('url unchanged: the session of the earlier run is taken up', async () => {
            const restored = Object.assign(new EventEmitter(), { start: jest.fn(), stop: jest.fn(), id: 's1' })
            downloadManager.supportsResume = jest.fn(() => true)
            downloadManager.restoreSession = jest.fn(() => restored)

            await recovering(createRecord({ url: newUrl, file: 'FR_Galibier_v2.mp4' }))

            expect(downloadManager.restoreSession).toHaveBeenCalledWith('s1', '/videos/FR_Galibier_v2.mp4')
            expect(downloadManager.createSession).not.toHaveBeenCalled()
            expect(restored.start).toHaveBeenCalled()
        })

        test('url unchanged, no live session, finished file: the download is started again and the binding finalizes it', async () => {
            downloadManager.supportsResume = jest.fn(() => true)
            downloadManager.restoreSession = jest.fn(() => undefined)
            downloadManager.getPartState = jest.fn().mockResolvedValue('complete')

            await recovering(createRecord({ url: newUrl, file: 'FR_Galibier_v2.mp4' }))

            expect(downloadManager.createSession).toHaveBeenCalledWith(newUrl, '/videos/FR_Galibier_v2.mp4')
            expect(unlink).not.toHaveBeenCalled()
        })

        test('url changed, file complete: it is finalized under its original name and the route is linked to it', async () => {
            downloadManager.getPartState = jest.fn().mockResolvedValue('complete')
            session.start = jest.fn(() => { session.emit('done') })

            const { emit } = await recovering(createRecord())

            expect(downloadManager.getPartState).toHaveBeenCalledWith('/videos/FR_Galibier.mp4', oldUrl)
            expect(downloadManager.createSession).toHaveBeenCalledWith(oldUrl, '/videos/FR_Galibier.mp4')
            expect(emit).toHaveBeenCalledWith('done', 'video:///videos/FR_Galibier.mp4')
            expect(unlink).not.toHaveBeenCalled()
        })

        test('url changed, file partial: the partial file is removed and the video is downloaded from the current url', async () => {
            downloadManager.getPartState = jest.fn().mockResolvedValue('partial')

            await recovering(createRecord())

            expect(unlink).toHaveBeenCalledWith('/videos/FR_Galibier.mp4.part')
            expect(downloadManager.createSession).toHaveBeenCalledWith(newUrl, '/videos/FR_Galibier_v2.mp4')
            expect(records()[0]).toEqual(expect.objectContaining({ routeId: 'r1', url: newUrl }))
        })

        test('url changed, the binding can not tell: the partial file is removed and the video is downloaded again', async () => {
            await recovering(createRecord())

            expect(unlink).toHaveBeenCalledWith('/videos/FR_Galibier.mp4.part')
            expect(downloadManager.createSession).toHaveBeenCalledWith(newUrl, '/videos/FR_Galibier_v2.mp4')
        })

        test('url changed, uses deletePart() of the binding if it has one', async () => {
            downloadManager.deletePart = jest.fn().mockResolvedValue(undefined)

            await recovering(createRecord())

            expect(downloadManager.deletePart).toHaveBeenCalledWith('/videos/FR_Galibier.mp4')
            expect(unlink).not.toHaveBeenCalled()
        })

        test('a binding that writes to the target directly: the incomplete target is removed', async () => {
            downloadManager.hasPartFile = jest.fn(() => false)

            await recovering(createRecord({ url: newUrl, file: 'FR_Galibier_v2.mp4' }))

            expect(unlink).toHaveBeenCalledWith('/videos/FR_Galibier_v2.mp4')
            expect(downloadManager.createSession).toHaveBeenCalledWith(newUrl, '/videos/FR_Galibier_v2.mp4')
        })

        test('a binding that writes to the target directly: an incomplete file at the target is removed, not taken as a finished download', async () => {
            downloadManager.hasPartFile = jest.fn(() => false)
            const existsFile = jest.fn().mockResolvedValue(true)
            getBindings().fs = { existsFile, unlink: unlink.mockImplementation(async () => { existsFile.mockResolvedValue(false) }) } as any
            session.start = jest.fn(() => { session.emit('done') })

            const { emit } = await recovering(createRecord({ url: newUrl, file: 'FR_Galibier_v2.mp4' }))

            expect(unlink).toHaveBeenCalledWith('/videos/FR_Galibier_v2.mp4')
            expect(downloadManager.createSession).toHaveBeenCalledWith(newUrl, '/videos/FR_Galibier_v2.mp4')
            expect(emit).toHaveBeenCalledWith('done', 'video:///videos/FR_Galibier_v2.mp4')
        })

        test('a file at the target without a record is still taken as a finished download', async () => {
            getBindings().fs = { existsFile: jest.fn().mockResolvedValue(true), unlink } as any

            const { emit } = await download(createRoute('r1'))

            expect(downloadManager.createSession).not.toHaveBeenCalled()
            expect(emit).toHaveBeenCalledWith('done', 'video:///videos/FR_Galibier_v2.mp4')
        })

        test('a binding without hasPartFile does not crash a download that is stopped', async () => {
            delete downloadManager.hasPartFile
            const route = createRoute('r1')

            await expect(service['deleteIncompleteFile'](route, dir)).resolves.toBeUndefined()
            expect(unlink).toHaveBeenCalledWith('/videos/FR_Galibier_v2.mp4')
        })

        test('a route without a pending recovery is downloaded as before', async () => {
            await download(createRoute('r1'))

            expect(downloadManager.createSession).toHaveBeenCalledWith(newUrl, '/videos/FR_Galibier_v2.mp4')
            expect(unlink).not.toHaveBeenCalled()
        })
    })
})
