import { useUserSettings } from "../../../settings"
import { Route } from "../../base/model/route"
import { RouteInfo } from "../../base/types"
import { RouteCard } from "./RouteCard"
import { RouteSettings } from "./types"

describe('RouteCard - credits of a 3D world', () => {

    let store: Record<string, any>

    const createCard = (id = 'route-1') => {
        const description = { id, title: 'Test Route', hasVideo: false, hasGpx: true, hasWorld: true } as RouteInfo
        return new RouteCard(new Route(description, { id, title: 'Test Route', points: [] } as any))
    }
    const settingsKey = (id = 'route-1') => `routeSelection.world.prevSetting.${id}`

    beforeEach(() => {
        store = {}
        const settings = useUserSettings()
        settings.get = jest.fn((key: string, defValue?: any) => store[key] ?? defValue)
        settings.set = jest.fn((key: string, value: any) => { store[key] = value })
    })

    test('the settings of a route with a 3D world are not stored with those of a GPX route', () => {
        createCard().hideWorldCredits()

        expect(store['routeSelection.followRoute.prevSetting.route-1']).toBeUndefined()
        expect(store['routeSelection.world.prevSetting.route-1']).toBeDefined()
    })

    test('the choice is stored with the other settings of this route only', () => {
        createCard().hideWorldCredits()

        expect(store[settingsKey()].hideWorldCredits).toBe(true)
        expect(store[settingsKey('route-2')]).toBeUndefined()
    })

    test('the other settings of the route are kept', () => {
        store[settingsKey()] = { startPos: 1200, realityFactor: 80, type: 'Route' }

        createCard().hideWorldCredits()

        expect(store[settingsKey()]).toMatchObject({ startPos: 1200, realityFactor: 80, hideWorldCredits: true })
    })

    test('changing the start settings later does not lose the choice', () => {
        const card = createCard()
        card.hideWorldCredits()

        card.changeSettings({ startPos: 500, realityFactor: 100 } as RouteSettings)

        expect(store[settingsKey()]).toMatchObject({ startPos: 500, hideWorldCredits: true })
    })
})
