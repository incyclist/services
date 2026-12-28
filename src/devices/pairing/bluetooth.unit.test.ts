import { BluetoothInterfaceState, BluetoothIssue, getBluetoothIssue, getBluetoothIssueDisplay } from './bluetooth'

const fine: BluetoothInterfaceState = { enabled: true, available: true }

describe('getBluetoothIssue', () => {
    it('nothing to tell if Bluetooth can search, or there is no Bluetooth interface', () => {
        expect(getBluetoothIssue(fine)).toBeUndefined()
        expect(getBluetoothIssue({ ...fine, bluetooth: { locationOff: false } })).toBeUndefined()
        expect(getBluetoothIssue(undefined)).toBeUndefined()
    })

    // every row solves the issue of the row before; the later ones still apply
    const all = { enabled: false, available: false, permissionDenied: true, bluetooth: { permissionBlocked: true, locationOff: true } }
    const order: Array<[BluetoothIssue, BluetoothInterfaceState]> = [
        ['disabled', all],
        ['blocked', { ...all, enabled: true }],
        ['permission', { ...all, enabled: true, bluetooth: { locationOff: true } }],
        ['off', { ...all, enabled: true, permissionDenied: false }],
        ['location', { ...all, enabled: true, permissionDenied: false, available: true }],
    ]

    it.each(order)('names one reason at a time: %s', (issue, state) => {
        expect(getBluetoothIssue(state)).toBe(issue)
    })
})

describe('getBluetoothIssueDisplay', () => {
    it('blocked for good: names the permission that the device asks for', () => {
        expect(getBluetoothIssueDisplay('blocked', { permission: 'location' }).text).toBe("Allow Location for Incyclist. It's needed to find Bluetooth devices.")
        expect(getBluetoothIssueDisplay('blocked', { permission: 'bluetooth' }).text).toBe('Bluetooth is blocked for Incyclist. Allow it in the settings.')
    })

    it('off: offers the system prompt if the app has one, and never a button that does nothing', () => {
        expect(getBluetoothIssueDisplay('off', { turnOn: 'prompt' })).toMatchObject({ link: 'Turn on', action: 'turn-on' })

        const ios = getBluetoothIssueDisplay('off', { turnOn: 'control-centre' })
        expect(ios.text).toBe('Bluetooth is off. Turn it on in Control Centre.')
        expect(ios.link).toBeUndefined()
        expect(ios.action).toBeUndefined()
    })
})
