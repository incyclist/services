import { getAddressText } from './urls'

describe('getAddressText', () => {
    test.each([
        ['https://incyclist.com/privacy', 'incyclist.com/privacy'],
        ['https://www.strava.com/clubs/1029407', 'strava.com/clubs/1029407'],
        ['http://incyclist.com/', 'incyclist.com'],
        ['https://join.slack.com/t/a/b-C_d', 'join.slack.com/t/a/b-C_d'],
    ])('%s', (url, expected) => {
        expect(getAddressText(url)).toBe(expected)
    })
})
