import { EventEmitter } from 'node:events'
import { Inject } from '../base/decorators'
import { VideoConversion } from './VideoConversion'

describe('VideoConversion', () => {

    describe('getUrl', () => {
        test('returns the url of the converted file', () => {
            expect(new VideoConversion('video:///route.avi').getUrl()).toBe('video:///route.avi')
        })
    })

    describe('convert', () => {
        let conversion: VideoConversion
        let platformConversion: EventEmitter & { next?: jest.Mock, stop?: jest.Mock }
        let convertOnline: jest.Mock

        beforeEach(() => {
            platformConversion = new EventEmitter()
            platformConversion.next = jest.fn().mockResolvedValue('segment')
            convertOnline = jest.fn().mockResolvedValue(platformConversion)

            Inject('VideoBindings', { convertOnline })
            conversion = new VideoConversion('video:///route.avi')
        })

        afterEach(() => {
            Inject('VideoBindings', null)
            jest.clearAllMocks()
        })

        describe('platform rejects the conversion', () => {
            test.each([
                ['a string', 'file not found: K:\\route.avi', 'file not found: K:\\route.avi'],
                ['an Error', new Error('not supported'), 'not supported'],
                ['an object with a message', { message: 'ffmpeg missing' }, 'ffmpeg missing'],
                ['an object without a message', { code: 5 }, 'unknown error'],
                ['nothing', undefined, 'unknown error'],
            ])('%s: the message is logged and emitted', async (_name, rejection, expected) => {
                convertOnline.mockRejectedValue(rejection)
                const logEvent = jest.spyOn(conversion as any, 'logEvent')
                const onError = jest.fn()
                conversion.getObserver().on('convert-error', onError)

                await conversion.convert()

                expect(onError).toHaveBeenCalledWith(expected)
                expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'error', fn: 'convert', error: expected }))
            })
        })

        test('passes the requested props to the platform', async () => {
            await conversion.convert({ foo: 'bar' })

            expect(convertOnline).toHaveBeenCalledWith('video:///route.avi', { progressInterval: 1, foo: 'bar' })
        })

        test('includes the audio track when the platform can stream it', async () => {
            Inject('VideoBindings', { convertOnline, isConvertAudioSupported: () => true })
            conversion = new VideoConversion('video:///route.avi')

            expect(conversion.isAudioSupported()).toBe(true)
            await conversion.convert()

            expect(convertOnline).toHaveBeenCalledWith('video:///route.avi', { progressInterval: 1, audio: true })
        })

        test('video only on platforms without audio in conversions', async () => {
            Inject('VideoBindings', { convertOnline, isConvertAudioSupported: () => false })
            conversion = new VideoConversion('video:///route.avi')

            expect(conversion.isAudioSupported()).toBe(false)
            await conversion.convert()

            expect(convertOnline).toHaveBeenCalledWith('video:///route.avi', { progressInterval: 1 })
        })

        test('older platforms without the capability stream video only', async () => {
            await conversion.convert()

            expect(conversion.isAudioSupported()).toBe(false)
            expect(convertOnline).toHaveBeenCalledWith('video:///route.avi', { progressInterval: 1 })
        })

        test('passes the start info (MIME type) on with convert-start', async () => {
            const onStart = jest.fn()
            conversion.getObserver().on('convert-start', onStart)
            await conversion.convert()

            const info = { mime: 'video/mp4; codecs="avc1.64001F, mp4a.40.2"' }
            platformConversion.emit('started', info)

            expect(onStart).toHaveBeenCalledWith(info)
        })

        // the player requests the first segment from within its convert-start listener
        test('a segment requested while handling convert-start is delivered', async () => {
            let segment: Promise<unknown>
            conversion.getObserver().on('convert-start', () => { segment = conversion.getNextSegment() })
            await conversion.convert()

            platformConversion.emit('started')

            expect(platformConversion.next).toHaveBeenCalledTimes(1)
            await expect(segment).resolves.toBe('segment')
        })

        test('a segment requested before the stream started is delivered once it starts', async () => {
            await conversion.convert()
            const segment = conversion.getNextSegment()

            platformConversion.emit('started')

            await expect(segment).resolves.toBe('segment')
        })

        test('convert-start without info from older platforms', async () => {
            const onStart = jest.fn()
            conversion.getObserver().on('convert-start', onStart)
            await conversion.convert()

            platformConversion.emit('started')

            expect(onStart).toHaveBeenCalledWith(undefined)
        })
    })

    describe('conversion error', () => {
        const GRACE_MS = 2000

        let conversion: VideoConversion
        let platformConversion: EventEmitter & { next: jest.Mock, stop: jest.Mock }
        let onConvertError: jest.Mock

        const convertAndStart = async () => {
            await conversion.convert()
            platformConversion.emit('started')
        }

        beforeEach(() => {
            jest.useFakeTimers()

            platformConversion = Object.assign(new EventEmitter(), {
                next: jest.fn(),
                stop: jest.fn().mockResolvedValue(undefined)
            })
            Inject('VideoBindings', { convertOnline: jest.fn().mockResolvedValue(platformConversion) })

            conversion = new VideoConversion('video:///route.avi')
            onConvertError = jest.fn()
            conversion.getObserver().on('convert-error', onConvertError)
        })

        afterEach(() => {
            jest.useRealTimers()
            Inject('VideoBindings', null)
            jest.clearAllMocks()
        })

        test('before the stream started: stops and reports the error immediately', async () => {
            await conversion.convert()

            platformConversion.emit('error', new Error('Error opening input file'))

            expect(onConvertError).toHaveBeenCalledWith('Error opening input file')
            expect(platformConversion.stop).toHaveBeenCalled()
        })

        test('after the stream started: keeps serving the segments that are already converted', async () => {
            await convertAndStart()
            platformConversion.next.mockResolvedValueOnce('seg1').mockResolvedValueOnce('seg2')

            platformConversion.emit('error', new Error('Output stream closed'))

            await expect(conversion.getNextSegment()).resolves.toBe('seg1')
            await expect(conversion.getNextSegment()).resolves.toBe('seg2')
            expect(onConvertError).not.toHaveBeenCalled()
            expect(platformConversion.stop).not.toHaveBeenCalled()
        })

        test('after the stream started: fails once no converted segment is left', async () => {
            await convertAndStart()
            platformConversion.next.mockResolvedValueOnce('seg1').mockReturnValue(new Promise(() => { /* queue is empty: never answers */ }))
            platformConversion.emit('error', new Error('Output stream closed'))

            await expect(conversion.getNextSegment()).resolves.toBe('seg1')
            const last = conversion.getNextSegment()
            const rejected = expect(last).rejects.toThrow('Output stream closed')
            await jest.advanceTimersByTimeAsync(GRACE_MS)

            await rejected
            expect(onConvertError).toHaveBeenCalledTimes(1)
            expect(onConvertError).toHaveBeenCalledWith('Output stream closed')
            expect(platformConversion.stop).toHaveBeenCalled()
        })

        test('after the stream started: a request that was already waiting fails once no segment arrives', async () => {
            await convertAndStart()
            platformConversion.next.mockReturnValue(new Promise(() => { /* queue is empty: never answers */ }))
            const waiting = conversion.getNextSegment()
            const rejected = expect(waiting).rejects.toThrow('Output stream closed')

            platformConversion.emit('error', new Error('Output stream closed'))
            expect(onConvertError).not.toHaveBeenCalled()
            await jest.advanceTimersByTimeAsync(GRACE_MS)

            await rejected
            expect(onConvertError).toHaveBeenCalledTimes(1)
        })

        test('after the stream started: a segment that arrives within the grace period is served', async () => {
            await convertAndStart()
            let deliver: (s: string) => void
            platformConversion.next.mockReturnValue(new Promise<string>(resolve => { deliver = resolve }))
            platformConversion.emit('error', new Error('Output stream closed'))

            const segment = conversion.getNextSegment()
            await jest.advanceTimersByTimeAsync(GRACE_MS - 1)
            deliver('late')
            await jest.advanceTimersByTimeAsync(GRACE_MS)

            await expect(segment).resolves.toBe('late')
            expect(onConvertError).not.toHaveBeenCalled()
        })

        test('stopping after the error cancels the pending failure', async () => {
            await convertAndStart()
            platformConversion.next.mockReturnValue(new Promise(() => { /* queue is empty: never answers */ }))
            platformConversion.emit('error', new Error('Output stream closed'))
            void conversion.getNextSegment()

            await conversion.stop()
            await jest.advanceTimersByTimeAsync(GRACE_MS)

            expect(onConvertError).not.toHaveBeenCalled()
        })

        test('requesting a segment from a stopped conversion rejects with a clear error', async () => {
            await convertAndStart()
            await conversion.stop()

            await expect(conversion.getNextSegment()).rejects.toThrow('conversion stopped')
        })
    })
})
