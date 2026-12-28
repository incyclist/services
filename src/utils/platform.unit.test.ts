import type { AppChannel, IAppInfo } from '../api/appInfo'
import { isDesktopApp, isMobileApp, isTV } from './platform'

const appInfo = (channel?: string) => ({ getChannel: () => channel as AppChannel })

describe('platform', () => {
    test.each([
        ['mobile', true, false],
        ['tv', true, false],
        ['desktop', false, true],
        ['web', false, true],
        ['backend', false, false],
        [undefined, false, false],
    ])('%s: mobile app %s, desktop app %s', (channel, mobile, desktop) => {
        expect(isMobileApp(appInfo(channel))).toBe(mobile)
        expect(isDesktopApp(appInfo(channel))).toBe(desktop)
    })

    test('isTV: only for the channel tv', () => {
        expect(isTV(appInfo('tv'))).toBe(true)
        expect(isTV(appInfo('mobile'))).toBe(false)
        expect(isTV(undefined)).toBe(false)
    })

    test('no appInfo binding, or one without a channel: neither', () => {
        expect(isMobileApp(undefined)).toBe(false)
        expect(isDesktopApp(undefined)).toBe(false)
        expect(isMobileApp({} as IAppInfo)).toBe(false)
        expect(isDesktopApp({} as IAppInfo)).toBe(false)
    })
})
