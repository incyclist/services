import { getRecoveryCandidates, migrateRoutes, migrateSettings, relocateDownloads } from './migration'
import { rebaseContainerPath, rebaseRecord } from './utils'
import { useRouteList } from '../../routes/list/service'
import { useRoutesDbLoader } from '../../routes/list/loaders/db'
import { getDownloadFolder } from '../../routes/download/folder'
import { useUserSettings } from '../../settings'

jest.mock('../../routes/list/service', () => ({ useRouteList: jest.fn() }))
jest.mock('../../routes/list/loaders/db', () => ({ useRoutesDbLoader: jest.fn() }))
jest.mock('../../routes/download/folder', () => ({ getDownloadFolder: jest.fn() }))
jest.mock('../../settings', () => ({ useUserSettings: jest.fn() }))
jest.mock('../../activities/base/repo/db', () => ({ ActivitiesRepository: jest.fn() }))
jest.mock('../../workouts/list/loaders/db', () => ({ WorkoutsDbLoader: jest.fn() }))

const OLD = '11111111-2222-3333-4444-555555555555'
const NEW = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE'
const stale = (p: string) => `/var/mobile/Containers/Data/Application/${OLD}/Documents/${p}`
const rebase = (record: unknown) => rebaseRecord(record, v => rebaseContainerPath(v, NEW))

describe('container migration', () => {

    afterEach(() => {
        jest.resetAllMocks()
    })

    describe('migrateRoutes', () => {
        test('rebases routes in memory and delegates the repo to the loader', async () => {
            const route = { description: { videoUrl: `video://${stale('videos/a.mp4')}` }, details: { video: { url: `video://${stale('videos/a.mp4')}` } } }
            ;(useRouteList as jest.Mock).mockReturnValue({ getAllRoutes: () => [route, { description: { title: 'x' } }] })
            const rebaseStoredPaths = jest.fn(async () => ({ routes: 1, details: 1 }))
            ;(useRoutesDbLoader as jest.Mock).mockReturnValue({ rebaseStoredPaths })

            expect(await migrateRoutes(rebase)).toEqual({ routes: 1, details: 1 })
            expect(route.description.videoUrl).toContain(NEW)
            expect(route.details.video.url).toContain(NEW)
            expect(rebaseStoredPaths).toHaveBeenCalledWith(rebase)
        })
    })

    describe('migrateSettings', () => {
        test('changes only settings with stale paths and saves once', async () => {
            const settings = {
                getAll: () => ({ videos: { directory: stale('videos') }, user: { name: 'me' }, import: [{ folder: stale('Downloads') }] }),
                set: jest.fn(),
                save: jest.fn(async () => {})
            }
            ;(useUserSettings as jest.Mock).mockReturnValue(settings)

            expect(await migrateSettings(rebase)).toBe(2)
            expect(settings.set).toHaveBeenCalledWith('videos', { directory: stale('videos').replace(OLD, NEW) }, false)
            expect(settings.set).toHaveBeenCalledWith('import', [{ folder: stale('Downloads').replace(OLD, NEW) }], false)
            expect(settings.set).toHaveBeenCalledTimes(2)
            expect(settings.save).toHaveBeenCalledTimes(1)
        })

        test('nothing changed: nothing saved', async () => {
            const settings = { getAll: () => ({ user: { name: 'me' } }), set: jest.fn(), save: jest.fn() }
            ;(useUserSettings as jest.Mock).mockReturnValue(settings)

            expect(await migrateSettings(rebase)).toBe(0)
            expect(settings.save).not.toHaveBeenCalled()
        })
    })

    describe('getRecoveryCandidates', () => {
        test('returns the routes whose card is a candidate', () => {
            const cards = { a: { isRecoveryCandidate: () => true }, b: { isRecoveryCandidate: () => false } }
            ;(useRouteList as jest.Mock).mockReturnValue({
                getAllRoutes: () => [{ description: { id: 'a' } }, { description: { id: 'b' } }, { description: { id: 'c' } }],
                getCard: (id: string) => cards[id]
            })
            expect(getRecoveryCandidates()).toEqual(['a'])
        })
    })

    describe('relocateDownloads', () => {
        test('processes the queue from the front and reports errors', async () => {
            const order: Array<string> = []
            const queue = ['a', 'b', 'c']
            const cards = {
                a: { relocateDownload: jest.fn(async () => { order.push('a'); queue.unshift(...queue.splice(queue.indexOf('c'), 1)); return true }) },
                b: { relocateDownload: jest.fn(async () => { order.push('b'); throw new Error('x') }) },
                c: { relocateDownload: jest.fn(async () => { order.push('c'); return false }) },
            }
            ;(useRouteList as jest.Mock).mockReturnValue({ getCard: (id: string) => cards[id] })
            ;(getDownloadFolder as jest.Mock).mockReturnValue('/videos')
            const onError = jest.fn()

            expect(await relocateDownloads(queue, onError)).toBe(1)
            expect(order).toEqual(['a', 'c', 'b'])
            expect(cards.a.relocateDownload).toHaveBeenCalledWith('/videos')
            expect(onError).toHaveBeenCalledTimes(1)
            expect(queue).toEqual([])
        })

        test('without download folder nothing is done', async () => {
            ;(getDownloadFolder as jest.Mock).mockReturnValue(undefined)
            const queue = ['a']
            expect(await relocateDownloads(queue, jest.fn())).toBe(0)
            expect(queue).toEqual([])
        })
    })
})
