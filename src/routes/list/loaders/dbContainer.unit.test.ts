import { RoutesDbLoader } from './db'
import { rebaseContainerPath, rebaseRecord } from '../../../fileaccess/container/utils'

const OLD = '11111111-2222-3333-4444-555555555555'
const NEW = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE'
const stale = `video:///var/mobile/Containers/Data/Application/${OLD}/Documents/videos/a.mp4`
const rebase = (record: unknown) => rebaseRecord(record, v => rebaseContainerPath(v, NEW))

describe('RoutesDbLoader.rebaseStoredPaths', () => {

    let loader: any
    let details: Record<string, any>

    beforeEach(() => {
        loader = new RoutesDbLoader()
        details = {
            a: { title: 'A', points: [], video: { url: stale } },
            b: { title: 'B', points: [], video: { url: 'https://videos.incyclist.com/b.mp4' } },
        }
        loader.routeDescriptions = [
            { id: 'a', hasVideo: true, videoUrl: stale, isDownloaded: true, elevation: 1 },
            { id: 'b', hasVideo: true, videoUrl: 'https://videos.incyclist.com/b.mp4', elevation: 1 },
        ]
        loader.routeHashes = {}
        loader.writeRepo = jest.fn(async () => {})
        loader.loadDetailRecord = jest.fn(async (descr: any) => details[descr.id])
        loader.writeDetailsRecord = jest.fn(async () => {})
    })

    afterEach(() => {
        loader.routeDescriptions = []
        jest.clearAllMocks()
    })

    test('rewrites and saves only changed records', async () => {
        const res = await loader.rebaseStoredPaths(rebase)

        expect(res).toEqual({ routes: 1, details: 1 })
        expect(loader.routeDescriptions[0].videoUrl).toContain(NEW)
        expect(loader.writeRepo).toHaveBeenCalledTimes(1)
        expect(loader.writeDetailsRecord).toHaveBeenCalledTimes(1)
        expect(loader.writeDetailsRecord).toHaveBeenCalledWith(loader.routeDescriptions[0], details.a)
        expect(details.a.video.url).toContain(NEW)
    })

    test('nothing to rewrite: nothing written', async () => {
        await loader.rebaseStoredPaths(rebase)
        jest.clearAllMocks()

        const res = await loader.rebaseStoredPaths(rebase)

        expect(res).toEqual({ routes: 0, details: 0 })
        expect(loader.writeRepo).not.toHaveBeenCalled()
        expect(loader.writeDetailsRecord).not.toHaveBeenCalled()
    })
})
