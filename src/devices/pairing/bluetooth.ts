import type { BluetoothAccessInfo } from '../access/model'

/**
 * Why Bluetooth can't find devices right now:
 * - `disabled` the rider turned it off in the app
 * - `permission` the app isn't allowed to use it, and the rider can still be asked
 * - `blocked` the app isn't allowed to use it, and only the device's settings can change that
 * - `off` Bluetooth is off on the device
 * - `location` Location is off on a device that needs it to search (Android 11 and older)
 */
export type BluetoothIssue = 'disabled' | 'permission' | 'blocked' | 'off' | 'location'

/** What solves a {@link BluetoothIssue}. The UI carries it out, as every platform does it differently. */
export type BluetoothAction = 'enable' | 'request-permission' | 'open-app-settings' | 'turn-on' | 'open-location-settings'

export interface BluetoothIssueDisplayProps {
    issue: BluetoothIssue
    text: string
    shortText: string
    /** the label of the link or button that solves it; not set if the app can't help */
    link?: string
    /** what the link or button does; set whenever `link` is */
    action?: BluetoothAction
}

export interface BluetoothInterfaceState {
    enabled: boolean
    available: boolean
    permissionDenied?: boolean
    bluetooth?: BluetoothAccessInfo
}

/**
 * The one reason to tell the rider, if Bluetooth can't find devices. Several can apply at once: the
 * order is the one in which they have to be solved.
 *
 * @param ble the state of the Bluetooth interface
 * @returns the reason, or `undefined` if Bluetooth can search
 */
export const getBluetoothIssue = (ble: BluetoothInterfaceState | undefined): BluetoothIssue | undefined => {
    if (!ble) return undefined
    if (!ble.enabled) return 'disabled'
    if (ble.permissionDenied) return ble.bluetooth?.permissionBlocked ? 'blocked' : 'permission'
    if (!ble.available) return 'off'
    return ble.bluetooth?.locationOff ? 'location' : undefined
}

const getOffDisplay = (turnOn: BluetoothAccessInfo['turnOn']): Omit<BluetoothIssueDisplayProps, 'issue'> => {
    const shortText = 'Bluetooth is off.'
    if (turnOn === 'control-centre')
        return { text: 'Bluetooth is off. Turn it on in Control Centre.', shortText }

    const text = 'Bluetooth is off on this device.'
    return turnOn === 'prompt' ? { text, shortText, link: 'Turn on', action: 'turn-on' } : { text, shortText }
}

/**
 * The texts for a Bluetooth issue, and what solves it. The status line, the Bluetooth settings and
 * the device lists all show this, so they never name different reasons.
 *
 * @param issue the reason, see {@link getBluetoothIssue}
 * @param info what the app knows about the device's Bluetooth access
 */
export const getBluetoothIssueDisplay = (issue: BluetoothIssue, info: BluetoothAccessInfo = {}): BluetoothIssueDisplayProps => {
    switch (issue) {
        case 'disabled':
            return { issue, text: 'Bluetooth is turned off in Incyclist.', shortText: 'Bluetooth is turned off in Incyclist.', link: 'Turn on', action: 'enable' }
        case 'permission':
            return { issue, text: "Incyclist isn't allowed to use Bluetooth.", shortText: 'Bluetooth not allowed.', link: 'Allow', action: 'request-permission' }
        case 'blocked':
            return {
                issue,
                text: info.permission === 'location'
                    ? "Allow Location for Incyclist. It's needed to find Bluetooth devices."
                    : 'Bluetooth is blocked for Incyclist. Allow it in the settings.',
                shortText: 'Bluetooth not allowed.',
                link: 'Open settings',
                action: 'open-app-settings',
            }
        case 'off':
            return { issue, ...getOffDisplay(info.turnOn) }
        case 'location':
            return {
                issue,
                text: 'Turn on Location so Android can find your Bluetooth devices.',
                shortText: 'Turn on Location to find devices.',
                link: 'Open settings',
                action: 'open-location-settings',
            }
    }
}
