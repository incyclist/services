import { packageFileUrl, readPackageFile } from './package'

describe('packageFileUrl', () => {
    test('streamed: carries the build, so that no cache mixes two builds', () => {
        expect(packageFileUrl('https://h/w/', 'path.bin', 41)).toBe('https://h/w/path.bin?b=41')
    })
    test('local file, or build not known: plain address', () => {
        expect(packageFileUrl('file:///w/', 'path.bin', 41)).toBe('file:///w/path.bin')
        expect(packageFileUrl('https://h/w/', 'path.bin')).toBe('https://h/w/path.bin')
    })
})

describe('readPackageFile', () => {
    const prev = global.fetch
    afterEach(() => { global.fetch = prev })

    test('the cache is only bypassed when asked for', async () => {
        const fetchMock = jest.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) })
        global.fetch = fetchMock
        await readPackageFile('https://h/w/world.json', { noCache: true })
        await readPackageFile('https://h/w/path.bin?b=1')
        expect(fetchMock.mock.calls).toEqual([['https://h/w/world.json', { cache: 'no-cache' }], ['https://h/w/path.bin?b=1', undefined]])
    })
})
