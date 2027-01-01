import { Inject } from '../base/decorators'
import { ConnectionSpeedMeter } from './ConnectionSpeedMeter'

const URL = 'https://example.com/video.mp4'

describe('ConnectionSpeedMeter', () => {
    let meter: ConnectionSpeedMeter
    const get = jest.fn()
    const head = jest.fn()

    const xhr = (status: number, headers: Record<string, string>) => ({
        target: { status, getResponseHeader: (name: string) => headers[name] ?? null }
    })

    /** reports the progress [ms since start, bytes], then waits until it is aborted, or resolves with the given response */
    const mockDownload = (progress: number[][], request?: unknown, response?: unknown) => {
        get.mockImplementation((_url, { signal, onDownloadProgress }) => new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('canceled')))
            progress.forEach(([ms, loaded], i) => setTimeout(() => {
                onDownloadProgress({ loaded, event: request })
                if (response && i === progress.length - 1)
                    resolve(response)
            }, ms))
        }))
    }

    const measure = async () => {
        const result = meter.measure(URL)
        await jest.advanceTimersByTimeAsync(10000)
        return result
    }

    beforeEach(() => {
        jest.useFakeTimers()
        Inject('Clock', { getElapsedMs: () => Date.now() })
        Inject('Api', { get, head })
        meter = new ConnectionSpeedMeter()
    })

    afterEach(() => {
        Inject('Clock', null)
        Inject('Api', null)
        jest.clearAllMocks()
        jest.useRealTimers()
    })

    describe('measure', () => {
        test('fast connection: the requested part is complete', async () => {
            mockDownload([[100, 1_000_000], [900, 5_000_000]], undefined,
                { status: 206, data: { byteLength: 5_000_000 }, headers: { 'content-range': 'bytes 0-4999999/11000000000' } })

            // 4 MB in 0.8s
            expect(await measure()).toEqual({ speed: 40, bytes: 5_000_000, durationMs: 900, status: 206, fileSize: 11000000000, error: undefined })
            expect(get).toHaveBeenCalledWith(URL, expect.objectContaining({ headers: { Range: 'bytes=0-4999999', 'Cache-Control': 'no-cache' } }))
        })

        test('slow connection: stops after 3s and still knows the size of the file', async () => {
            mockDownload([[500, 100_000], [1500, 300_000], [2500, 500_000], [3500, 700_000]],
                xhr(206, { 'content-range': 'bytes 0-4999999/11000000000' }))

            // 0.4 MB in 2s
            expect(await measure()).toEqual({ speed: 1.6, bytes: 500_000, durationMs: 2500, status: 206, fileSize: 11000000000, error: undefined })
        })

        test('server ignores the range: stops as soon as there is enough data', async () => {
            mockDownload([[100, 1_000_000], [1100, 6_000_000], [1200, 7_000_000]], xhr(200, { 'content-length': '11000000000' }))

            expect(await measure()).toEqual(expect.objectContaining({ speed: 40, bytes: 6_000_000, status: 200, fileSize: 11000000000 }))
        })

        test('platform does not report any progress: uses the complete time', async () => {
            get.mockImplementation(() => new Promise(resolve => {
                setTimeout(() => resolve({ status: 206, data: { byteLength: 5_000_000 }, headers: {} }), 1000)
            }))

            expect(await measure()).toEqual(expect.objectContaining({ speed: 40, fileSize: undefined }))
        })

        test('nothing received', async () => {
            mockDownload([])
            expect(await measure()).toEqual(expect.objectContaining({ bytes: 0, error: 'no data received' }))
        })

        test('request fails', async () => {
            get.mockRejectedValue(new Error('Network Error'))
            expect(await measure()).toEqual(expect.objectContaining({ bytes: 0, error: 'Network Error' }))
        })
    })

    describe('getFileSize', () => {
        test('returns the size without downloading the video', async () => {
            head.mockResolvedValue({ status: 200, headers: { 'content-length': '7812386098' } })
            expect(await meter.getFileSize(URL)).toBe(7812386098)
            expect(get).not.toHaveBeenCalled()
        })

        test('is undefined if the server does not tell the size, or fails', async () => {
            head.mockResolvedValue({ status: 200, headers: {} })
            expect(await meter.getFileSize(URL)).toBeUndefined()
            head.mockRejectedValue(new Error('failed'))
            expect(await meter.getFileSize(URL)).toBeUndefined()
        })
    })

    describe('stop', () => {
        test('ends a running measurement', async () => {
            mockDownload([[100, 1000], [200, 2000]])
            const result = meter.measure(URL)
            await jest.advanceTimersByTimeAsync(150)
            meter.stop()

            expect(await result).toEqual(expect.objectContaining({ bytes: 1000 }))
        })
    })
})
