import { getContainerUuid, rebaseContainerPath, rebaseRecord } from './utils'

const OLD = '11111111-2222-3333-4444-555555555555'
const NEW = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE'

describe('container utils', () => {

    describe('getContainerUuid', () => {
        test('plain path', () => {
            expect(getContainerUuid(`/var/mobile/Containers/Data/Application/${OLD}/Documents`)).toBe(OLD)
        })
        test('no container path', () => {
            expect(getContainerUuid('/storage/emulated/0/Android/data/com.incyclist/files')).toBeUndefined()
            expect(getContainerUuid(undefined)).toBeUndefined()
        })
    })

    describe('rebaseContainerPath', () => {
        test('plain path', () => {
            expect(rebaseContainerPath(`/var/mobile/Containers/Data/Application/${OLD}/Documents/videos/a.mp4`, NEW))
                .toBe(`/var/mobile/Containers/Data/Application/${NEW}/Documents/videos/a.mp4`)
        })
        test('/private/var path keeps its prefix', () => {
            expect(rebaseContainerPath(`/private/var/mobile/Containers/Data/Application/${OLD}/Documents/a.mp4`, NEW))
                .toBe(`/private/var/mobile/Containers/Data/Application/${NEW}/Documents/a.mp4`)
        })
        test('file:// url', () => {
            expect(rebaseContainerPath(`file:///var/mobile/Containers/Data/Application/${OLD}/Documents/a%20b.mp4`, NEW))
                .toBe(`file:///var/mobile/Containers/Data/Application/${NEW}/Documents/a%20b.mp4`)
        })
        test('video:// url', () => {
            expect(rebaseContainerPath(`video:///var/mobile/Containers/Data/Application/${OLD}/Documents/videos/a.mp4`, NEW))
                .toBe(`video:///var/mobile/Containers/Data/Application/${NEW}/Documents/videos/a.mp4`)
        })
        test('percent-encoded separators', () => {
            expect(rebaseContainerPath(`file:%2Fvar%2Fmobile%2FContainers%2FData%2FApplication%2F${OLD}%2FDocuments`, NEW))
                .toBe(`file:%2Fvar%2Fmobile%2FContainers%2FData%2FApplication%2F${NEW}%2FDocuments`)
        })
        test('current UUID is unchanged', () => {
            const value = `/var/mobile/Containers/Data/Application/${NEW}/Documents/a.mp4`
            expect(rebaseContainerPath(value, NEW)).toBe(value)
            expect(rebaseContainerPath(value.toLowerCase(), NEW)).toBe(value.toLowerCase())
        })
        test('without current UUID nothing changes', () => {
            const value = `/var/mobile/Containers/Data/Application/${OLD}/Documents/a.mp4`
            expect(rebaseContainerPath(value, undefined)).toBe(value)
        })
        test('Android, Windows, desktop and remote values are unchanged', () => {
            const values = [
                '/storage/emulated/0/Android/data/com.incyclist/files/videos/a.mp4',
                'C:\\Users\\me\\Videos\\a.mp4',
                'video:///C:/Users/me/Videos/a.mp4',
                '/home/me/videos/a.mp4',
                'https://videos.incyclist.com/a.mp4',
                `/var/mobile/Containers/Shared/AppGroup/${OLD}/a.mp4`,
            ]
            values.forEach(v => expect(rebaseContainerPath(v, NEW)).toBe(v))
        })
    })

    describe('rebaseRecord', () => {
        test('rewrites matching strings in nested objects and arrays', () => {
            const record = {
                videoUrl: `video:///var/mobile/Containers/Data/Application/${OLD}/Documents/videos/a.mp4`,
                title: 'Route',
                distance: 100,
                video: { url: `file:///var/mobile/Containers/Data/Application/${OLD}/Documents/a.mp4`, file: null },
                screenshots: [{ fileName: `/var/mobile/Containers/Data/Application/${OLD}/Documents/s.jpg` }, { fileName: 'x.jpg' }]
            }

            const changed = rebaseRecord(record, v => rebaseContainerPath(v, NEW))

            expect(changed).toBe(3)
            expect(record.videoUrl).toContain(NEW)
            expect(record.video.url).toContain(NEW)
            expect(record.screenshots[0].fileName).toContain(NEW)
            expect(record.screenshots[1].fileName).toBe('x.jpg')
            expect(record.title).toBe('Route')
        })
        test('unchanged record reports 0', () => {
            const record = { a: 'b', c: [1, 'd'] }
            expect(rebaseRecord(record, v => rebaseContainerPath(v, NEW))).toBe(0)
        })
        test('handles cycles and non-objects', () => {
            const record: Record<string, unknown> = { a: `/var/mobile/Containers/Data/Application/${OLD}/x` }
            record.self = record
            expect(rebaseRecord(record, v => rebaseContainerPath(v, NEW))).toBe(1)
            expect(rebaseRecord(undefined, v => v)).toBe(0)
        })
    })
})
