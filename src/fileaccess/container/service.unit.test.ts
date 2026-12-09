import { Inject } from '../../base/decorators'
import { ContainerPathService } from './service'
import type { ContainerMigration, RecordRebaser } from './types'

const OLD = '11111111-2222-3333-4444-555555555555'
const NEW = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE'
const ROOT = `/var/mobile/Containers/Data/Application/${NEW}/`
const OLD_ROOT = `/var/mobile/Containers/Data/Application/${OLD}/`

const createMigration = (): jest.Mocked<ContainerMigration> => ({
    getRecoveryCandidates: jest.fn(() => []),
    relocateDownloads: jest.fn(async (queue: Array<string>, _onError: (err: Error) => void) => { queue.splice(0); return 0 }),
    migrateRoutes: jest.fn(async (_rebase: RecordRebaser) => ({ routes: 1, details: 2 })),
    migrateActivities: jest.fn(async (_rebase: RecordRebaser) => 3),
    migrateWorkouts: jest.fn(async (_rebase: RecordRebaser) => 0),
    migrateSettings: jest.fn(async (_rebase: RecordRebaser) => 1),
    onRepaired: jest.fn()
})

describe('ContainerPathService', () => {
    let service: ContainerPathService
    let settings: Record<string, unknown>
    let mocked: jest.Mocked<ContainerMigration>
    let logEvent: jest.SpyInstance

    const setup = (platform = 'ios', appDir = `${ROOT}Documents`) => {
        Inject('Bindings', { appInfo: { getOS: () => ({ platform }), getAppDir: () => appDir } })
    }

    beforeEach(() => {
        jest.useFakeTimers()
        settings = {}
        mocked = createMigration()
        service = new ContainerPathService()
        setup()
        Inject('UserSettings', {
            getValue: jest.fn((key: string, def: unknown) => settings[key] ?? def),
            set: jest.fn((key: string, value: unknown) => { if (value === null) delete settings[key]; else settings[key] = value }),
        })
        logEvent = jest.spyOn(service, 'logEvent')
    })

    afterEach(() => {
        service.reset()
        Inject('Bindings', null)
        Inject('UserSettings', null)
        jest.clearAllMocks()
        jest.useRealTimers()
    })

    const messages = () => logEvent.mock.calls.map(c => c[0].message)

    describe('getCurrentRoot', () => {
        test('parent of the app directory', () => {
            expect(service.getCurrentRoot()).toBe(ROOT)
        })
    })

    describe('isActive', () => {
        test('iOS container', () => {
            expect(service.isActive()).toBe(true)
        })
        test('other platforms', () => {
            setup('android', '/data/user/0/com.incyclist/files')
            expect(service.isActive()).toBe(false)
            setup('win32', 'C:\\Users\\me\\AppData\\Roaming\\Incyclist')
            expect(service.isActive()).toBe(false)
        })
        test('iOS, but unknown layout (simulator)', () => {
            setup('ios', '/Users/me/Library/Developer/CoreSimulator/Devices/x/data/Documents')
            expect(service.isActive()).toBe(false)
        })
    })

    describe('rebase', () => {
        test('rebases stale container on iOS', () => {
            expect(service.rebase(`video://${OLD_ROOT}Documents/videos/a.mp4`)).toBe(`video://${ROOT}Documents/videos/a.mp4`)
        })
        test('identity off iOS', () => {
            setup('android', `${ROOT}Documents`)
            const value = `video://${OLD_ROOT}Documents/videos/a.mp4`
            expect(service.rebase(value)).toBe(value)
        })
    })

    describe('rebaseOnRead', () => {
        test('logs once per caller, without the path', () => {
            service.rebaseOnRead(`${OLD_ROOT}a.mp4`, 'fileExists')
            service.rebaseOnRead(`${OLD_ROOT}b.mp4`, 'fileExists')
            service.rebaseOnRead(`${ROOT}c.mp4`, 'getData')
            expect(logEvent).toHaveBeenCalledTimes(1)
            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'path rebased on read', fn: 'fileExists' }))
        })
    })

    describe('rebaseFileOnRead', () => {
        test('returns a rebased copy', () => {
            const info = { filename: `${OLD_ROOT}Documents/a.xml`, name: 'a.xml' }
            const res = service.rebaseFileOnRead(info, 'getData')
            expect(res.filename).toBe(`${ROOT}Documents/a.xml`)
            expect(info.filename).toBe(`${OLD_ROOT}Documents/a.xml`)
        })
        test('returns the same object if nothing changed', () => {
            const info = { filename: `${ROOT}Documents/a.xml` }
            expect(service.rebaseFileOnRead(info, 'getData')).toBe(info)
        })
    })

    describe('whenRepaired', () => {
        test('resolves immediately without repair', async () => {
            await expect(service.whenRepaired()).resolves.toBeUndefined()
            expect(service.isRepairing()).toBe(false)
        })
    })

    describe('prioritise', () => {
        test('moves a queued route to the front', async () => {
            mocked.getRecoveryCandidates.mockReturnValueOnce(['a', 'b', 'c'])
            let seen: Array<string> = []
            let release: () => void = () => {}
            mocked.relocateDownloads.mockImplementationOnce(async (queue) => {
                await new Promise<void>(done => { release = done })
                seen = [...queue]
                queue.splice(0)
                return 0
            })

            const done = service.checkAndMigrate(mocked)
            service.prioritise('c')
            release()
            await done
            expect(seen).toEqual(['c', 'a', 'b'])
        })
    })

    describe('checkAndMigrate', () => {
        test('no stored root: migrates, recovers downloads and stores the root', async () => {
            mocked.getRecoveryCandidates.mockReturnValueOnce(['a'])

            const done = service.checkAndMigrate(mocked)
            expect(service.isRepairing()).toBe(true)
            await done

            expect(service.isRepairing()).toBe(false)
            expect(mocked.relocateDownloads).toHaveBeenCalled()
            expect(mocked.migrateRoutes).toHaveBeenCalled()
            expect(settings['system.containerRoot']).toBe(ROOT)
            expect(mocked.onRepaired).toHaveBeenCalledWith(['a'])
            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'container change detected', previous: 'none' }))
            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({
                message: 'container paths migrated', routes: 1, details: 2, activities: 3, workouts: 0, settings: 1, durationMs: expect.any(Number)
            }))
        })

        test('stored root equals current root: nothing is done', async () => {
            settings['system.containerRoot'] = ROOT
            await service.checkAndMigrate(mocked)
            expect(mocked.migrateRoutes).not.toHaveBeenCalled()
            expect(messages()).toEqual([])
        })

        test('different root: migrates without download recovery', async () => {
            settings['system.containerRoot'] = OLD_ROOT
            await service.checkAndMigrate(mocked)
            expect(mocked.getRecoveryCandidates).not.toHaveBeenCalled()
            expect(mocked.migrateRoutes).toHaveBeenCalled()
            expect(settings['system.containerRoot']).toBe(ROOT)
            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'container change detected', previous: 'changed' }))
        })

        test('a failing store: other stores are migrated, root is not stored', async () => {
            mocked.migrateActivities.mockRejectedValueOnce(new Error('boom'))
            await service.checkAndMigrate(mocked)
            expect(mocked.migrateWorkouts).toHaveBeenCalled()
            expect(mocked.migrateSettings).toHaveBeenCalled()
            expect(settings['system.containerRoot']).toBeUndefined()
            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'error', error: 'boom', fn: 'checkAndMigrate' }))
            expect(service.isRepairing()).toBe(false)
        })

        test('a failing store after a container change: the previous root is kept', async () => {
            settings['system.containerRoot'] = OLD_ROOT
            mocked.migrateSettings.mockImplementationOnce(async () => { settings['system.containerRoot'] = ROOT; throw new Error('boom') })
            await service.checkAndMigrate(mocked)
            expect(settings['system.containerRoot']).toBe(OLD_ROOT)
        })

        test('a failing download recovery: root is not stored', async () => {
            mocked.relocateDownloads.mockImplementationOnce(async (_queue, onError) => { onError(new Error('fail')); return 0 })
            await service.checkAndMigrate(mocked)
            expect(settings['system.containerRoot']).toBeUndefined()
            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'error', error: 'fail', fn: 'relocateDownload' }))
        })

        test('inactive platform: no-op', async () => {
            setup('android', '/data/user/0/com.incyclist/files')
            await service.checkAndMigrate(mocked)
            expect(mocked.migrateRoutes).not.toHaveBeenCalled()
            expect(settings['system.containerRoot']).toBeUndefined()
            expect(messages()).toEqual([])
        })

        test('slow repair: still repairing after 30s, logged once, no timeout', async () => {
            let release: () => void = () => {}
            mocked.migrateRoutes.mockImplementationOnce(() => new Promise(done => { release = () => done({ routes: 0, details: 0 }) }))

            const done = service.checkAndMigrate(mocked)
            await jest.advanceTimersByTimeAsync(31_000)
            expect(service.isRepairing()).toBe(true)
            await jest.advanceTimersByTimeAsync(60_000)
            expect(messages().filter(m => m === 'container repair slow')).toHaveLength(1)

            let repaired = false
            service.whenRepaired().then(() => { repaired = true })
            await jest.advanceTimersByTimeAsync(0)
            expect(repaired).toBe(false)

            release()
            await done
            expect(service.isRepairing()).toBe(false)
        })
    })
})
