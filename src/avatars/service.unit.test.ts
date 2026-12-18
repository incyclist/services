import { AvatarService, AVATAR_COLORS, CURRENT_RIDER_AVATAR } from './service'

describe('AvatarService', () => {

    let service: AvatarService

    beforeEach(() => {
        service = new AvatarService()
        service.deleteAll()
    })

    describe('palette', () => {
        test('does not contain colors that are hard to see on the map', () => {
            expect(AVATAR_COLORS).not.toContain('yellow')
            expect(AVATAR_COLORS).not.toContain('lime')
            expect(AVATAR_COLORS).not.toContain('olive')
        })

        test('does not contain the gold of the current rider', () => {
            expect(AVATAR_COLORS).not.toContain(CURRENT_RIDER_AVATAR.helmet)
        })

        test('has no duplicates', () => {
            expect(new Set(AVATAR_COLORS).size).toBe(AVATAR_COLORS.length)
        })
    })

    describe('get', () => {
        test('current rider gets the gold helmet', () => {
            expect(service.get('current')).toEqual(CURRENT_RIDER_AVATAR)
        })

        test('current rider keeps the same avatar', () => {
            expect(service.get('current')).toBe(service.get('current'))
        })

        test('other riders never get the gold helmet or the avatar of the current rider', () => {
            service.get('current')
            const avatars = Array.from({ length: 40 }, (_, i) => service.get(`rider${i}`))

            avatars.forEach(a => {
                expect(a.helmet).not.toBe(CURRENT_RIDER_AVATAR.helmet)
                expect(a).not.toEqual(CURRENT_RIDER_AVATAR)
            })
        })

        test('the first riders get distinct shirts', () => {
            const shirts = Array.from({ length: 8 }, (_, i) => service.get(`rider${i}`).shirt)
            expect(new Set(shirts).size).toBe(8)
        })
    })

    describe('setCurrentRiderAvatar', () => {
        test('get returns the avatar that was set', () => {
            service.setCurrentRiderAvatar({ helmet: 'red', shirt: 'black' })
            expect(service.get('current')).toEqual({ helmet: 'red', shirt: 'black' })
        })
    })
})
