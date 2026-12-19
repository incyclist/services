import { EventEmitter } from 'node:events'
import path from 'path'
import { getBindings } from '../../api'
import { Inject } from '../../base/decorators'
import { Route } from '../base/model/route'
import { RouteDownloadService } from './service'
import { DownloadObserver } from './types'

describe('RouteDownloadService', () => {

    describe('downloadRoute', () => {

        let service: RouteDownloadService

        afterEach(() => {
            getBindings().path = undefined
            getBindings().downloadManager = undefined
            service?.reset?.()
            jest.restoreAllMocks()
        })

        const createSession = () => {
            const session = new EventEmitter() as EventEmitter & { start: jest.Mock, stop: jest.Mock }
            session.start = jest.fn(() => { session.emit('done') })
            session.stop = jest.fn()
            return session
        }

        test('emits a well-formed 3-slash video:// URL for an absolute target path (mobile-style download)', async () => {
            // Mimics the mobile case: targetDir is an OS-absolute path
            // (RNFS.ExternalDirectoryPath + '/videos'), which previously produced
            // a malformed `video:////...` (4-slash) URL.
            const targetDir = '/storage/emulated/0/Android/data/com.incyclist.app/files/videos'
            const videoUrl = 'https://cdn.example.com/routes/FR_Galibier_Demo.mp4'

            const session = createSession()
            const downloadManager = { createSession: jest.fn(() => session) }

            getBindings().path = path
            getBindings().downloadManager = downloadManager as any

            service = new RouteDownloadService()

            const route = new Route({ id: 'r1', title: 'Test Route', hasVideo: true, videoUrl })
            const observer = new DownloadObserver(Promise.resolve())
            const emitSpy = jest.spyOn(observer, 'emit')

            await service['downloadRoute'](route, targetDir, observer)

            expect(emitSpy).toHaveBeenCalledWith('done', 'video:///storage/emulated/0/Android/data/com.incyclist.app/files/videos/FR_Galibier_Demo.mp4')

            const [, emittedUrl] = emitSpy.mock.calls.find(([event]) => event === 'done') ?? []
            expect((emittedUrl as string).match(/^video:\/+/)?.[0]).toBe('video:///')
        })

        test('emits a well-formed 2-slash video:// URL for a relative target path', async () => {
            const targetDir = './videos'
            const videoUrl = 'https://cdn.example.com/routes/FR_Galibier_Demo.mp4'

            const session = createSession()
            const downloadManager = { createSession: jest.fn(() => session) }

            getBindings().path = path
            getBindings().downloadManager = downloadManager as any

            service = new RouteDownloadService()

            const route = new Route({ id: 'r2', title: 'Test Route', hasVideo: true, videoUrl })
            const observer = new DownloadObserver(Promise.resolve())
            const emitSpy = jest.spyOn(observer, 'emit')

            await service['downloadRoute'](route, targetDir, observer)

            const [, emittedUrl] = emitSpy.mock.calls.find(([event]) => event === 'done') ?? []
            expect(emittedUrl).toBe('video://videos/FR_Galibier_Demo.mp4')
        })

        test('the error log of a download without a parsable URL contains no linkIds of paired computers', async () => {
            getBindings().path = { parse: () => undefined, join: path.join } as any
            service = new RouteDownloadService()
            const logSpy = jest.spyOn(service as any, 'logEvent').mockImplementation(() => undefined)

            const route = new Route({ id: 'r3', title: 'Test Route', hasVideo: true, videoUrl: 'https://cdn/x.mp4', linkSources: ['secret-link-id'], points: [] } as any)
            const observer = new DownloadObserver(Promise.resolve())
            observer.on('error', () => undefined)
            await service['downloadRoute'](route, './videos', observer)

            expect(logSpy).toHaveBeenCalledWith(expect.objectContaining({ message: 'no URL specified' }))
            expect(JSON.stringify(logSpy.mock.calls)).not.toContain('secret-link-id')
            expect(JSON.stringify(logSpy.mock.calls)).not.toContain('linkSources')
        })

        describe('source and existing file', () => {
            const url = 'https://cdn.example.com/routes/FR_Galibier_Demo.mp4'
            const setup = (fs: any) => {
                const session = createSession()
                const downloadManager = { createSession: jest.fn(() => session) }
                getBindings().path = path
                getBindings().fs = fs
                getBindings().downloadManager = downloadManager as any
                service = new RouteDownloadService()
                return downloadManager
            }

            afterEach(() => { getBindings().fs = undefined })

            test('a route that lost its remote source is downloaded from the original source, not from the local file', async () => {
                const downloadManager = setup(undefined)
                const route = new Route({ id: 'r4', title: 'T', hasVideo: true, videoUrl: 'video:///old/FR_Galibier_Demo.mp4', originalVideoUrl: url } as any)
                const observer = new DownloadObserver(Promise.resolve())

                await service['downloadRoute'](route, './videos', observer)

                expect(downloadManager.createSession).toHaveBeenCalledWith(url, 'videos/FR_Galibier_Demo.mp4')
            })

            test('a file in the download folder is taken without downloading it again', async () => {
                const downloadManager = setup({ existsFile: jest.fn().mockResolvedValue(true) })
                const route = new Route({ id: 'r5', title: 'T', hasVideo: true, videoUrl: url } as any)
                const observer = new DownloadObserver(Promise.resolve())
                const emitSpy = jest.spyOn(observer, 'emit')

                await service['downloadRoute'](route, './videos', observer)

                expect(downloadManager.createSession).not.toHaveBeenCalled()
                expect(emitSpy).toHaveBeenCalledWith('done', 'video://videos/FR_Galibier_Demo.mp4')
            })

            test('no file in the download folder: the video is downloaded', async () => {
                const downloadManager = setup({ existsFile: jest.fn().mockResolvedValue(false) })
                const route = new Route({ id: 'r8', title: 'T', hasVideo: true, videoUrl: url } as any)

                await service['downloadRoute'](route, './videos', new DownloadObserver(Promise.resolve()))

                expect(downloadManager.createSession).toHaveBeenCalled()
            })
        })

    })

    describe('deleteIncompleteFile', () => {
        let service: RouteDownloadService
        const unlink = jest.fn().mockResolvedValue(undefined)
        const route = new Route({ id: 'r9', title: 'T', hasVideo: true, videoUrl: 'https://cdn.example.com/routes/a.mp4' } as any)

        beforeEach(() => {
            getBindings().path = path
            getBindings().fs = { unlink } as any
            service = new RouteDownloadService()
        })

        afterEach(() => {
            getBindings().path = undefined
            getBindings().fs = undefined
            getBindings().downloadManager = undefined
            service?.reset?.()
            unlink.mockClear()
        })

        test('removes the file of an app that writes to the target directly', async () => {
            getBindings().downloadManager = { createSession: jest.fn(), hasPartFile: () => false } as any

            await service['deleteIncompleteFile'](route, './videos')

            expect(unlink).toHaveBeenCalledWith('videos/a.mp4')
        })

        test('keeps the file of an app that downloads to a temporary file', async () => {
            getBindings().downloadManager = { createSession: jest.fn(), hasPartFile: () => true } as any

            await service['deleteIncompleteFile'](route, './videos')

            expect(unlink).not.toHaveBeenCalled()
        })

        describe('a file that cannot be removed', () => {
            const persisted:Record<string,any> = {}

            beforeEach(() => {
                jest.useFakeTimers()
                Object.keys(persisted).forEach( k => delete persisted[k] )
                Inject('AppState', { getPersistedState: (k:string) => persisted[k], setPersistedState: (k:string,v:any) => { persisted[k] = v } })
                getBindings().downloadManager = { createSession: jest.fn(), hasPartFile: () => false } as any
            })

            afterEach(() => {
                jest.useRealTimers()
                Inject('AppState', null)
            })

            const run = async () => {
                const promise = service['deleteIncompleteFile'](route, './videos')
                await jest.runAllTimersAsync()
                await promise
            }

            test('is removed by a second attempt', async () => {
                unlink.mockRejectedValueOnce(Object.assign(new Error('EPERM'), {code:'EPERM'}))

                await run()

                expect(unlink).toHaveBeenCalledTimes(2)
                expect(service.isIncomplete('videos/a.mp4')).toBe(false)
            })

            test('is remembered as incomplete if it stays', async () => {
                unlink.mockRejectedValue(Object.assign(new Error('EPERM'), {code:'EPERM'}))
                const logError = jest.spyOn(service as any, 'logError')

                await run()

                expect(unlink).toHaveBeenCalledTimes(2)
                expect(service.isIncomplete('videos/a.mp4')).toBe(true)
                expect(logError).not.toHaveBeenCalled()
                unlink.mockResolvedValue(undefined)
            })

            test('a file that is already gone is not remembered', async () => {
                unlink.mockRejectedValueOnce(Object.assign(new Error('ENOENT'), {code:'ENOENT'}))

                await run()

                expect(unlink).toHaveBeenCalledTimes(1)
                expect(service.isIncomplete('videos/a.mp4')).toBe(false)
            })

            test('a download does not take over such a file as a finished video', async () => {
                persisted['downloads.incomplete'] = ['a.mp4']
                const createSession = jest.fn(() => { const s = new EventEmitter() as any; s.start = jest.fn(); return s })
                getBindings().downloadManager = { createSession, hasPartFile: () => false } as any
                getBindings().fs = { existsFile: jest.fn().mockResolvedValue(true), unlink } as any

                await service['downloadRoute'](route, './videos', new DownloadObserver(Promise.resolve()))

                expect(createSession).toHaveBeenCalled()
            })
        })
    })

    // a completed/failed download was never pruned from `this.downloads` (only stopDownload()
    // removed an entry) - getActiveDownloads() kept returning dead entries indefinitely,
    // resurfacing as a "ghost" 0%-progress download on the next page open/resume.
    describe('download() registry pruning', () => {

        let service: RouteDownloadService

        afterEach(() => {
            service?.reset?.()
            jest.restoreAllMocks()
        })

        const routeWithId = (id: string) => new Route({ id, title: `Route ${id}`, hasVideo: true, videoUrl: 'https://cdn.example.com/route.mp4' })

        test('a route is removed from getActiveDownloads() once its download observer emits \'done\'', () => {
            service = new RouteDownloadService()
            ;(service as any)._download = jest.fn().mockResolvedValue(undefined)

            const route = routeWithId('r1')
            const observer = service.download(route)

            expect(service.getActiveDownloads().map(d => d.route.description.id)).toContain('r1')

            observer.emit('done', 'video:///tmp/route.mp4')

            expect(service.getActiveDownloads().map(d => d.route.description.id)).not.toContain('r1')
        })

        test('a route is removed from getActiveDownloads() once its download observer emits \'error\'', () => {
            service = new RouteDownloadService()
            ;(service as any)._download = jest.fn().mockResolvedValue(undefined)

            const route = routeWithId('r2')
            const observer = service.download(route)

            observer.emit('error', new Error('network error'))

            expect(service.getActiveDownloads().map(d => d.route.description.id)).not.toContain('r2')
        })

        test('a route already removed by stopDownload() is not double-removed / does not throw when its observer later emits \'done\'', () => {
            service = new RouteDownloadService()
            ;(service as any)._download = jest.fn().mockResolvedValue(undefined)

            const route = routeWithId('r3')
            const observer = service.download(route)

            service.stopDownload(route)
            expect(() => observer.emit('done', 'video:///tmp/route.mp4')).not.toThrow()
            expect(service.getActiveDownloads()).toEqual([])
        })
    })

})
