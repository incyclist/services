import { getDomainUrl } from './domain'

describe('getDomainUrl', () => {

    test('uses the Incyclist backend without a domain', () => {
        expect(getDomainUrl('auth')).toBe('https://auth.incyclist.com')
        expect(getDomainUrl('auth', null)).toBe('https://auth.incyclist.com')
        expect(getDomainUrl('auth', '')).toBe('https://auth.incyclist.com')
    })

    test('uses the given domain', () => {
        expect(getDomainUrl('updates', 'example.org')).toBe('https://updates.example.org')
    })
})
