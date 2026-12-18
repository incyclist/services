import { RouteCard } from "./RouteCard";
import * as RouteListModule from "../service";
import { getBindings } from "../../../api";
import { Inject } from "../../../base/decorators";
import { Route } from "../../base/model/route";
import { RouteInfo } from "../../base/types";
import { ContainerPathService } from "../../../fileaccess/container/service";

const OLD = '11111111-2222-3333-4444-555555555555'
const NEW = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE'
const FOLDER = `/var/mobile/Containers/Data/Application/${NEW}/Documents/videos`
const REMOTE = 'https://videos.incyclist.com/DE_Arnbach.mp4'

describe('RouteCard - iOS container change', () => {

    const existsFile = jest.fn()
    let routeList: { logEvent: jest.Mock, getRouteDetails: jest.Mock, getCard: jest.Mock }
    let containerPaths: { isRepairing: jest.Mock, whenRepaired: jest.Mock, prioritise: jest.Mock, rebaseOnRead: jest.Mock }

    // a route whose download has been reset by the preload self-heal
    const createCard = (info: Partial<RouteInfo> = {}) => {
        const card = new RouteCard(new Route({
            id: 'arnbach', title: 'Arnbach', hasVideo: true, isLocal: false, requiresDownload: true, isDownloaded: false,
            videoUrl: REMOTE, originalVideoUrl: REMOTE, downloadUrl: REMOTE, ...info
        } as RouteInfo))
        card.getData().details = { video: { url: REMOTE } } as any
        jest.spyOn(card, 'save').mockResolvedValue()
        jest.spyOn(card, 'emitUpdate').mockImplementation(() => {})
        return card
    }

    beforeEach(() => {
        existsFile.mockReset()
        getBindings().fs = { existsFile } as any
        routeList = { logEvent: jest.fn(), getRouteDetails: jest.fn(), getCard: jest.fn() }
        jest.spyOn(RouteListModule, 'getRouteList').mockReturnValue(routeList as any)
        containerPaths = {
            isRepairing: jest.fn(() => false),
            whenRepaired: jest.fn(() => Promise.resolve()),
            prioritise: jest.fn(),
            rebaseOnRead: jest.fn((v: string) => v)
        }
        Inject('ContainerPaths', containerPaths)
    })

    afterEach(() => {
        Inject('ContainerPaths', null)
        jest.restoreAllMocks()
    })

    describe('relocateDownload', () => {
        test('restores a reset download whose file is still in the download folder', async () => {
            existsFile.mockResolvedValue(true)
            const card = createCard()

            expect(await card.relocateDownload(FOLDER)).toBe(true)

            const descr = card.getRouteDescription()
            expect(existsFile).toHaveBeenCalledWith(`${FOLDER}/DE_Arnbach.mp4`)
            expect(descr.isDownloaded).toBe(true)
            expect(descr.videoUrl).toBe(`video://${FOLDER}/DE_Arnbach.mp4`)
            expect(card.getRouteData().video.url).toBe(`video://${FOLDER}/DE_Arnbach.mp4`)
            expect(descr.originalVideoUrl).toBe(REMOTE)
            expect(card.save).toHaveBeenCalled()
            expect(card.emitUpdate).toHaveBeenCalled()
            expect(routeList.logEvent).toHaveBeenCalledWith({ message: 'preload route updated', route: 'Arnbach', reason: 'download relocated' })
        })

        test('restores a route that only has a downloadUrl', async () => {
            existsFile.mockResolvedValue(true)
            const card = createCard({ originalVideoUrl: undefined })

            expect(await card.relocateDownload(FOLDER)).toBe(true)
            expect(card.getRouteDescription().isDownloaded).toBe(true)
        })

        test('loads the details first if they are not loaded yet', async () => {
            existsFile.mockResolvedValue(true)
            const card = createCard()
            card.getData().details = undefined
            routeList.getRouteDetails.mockImplementation(async () => { card.getData().details = { video: { url: REMOTE } } as any })

            expect(await card.relocateDownload(FOLDER)).toBe(true)
            expect(routeList.getRouteDetails).toHaveBeenCalledWith('arnbach')
            expect(card.getRouteData().video.url).toBe(`video://${FOLDER}/DE_Arnbach.mp4`)
        })

        test('leaves the route unchanged if no file with that name is in the folder', async () => {
            existsFile.mockResolvedValue(false)
            const card = createCard()

            expect(await card.relocateDownload(FOLDER)).toBe(false)
            expect(card.getRouteDescription().isDownloaded).toBe(false)
            expect(card.save).not.toHaveBeenCalled()
        })

        describe('verified against the size on the server', () => {
            const stat = jest.fn()
            const head = (size:string|null) => jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, headers: { get: () => size } } as any)

            beforeEach(() => {
                stat.mockReset()
                getBindings().fs = { existsFile, stat } as any
                existsFile.mockResolvedValue(true)
            })

            test('restores the download if the file has the size of the video', async () => {
                stat.mockResolvedValue({ size: 5000 })
                head('5000')
                const card = createCard()

                expect(await card.relocateDownload(FOLDER, true)).toBe(true)
                expect(card.getRouteDescription().isDownloaded).toBe(true)
            })

            test('leaves a partial file alone', async () => {
                stat.mockResolvedValue({ size: 2000 })
                head('5000')
                const card = createCard()

                expect(await card.relocateDownload(FOLDER, true)).toBe(false)
                expect(card.getRouteDescription().isDownloaded).toBe(false)
                expect(card.save).not.toHaveBeenCalled()
                expect(routeList.logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'download not recovered', reason: 'size-mismatch', localSize: 2000, remoteSize: 5000 }))
            })

            test('leaves the file alone if the server does not tell the size', async () => {
                stat.mockResolvedValue({ size: 5000 })
                head(null)

                expect(await createCard().relocateDownload(FOLDER, true)).toBe(false)
                expect(routeList.logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'download not recovered', reason: 'remote-size-unknown' }))
            })

            test('names the reason if the server answers with an error', async () => {
                stat.mockResolvedValue({ size: 5000 })
                jest.spyOn(global, 'fetch').mockResolvedValue({ ok: false, status: 403, headers: { get: () => null } } as any)

                expect(await createCard().relocateDownload(FOLDER, true)).toBe(false)
                expect(routeList.logEvent).toHaveBeenCalledWith(expect.objectContaining({ reason: 'http-403' }))
            })
        })

        test('a route that only has its server url in videoUrl is restored from the folder', async () => {
            getBindings().fs = { existsFile, stat: jest.fn().mockResolvedValue({ size: 5000 }) } as any
            existsFile.mockResolvedValue(true)
            jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, headers: { get: () => '5000' } } as any)
            const card = createCard({ originalVideoUrl: undefined, downloadUrl: undefined })

            expect(card.getDownloadFileName()).toBe('DE_Arnbach.mp4')
            expect(await card.relocateDownload(FOLDER, true)).toBe(true)
            expect(card.getRouteDescription().isDownloaded).toBe(true)
            expect(card.getRouteDescription().originalVideoUrl).toBe(REMOTE)
        })

        test('a route that is shared by another computer or is local is not restored from the folder', () => {
            expect(createCard({ linkShared: true }).getDownloadFileName()).toBeUndefined()
            expect(createCard({ isLocal: true }).getDownloadFileName()).toBeUndefined()
        })

        test('a streamed route (no download required) is restored from the folder, too', async () => {
            getBindings().fs = { existsFile, stat: jest.fn().mockResolvedValue({ size: 5000 }) } as any
            existsFile.mockResolvedValue(true)
            jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, headers: { get: () => '5000' } } as any)
            const card = createCard({ requiresDownload: false, originalVideoUrl: undefined, downloadUrl: undefined })

            expect(await card.relocateDownload(FOLDER, true)).toBe(true)
        })

        test('getDownloadFileName: name of the file of a route that lost its download', () => {
            expect(createCard().getDownloadFileName()).toBe('DE_Arnbach.mp4')
            expect(createCard({ isDownloaded: true }).getDownloadFileName()).toBeUndefined()
        })

        test('ignores local routes and routes without remote source', async () => {
            existsFile.mockResolvedValue(true)

            expect(await createCard({ isLocal: true }).relocateDownload(FOLDER)).toBe(false)
            expect(await createCard({ downloadUrl: undefined, originalVideoUrl: undefined }).relocateDownload(FOLDER)).toBe(false)
            expect(await createCard({ isDownloaded: true }).relocateDownload(FOLDER)).toBe(false)
            expect(existsFile).not.toHaveBeenCalled()
        })
    })

    describe('repair pending', () => {
        test('a recovery candidate is checking, cannot start and is prioritised', async () => {
            containerPaths.isRepairing.mockReturnValue(true)
            let release: () => void = () => {}
            containerPaths.whenRepaired.mockReturnValue(new Promise<void>(done => { release = done }))
            const card = createCard()

            const props = card.openSettings()

            expect(props.repairing).toBe(true)
            expect(props.canStart).toBe(false)
            expect(props.videoChecking).toBe(true)
            expect(containerPaths.prioritise).toHaveBeenCalledWith('arnbach')

            let missing: boolean | undefined
            ;(props.videoMissing as Promise<boolean>).then(m => { missing = m })
            await Promise.resolve()
            expect(missing).toBeUndefined()

            release()
            await props.videoMissing
            expect(missing).toBe(false)
        })

        test('download is refused while the repair is pending', () => {
            containerPaths.isRepairing.mockReturnValue(true)
            const card = createCard()
            const download = jest.fn()
            jest.spyOn(card as any, 'getRouteDownload').mockReturnValue({ download })

            expect(card.download()).toBeUndefined()
            expect(download).not.toHaveBeenCalled()
        })

        test('after the repair the normal state is shown', () => {
            containerPaths.isRepairing.mockReturnValue(false)
            const card = createCard()

            const props = card.openSettings()

            expect(props.repairing).toBe(false)
            expect(containerPaths.prioritise).not.toHaveBeenCalled()
        })

        test('a downloaded route is not affected by a running repair', () => {
            containerPaths.isRepairing.mockReturnValue(true)
            const card = createCard({ isDownloaded: true, videoUrl: `video://${FOLDER}/DE_Arnbach.mp4` })

            expect(card.isRepairPending()).toBe(false)
            expect(card.openSettings().repairing).toBe(false)
        })
    })

    describe('read-time rebase', () => {
        test('a downloaded route with a stale container path is found, not missing', async () => {
            Inject('ContainerPaths', null)
            Inject('Bindings', { appInfo: { getOS: () => ({ platform: 'ios' }), getAppDir: () => `/var/mobile/Containers/Data/Application/${NEW}/Documents`, getChannel: () => 'mobile' } })
            existsFile.mockImplementation(async (path: string) => path === `${FOLDER}/DE_Arnbach.mp4`)
            const card = createCard({ isDownloaded: true, videoUrl: `video:///var/mobile/Containers/Data/Application/${OLD}/Documents/videos/DE_Arnbach.mp4` })

            try {
                expect(await card.videoExists()).toBe(true)
            }
            finally {
                Inject('Bindings', null)
                new ContainerPathService().reset()
            }
        })
    })
})
