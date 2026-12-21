import { StartBufferGate } from './StartBufferGate'

describe('StartBufferGate', () => {
    let onChange: jest.Mock
    let tsDevicesReady: number|undefined
    let gate: StartBufferGate

    beforeEach(() => {
        jest.useFakeTimers()
        onChange = jest.fn()
        tsDevicesReady = undefined
        gate = new StartBufferGate(onChange, () => tsDevicesReady)
    })

    afterEach(() => {
        gate.stop()
        jest.useRealTimers()
    })

    // the buffer grows by 1s per second, starting at the given value
    const grow = (seconds: number, from = 0) => {
        for (let i = 1; i <= seconds; i++) {
            jest.advanceTimersByTime(1000)
            gate.onBufferUpdate(from + i)
        }
    }

    test('local video does not wait', () => {
        gate.onBufferUpdate(0)
        gate.onLoaded(true)

        expect(gate.getResult()).toEqual({ reason: 'local', msWaited: 0 })
    })

    test('opens at once if enough is buffered when loaded', () => {
        gate.onBufferUpdate(12)
        gate.onLoaded(false)

        expect(gate.getResult()?.reason).toBe('cushion')
    })

    test('opens at once if the video is buffered to its end', () => {
        gate.onBufferUpdate(3, true)
        gate.onLoaded(false)

        expect(gate.getResult()?.reason).toBe('complete')
    })

    test('does not wait for a player that reports no buffer', () => {
        gate.onLoaded(false)

        expect(gate.getResult()?.reason).toBe('no-report')
    })

    test('opens when the buffer reaches the target and counts only the visible wait', () => {
        gate.onBufferUpdate(0)
        gate.onLoaded(false)
        grow(7)
        tsDevicesReady = Date.now()
        grow(3, 7)

        expect(gate.getResult()).toEqual({ reason: 'cushion', msWaited: 3000 })
        expect(onChange).toHaveBeenCalled()
    })

    test('gives up after 15s if the buffer grows too slowly', () => {
        gate.onBufferUpdate(0)
        gate.onLoaded(false)
        for (let i = 1; i <= 14; i++) {
            jest.advanceTimersByTime(1000)
            gate.onBufferUpdate(i * 0.6)
        }
        expect(gate.isOpen()).toBe(false)

        jest.advanceTimersByTime(1000)
        expect(gate.getResult()?.reason).toBe('timeout')
    })

    test('gives up after 8s without growth', () => {
        gate.onBufferUpdate(2)
        gate.onLoaded(false)

        jest.advanceTimersByTime(7000)
        expect(gate.isOpen()).toBe(false)
        jest.advanceTimersByTime(1000)

        expect(gate.getResult()?.reason).toBe('stalled')
        expect(gate.getInfo()).toBeUndefined()
    })

    test.each([
        ['not measured', undefined, false],
        ['fast enough', 1.4, false],
        ['slower than the playback', 0.7, true],
    ])('reports a slow connection only if measured: %s', (_name, rate, slow) => {
        gate = new StartBufferGate(onChange, () => tsDevicesReady, () => rate)
        tsDevicesReady = Date.now()
        gate.onBufferUpdate(2)
        gate.onLoaded(false)

        expect(gate.getInfo()).toEqual(expect.objectContaining({ slow, canSkip: slow }))
    })

    test('a higher buffer reported before loaded does not hide the growth afterwards', () => {
        gate.onBufferUpdate(3)
        gate.onBufferUpdate(0)
        gate.onLoaded(false)
        for (let i = 1; i <= 14; i++) {
            jest.advanceTimersByTime(1000)
            gate.onBufferUpdate(i * 0.6)
        }
        expect(gate.isOpen()).toBe(false)

        jest.advanceTimersByTime(1000)
        expect(gate.getResult()?.reason).toBe('timeout')
    })

    test('progress follows buffer or time, and never goes backwards', () => {
        gate.onBufferUpdate(0)
        gate.onLoaded(false)
        jest.advanceTimersByTime(3000)
        expect(gate.getInfo()?.progress).toBeCloseTo(0.2)

        gate.onBufferUpdate(6)
        expect(gate.getInfo()?.progress).toBeCloseTo(0.6)

        gate.onBufferUpdate(1)
        expect(gate.getInfo()).toEqual(expect.objectContaining({ progress: 0.6, bufferedSeconds: 1, targetSeconds: 10 }))
    })

    test('can be skipped after 5s of visible wait', () => {
        gate.onBufferUpdate(0)
        gate.onLoaded(false)
        jest.advanceTimersByTime(2000)
        tsDevicesReady = Date.now()
        gate.onBufferUpdate(2)

        jest.advanceTimersByTime(4000)
        gate.onBufferUpdate(4)
        expect(gate.getInfo()?.canSkip).toBe(false)

        jest.advanceTimersByTime(1000)
        expect(gate.getInfo()?.canSkip).toBe(true)

        expect(gate.skip()).toBe(true)
        expect(gate.getResult()).toEqual({ reason: 'skipped', msWaited: 5000 })
        expect(gate.skip()).toBe(false)
    })

    test('stop ends the updates', () => {
        gate.onBufferUpdate(0)
        gate.onLoaded(false)
        gate.stop()
        jest.advanceTimersByTime(20000)

        expect(onChange).not.toHaveBeenCalled()
    })
})
