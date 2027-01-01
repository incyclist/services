import { Inject } from '../base/decorators'
import { RemoteFileInfo } from './RemoteFileInfo'

describe('RemoteFileInfo', () => {
    const URL = 'https://example.com/video.mp4'
    const head = jest.fn()

    beforeEach(() => { Inject('Api', { head }) })
    afterEach(() => {
        Inject('Api', null)
        jest.clearAllMocks()
    })

    test('returns the size', async () => {
        head.mockResolvedValue({ status: 200, headers: { 'content-length': '7812386098' } })
        expect(await new RemoteFileInfo().getSize(URL)).toBe(7812386098)
        expect(head).toHaveBeenCalledWith(URL, { timeout: 3000 })
    })

    test('is undefined if the server does not tell the size, or fails', async () => {
        head.mockResolvedValue({ status: 200, headers: {} })
        expect(await new RemoteFileInfo().getSize(URL)).toBeUndefined()
        head.mockRejectedValue(new Error('failed'))
        expect(await new RemoteFileInfo().getSize(URL)).toBeUndefined()
    })
})
