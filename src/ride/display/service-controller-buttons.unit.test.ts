import { RideDisplayService } from './service'

// what every button of a controller does during a ride. The key names are those reported by the devices library
describe('RideDisplayService - controller buttons', () => {

    let service:any
    let actions:unknown[][]

    beforeEach( ()=>{
        service = new RideDisplayService()
        actions = []
        for (const action of ['gearChange','adjustPower','forward','backward']) {
            jest.spyOn(service, action).mockImplementation( (...args:unknown[])=>{ actions.push([action,...args]) })
        }
    })
    afterEach( ()=>{ jest.restoreAllMocks() })

    const press = (key:string, duration=150) => service.onDeviceKeyPressed({key,duration}, 'udid')

    test.each([
        // Zwift Ride
        ['up',           [['adjustPower', true, false]]],
        ['down',         [['adjustPower', false, false]]],
        ['left',         []],
        ['right',        []],
        ['l-shift-up',   [['gearChange', 5]]],
        ['l-shift-down', [['gearChange', -5]]],
        ['l-power-up',   []],
        ['l-power',      []],
        ['a',            [['forward']]],
        ['b',            [['adjustPower', false, false, false]]],
        ['y',            [['adjustPower', true, false, false]]],
        ['z',            [['backward']]],
        ['r-shift-up',   [['gearChange', 1]]],
        ['r-shift-down', [['gearChange', -1]]],
        ['r-power-up',   []],
        ['r-power',      []],
    ])('%s', (key, expected) => {
        press(key)
        expect(actions).toEqual(expected)
    })

    test.each([
        ['up', ['adjustPower', true, true]],
        ['down', ['adjustPower', false, true]],
        ['y', ['adjustPower', true, true, false]],
        ['b', ['adjustPower', false, true, false]],
    ])('long press of %s', (key, expected) => {
        press(key, 1500)
        expect(actions).toEqual([expected])
    })
})
