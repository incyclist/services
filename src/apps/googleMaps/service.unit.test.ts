import { Inject } from '../../base/decorators'
import { GoogleMapsService } from './service'

describe('GoogleMapsService', () => {

    let service: GoogleMapsService
    let settingsValues: Record<string, unknown>
    let channel: string

    const UserSettingsMock = {
        getValue: jest.fn((key: string, def: unknown) => settingsValues[key] ?? def),
        get: jest.fn((key: string, def: unknown) => settingsValues[key] ?? def),
        requestNotifyOnChange: jest.fn(),
    }
    const BindingsMock = {
        appInfo: { getChannel: jest.fn(() => channel) }
    }

    const create = () => {
        service = new GoogleMapsService()
    }

    beforeEach(() => {
        settingsValues = {}
        channel = 'electron'
        Inject('UserSettings', UserSettingsMock)
        Inject('Bindings', BindingsMock)
    })

    afterEach(() => {
        // @Singleton: drop the cached instance so every test starts with a fresh latch
        (service as unknown as { reset: () => void }).reset()
        Inject('UserSettings', null)
        Inject('Bindings', null)
        jest.clearAllMocks()
    })

    describe('hasActivePersonalApiKey', () => {
        test('no key configured', () => {
            create()
            expect(service.hasActivePersonalApiKey()).toBe(false)
        })

        test('key configured before first getApiKey', async () => {
            settingsValues['GOOGLE_MAPS_API_KEY'] = 'AIzaKey'
            create()
            await service.getApiKey()
            expect(service.hasActivePersonalApiKey()).toBe(true)
        })

        test('blank key counts as no key', async () => {
            settingsValues['GOOGLE_MAPS_API_KEY'] = '  '
            create()
            await service.getApiKey()
            expect(service.hasActivePersonalApiKey()).toBe(false)
        })

        test('key saved after the first getApiKey is not active', async () => {
            create()
            await service.getApiKey()
            settingsValues['GOOGLE_MAPS_API_KEY'] = 'AIzaKey'
            expect(service.hasActivePersonalApiKey()).toBe(false)
        })

        test('key cleared after the first getApiKey stays active', async () => {
            settingsValues['GOOGLE_MAPS_API_KEY'] = 'AIzaKey'
            create()
            await service.getApiKey()
            settingsValues['GOOGLE_MAPS_API_KEY'] = ''
            expect(service.hasActivePersonalApiKey()).toBe(true)
        })

        test('latches from settings when called before getApiKey', async () => {
            settingsValues['GOOGLE_MAPS_API_KEY'] = 'AIzaKey'
            create()
            expect(service.hasActivePersonalApiKey()).toBe(true)
            settingsValues['GOOGLE_MAPS_API_KEY'] = 'Other'
            await service.getApiKey()
            expect(service.hasActivePersonalApiKey()).toBe(true)
        })

        test.each(['mobile', 'tv'])('always false on %s', async (appChannel) => {
            channel = appChannel
            settingsValues['GOOGLE_MAPS_API_KEY'] = 'AIzaKey'
            create()
            await service.getApiKey()
            expect(service.hasActivePersonalApiKey()).toBe(false)
        })

        test('development mode does not count as a personal key', async () => {
            settingsValues['mode'] = 'development'
            create()
            await service.getApiKey()
            expect(service.hasActivePersonalApiKey()).toBe(false)
        })

        test('fails closed if settings cannot be read', () => {
            UserSettingsMock.getValue.mockImplementationOnce(() => { throw new Error('not ready') })
            create()
            expect(service.hasActivePersonalApiKey()).toBe(false)
        })
    })

    describe('isPersonalApiKeyPendingRestart', () => {
        test('false if nothing changed', async () => {
            settingsValues['GOOGLE_MAPS_API_KEY'] = 'AIzaKey'
            create()
            await service.getApiKey()
            expect(service.isPersonalApiKeyPendingRestart()).toBe(false)
        })

        test('true if a key was saved after launch', async () => {
            create()
            await service.getApiKey()
            settingsValues['GOOGLE_MAPS_API_KEY'] = 'AIzaKey'
            expect(service.isPersonalApiKeyPendingRestart()).toBe(true)
        })

        test('true if the key was replaced after launch', async () => {
            settingsValues['GOOGLE_MAPS_API_KEY'] = 'AIzaKey'
            create()
            await service.getApiKey()
            settingsValues['GOOGLE_MAPS_API_KEY'] = 'AIzaOther'
            expect(service.isPersonalApiKeyPendingRestart()).toBe(true)
        })

        test('false if the key was cleared', async () => {
            settingsValues['GOOGLE_MAPS_API_KEY'] = 'AIzaKey'
            create()
            await service.getApiKey()
            settingsValues['GOOGLE_MAPS_API_KEY'] = ''
            expect(service.isPersonalApiKeyPendingRestart()).toBe(false)
        })

        test('false for a blank key', async () => {
            create()
            await service.getApiKey()
            settingsValues['GOOGLE_MAPS_API_KEY'] = ' '
            expect(service.isPersonalApiKeyPendingRestart()).toBe(false)
        })

        test.each(['mobile', 'tv'])('always false on %s', async (appChannel) => {
            channel = appChannel
            create()
            await service.getApiKey()
            settingsValues['GOOGLE_MAPS_API_KEY'] = 'AIzaKey'
            expect(service.isPersonalApiKeyPendingRestart()).toBe(false)
        })
    })

    describe('onPersonalApiKeySet', () => {
        test('emits reload while the API is not loaded', () => {
            create()
            const onReload = jest.fn()
            service.on('reload', onReload)
            service.onPersonalApiKeySet()
            expect(onReload).toHaveBeenCalledTimes(1)
        })

        test('does not emit reload once the API is loaded', () => {
            create()
            service.setApi({})
            const onReload = jest.fn()
            service.on('reload', onReload)
            service.onPersonalApiKeySet()
            expect(onReload).not.toHaveBeenCalled()
        })
    })
    describe('logLicenseUsage', () => {
        const GOOGLE_JS = { provider:'google', licenseType:'js' } as const
        const GOOGLE_NATIVE = { provider:'google', licenseType:'native' } as const
        const APPLE_NATIVE = { provider:'apple', licenseType:'native' } as const

        test.each([
            // apiType, source, personal key, mode, expected legacy event
            ['sv', GOOGLE_JS, undefined, 'production', 'streetview license consumed'],
            ['sat', GOOGLE_JS, undefined, 'production', 'map license consumed'],
            ['sv', GOOGLE_NATIVE, undefined, 'production', 'streetview license consumed'],
            ['sv', GOOGLE_JS, 'AIzaKey', 'production', undefined],
            ['sat', GOOGLE_JS, undefined, 'development', undefined],
            ['sat', APPLE_NATIVE, undefined, 'production', undefined],
        ] as const)('%s %o key=%s mode=%s -> legacy=%s', (apiType, source, key, mode, legacy) => {
            settingsValues['GOOGLE_MAPS_API_KEY'] = key
            settingsValues['mode'] = mode
            create()
            const logEvent = jest.spyOn(service, 'logEvent')

            service.logLicenseUsage(apiType, source, { svRole:'main' })

            const info = expect.objectContaining({
                message:'maps api license usage info', provider:source.provider, licenseType:source.licenseType,
                apiType, hasPersonalKey: key!==undefined, isDevelopment: mode==='development', cnt:1, svRole:'main'
            })
            if (legacy) {
                expect(logEvent).toHaveBeenCalledTimes(2)
                expect(logEvent).toHaveBeenNthCalledWith(1, expect.objectContaining({ message:legacy, cnt:1, svRole:'main' }))
                expect(logEvent).toHaveBeenNthCalledWith(2, info)
            }
            else {
                expect(logEvent).toHaveBeenCalledTimes(1)
                expect(logEvent).toHaveBeenCalledWith(info)
            }
        })
    })

    describe('getMapsScriptUrl', () => {
        const PROXY = 'https://dlws.incyclist.com/api/v1/maps'
        const GOOGLE = 'https://maps.googleapis.com/maps/api/js'
        const KEY = 'AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q'

        test('no key: the proxy of the backend, with the uuid', () => {
            create()
            expect(service.getMapsScriptUrl(undefined, 'abc-1')).toBe(`${PROXY}?uuid=abc-1`)
        })

        test('no key and no uuid: the plain address', () => {
            create()
            expect(service.getMapsScriptUrl()).toBe(PROXY)
        })

        test.each(['', '   '])('a blank key (%j) is no key: the proxy, without a key', (blank) => {
            create()
            expect(service.getMapsScriptUrl(blank, 'abc-1')).toBe(`${PROXY}?uuid=abc-1`)
        })

        test('development: the proxy with key=development', () => {
            create()
            expect(service.getMapsScriptUrl('development', 'abc-1')).toBe(`${PROXY}?key=development&uuid=abc-1`)
        })

        test('a personal key: straight from Google, the proxy is not involved and gets neither key nor uuid', () => {
            create()
            const url = service.getMapsScriptUrl(KEY, 'abc-1')
            expect(url).toBe(`${GOOGLE}?key=${KEY}`)
            expect(url).not.toContain('abc-1')
            expect(url).not.toContain('incyclist')
        })

        test('a personal key is trimmed and URL-encoded', () => {
            create()
            expect(service.getMapsScriptUrl(`  ${KEY} `, 'abc-1')).toBe(`${GOOGLE}?key=${KEY}`)
            expect(service.getMapsScriptUrl('a b&c', 'abc-1')).toBe(`${GOOGLE}?key=a%20b%26c`)
        })

        test('the uuid is URL-encoded', () => {
            create()
            expect(service.getMapsScriptUrl(undefined, 'a b&c')).toBe(`${PROXY}?uuid=a%20b%26c`)
        })

        test('another backend domain: the proxy moves with it, a personal key still goes to Google', () => {
            settingsValues = { DOMAIN: 'example.org' }
            create()
            expect(service.getMapsScriptUrl(undefined, 'abc-1')).toBe('https://dlws.example.org/api/v1/maps?uuid=abc-1')
            expect(service.getMapsScriptUrl(KEY, 'abc-1')).toBe(`${GOOGLE}?key=${KEY}`)
        })

        test('an explicit MAPS_API_URL is used for every key, as before (developers point it at their own proxy)', () => {
            settingsValues = { MAPS_API_URL: 'http://localhost:3999/api/v1/maps' }
            create()
            expect(service.getMapsScriptUrl(undefined, 'abc-1')).toBe('http://localhost:3999/api/v1/maps?uuid=abc-1')
            expect(service.getMapsScriptUrl(KEY, 'abc-1')).toBe(`http://localhost:3999/api/v1/maps?key=${KEY}&uuid=abc-1`)
        })
    })

    describe('getMapsDownloadUrl', () => {
        test('the final address of the backend, the dlws service', () => {
            create()
            expect(service.getMapsDownloadUrl()).toBe('https://dlws.incyclist.com/api/v1/maps')
        })

        test('follows the DOMAIN setting', () => {
            settingsValues = { DOMAIN: 'example.org' }
            create()
            expect(service.getMapsDownloadUrl()).toBe('https://dlws.example.org/api/v1/maps')
        })
    })
})
