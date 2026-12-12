import { FeatureToggleSyncService, useFeatureToggleSync } from './toggle-sync'

describe('FeatureToggleSyncService', () => {

    const UUID = '11111111-2222-3333-4444-555555555555'

    let service: FeatureToggleSyncService
    let mq: any
    let settings: any
    let logEvent: jest.SpyInstance

    const setupMocks = (s: any, props?) => {
        mq = props?.mq ?? {
            enabled: jest.fn().mockReturnValue(true),
            subscribe: jest.fn(),
            unsubscribe: jest.fn(),
            publish: jest.fn(),
            on: jest.fn(),
            off: jest.fn(),
        }
        settings = props?.settings ?? {
            set: jest.fn(),
        }

        s.getMessageQueue = jest.fn().mockReturnValue(mq)
        s.getUserSettings = jest.fn().mockReturnValue(settings)
        logEvent = jest.spyOn(s, 'logEvent')
    }

    const cleanupMocks = (s: FeatureToggleSyncService) => {
        s.reset()
        jest.clearAllMocks()
    }

    beforeEach(() => {
        service = useFeatureToggleSync()
        setupMocks(service)
    })

    afterEach(() => {
        cleanupMocks(service)
    })

    describe('start', () => {

        test('subscribes to incyclist/features/<uuid>/+ and registers a mq-message listener', () => {
            service.start(UUID)

            expect(mq.subscribe).toHaveBeenCalledWith(`incyclist/features/${UUID}/+`)
            expect(mq.on).toHaveBeenCalledWith('mq-message', expect.any(Function))
            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'feature-toggle sync started', uuid: UUID }))
        })

        test('does nothing if uuid is not (yet) known', () => {
            service.start(undefined)

            expect(mq.subscribe).not.toHaveBeenCalled()
            expect(mq.on).not.toHaveBeenCalled()
        })

        test('does nothing (but logs why) if the mq binding is not enabled', () => {
            mq.enabled.mockReturnValue(false)

            service.start(UUID)

            expect(mq.subscribe).not.toHaveBeenCalled()
            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'feature-toggle sync not started', reason: 'mq binding not enabled' }))
        })

        test('is idempotent when called again with the same uuid', () => {
            service.start(UUID)
            service.start(UUID)

            expect(mq.subscribe).toHaveBeenCalledTimes(1)
            expect(mq.on).toHaveBeenCalledTimes(1)
        })

        test('re-subscribes when called with a different uuid', () => {
            const OTHER_UUID = '99999999-8888-7777-6666-555555555555'

            service.start(UUID)
            service.start(OTHER_UUID)

            expect(mq.unsubscribe).toHaveBeenCalledWith(`incyclist/features/${UUID}/+`)
            expect(mq.subscribe).toHaveBeenCalledWith(`incyclist/features/${OTHER_UUID}/+`)
            expect(mq.subscribe).toHaveBeenCalledTimes(2)
        })

    })

    describe('stop', () => {

        test('unsubscribes and removes the listener', () => {
            service.start(UUID)
            service.stop()

            expect(mq.off).toHaveBeenCalledWith('mq-message', expect.any(Function))
            expect(mq.unsubscribe).toHaveBeenCalledWith(`incyclist/features/${UUID}/+`)
        })

        test('is a no-op when not subscribed', () => {
            service.stop()

            expect(mq.off).not.toHaveBeenCalled()
            expect(mq.unsubscribe).not.toHaveBeenCalled()
        })

    })

    describe('onMessage (incoming mq-message)', () => {

        const emit = (topic: string, message: string | Uint8Array) => {
            service.start(UUID)
            const handler = mq.on.mock.calls.find(([event]) => event === 'mq-message')[1]
            handler(topic, message)
        }

        test('applies a valid toggle-change message to user settings', () => {
            emit(`incyclist/features/${UUID}/SAMPLE_TOGGLE`, JSON.stringify({ value: true }))

            expect(settings.set).toHaveBeenCalledWith('SAMPLE_TOGGLE', true)
            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'feature-toggle sync: applied toggle', toggle: 'SAMPLE_TOGGLE', enabled: true }))
        })

        test('applies a valid toggle-change message with value:false', () => {
            emit(`incyclist/features/${UUID}/XYZ`, JSON.stringify({ value: false }))

            expect(settings.set).toHaveBeenCalledWith('XYZ', false)
        })

        test('accepts a Uint8Array payload (as delivered by some mq bindings)', () => {
            const payload = Buffer.from(JSON.stringify({ value: true }))
            emit(`incyclist/features/${UUID}/WEBBLE_WINDOWS`, new Uint8Array(payload))

            expect(settings.set).toHaveBeenCalledWith('WEBBLE_WINDOWS', true)
        })

        test('ignores a message on an unrelated topic, without logging (this handler sees all mq traffic, not just its own)', () => {
            emit(`incyclist/session/abc/start`, JSON.stringify({ value: true }))

            expect(settings.set).not.toHaveBeenCalled()
            expect(logEvent).not.toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('ignoring') }))
        })

        test('ignores a message for a different uuid, without logging', () => {
            emit(`incyclist/features/some-other-uuid/SAMPLE_TOGGLE`, JSON.stringify({ value: true }))

            expect(settings.set).not.toHaveBeenCalled()
            expect(logEvent).not.toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('ignoring') }))
        })

        test('ignores and logs a message whose topic has a leading slash (a structurally different MQTT topic, not a match for incyclist/features/<uuid>/+)', () => {
            emit(`/incyclist/features/${UUID}/WEBBLE_WINDOWS`, JSON.stringify({ value: false }))

            expect(settings.set).not.toHaveBeenCalled()
        })

        test('ignores and logs a message with an extra topic segment (malformed topic)', () => {
            emit(`incyclist/features/${UUID}/SAMPLE_TOGGLE/extra`, JSON.stringify({ value: true }))

            expect(settings.set).not.toHaveBeenCalled()
            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'feature-toggle sync: ignoring malformed topic' }))
        })

        test('ignores and logs a message with no toggle name segment', () => {
            emit(`incyclist/features/${UUID}/`, JSON.stringify({ value: true }))

            expect(settings.set).not.toHaveBeenCalled()
            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'feature-toggle sync: ignoring malformed topic' }))
        })

        test('ignores and logs a message with malformed (non-JSON) payload, without throwing', () => {
            expect(() => emit(`incyclist/features/${UUID}/SAMPLE_TOGGLE`, 'not-json')).not.toThrow()
            expect(settings.set).not.toHaveBeenCalled()
            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'feature-toggle sync: ignoring malformed payload' }))
        })

        test('logs a binary payload as text', () => {
            emit(`incyclist/features/${UUID}/SAMPLE_TOGGLE`, new TextEncoder().encode('not-json'))

            expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'feature-toggle sync: ignoring malformed payload', payload: 'not-json' }))
        })

        test('does not log the new state as "value" (that field is a text/number in the UI events)', () => {
            emit(`incyclist/features/${UUID}/SAMPLE_TOGGLE`, JSON.stringify({ value: true }))

            const event = logEvent.mock.calls.map(c => c[0]).find(e => e.message === 'feature-toggle sync: applied toggle')
            expect(event).not.toHaveProperty('value')
        })

        test('ignores and logs a message whose payload has no boolean value field, without throwing', () => {
            expect(() => emit(`incyclist/features/${UUID}/SAMPLE_TOGGLE`, JSON.stringify({ value: 'yes' }))).not.toThrow()
            expect(settings.set).not.toHaveBeenCalled()

            expect(() => emit(`incyclist/features/${UUID}/SAMPLE_TOGGLE`, JSON.stringify({}))).not.toThrow()
            expect(settings.set).not.toHaveBeenCalled()
        })

        test('does not throw if settings.set itself throws', () => {
            settings.set.mockImplementation(() => { throw new Error('settings unavailable') })

            expect(() => emit(`incyclist/features/${UUID}/SAMPLE_TOGGLE`, JSON.stringify({ value: true }))).not.toThrow()
        })

    })

})
