import { isMobileApp } from '.'

describe('isMobileApp', () => {
    test.each(['mobile', 'tv'])('%s is the mobile app', (channel) => {
        expect(isMobileApp(channel)).toBe(true)
    })

    test.each(['desktop', 'web', 'backend', undefined])('%s is not the mobile app', (channel) => {
        expect(isMobileApp(channel)).toBe(false)
    })
})
