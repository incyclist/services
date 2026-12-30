import { IncyclistCapability } from "incyclist-devices"
import type { BluetoothAccessInfo } from '../access/model'
import { BluetoothAction, BluetoothIssue, getBluetoothIssue, getBluetoothIssueDisplay } from './bluetooth'

export type PairingRole = 'required' | 'optional'

export interface PairingCapabilityRole {
    capability: IncyclistCapability
    role: PairingRole
    descriptor: string
}

export const PAIRING_CAPABILITY_ROLES: ReadonlyArray<PairingCapabilityRole> = [
    { capability: IncyclistCapability.Control,    role: 'required', descriptor: 'control' },
    { capability: IncyclistCapability.Power,      role: 'required', descriptor: 'power' },
    { capability: IncyclistCapability.Speed,      role: 'required', descriptor: 'speed' },
    { capability: IncyclistCapability.HeartRate,  role: 'optional', descriptor: 'heartrate' },
    { capability: IncyclistCapability.Cadence,    role: 'optional', descriptor: 'cadence' },
    { capability: IncyclistCapability.AppControl, role: 'optional', descriptor: 'app_control' },
]

export type PairingInterfaceId = 'ant' | 'ble' | 'serial' | 'tcpip' | 'wifi'
export type PairingPlatform = 'desktop' | 'mobile'

export interface PairingInterfaceState {
    id: PairingInterfaceId
    enabled: boolean
    available: boolean
    permissionDenied?: boolean
    bluetooth?: BluetoothAccessInfo
}

const INTERFACE_LABELS: Record<PairingInterfaceId, string> = {
    ant: 'ANT+',
    ble: 'Bluetooth',
    serial: 'Serial',
    tcpip: 'TCP/IP',
    wifi: 'Wi-Fi',
}

// Desktop's S1 ("can't search") has two different questions to answer, and they don't share one
// interface set:
// - can anything actually scan? Wi-Fi (DirectConnect) genuinely does, and on non-Windows it's
//   always on (invisible to the rider, see DeviceConfigurationService) - so it must count here, or
//   S1 falsely claims nothing can search while Wi-Fi devices are still being found.
// - what do we *name* in the message? Wi-Fi stays out of that: the rider has no control the app
//   can point them to, so a broken/off Wi-Fi is silent, exactly like desktop Bluetooth, serial and
//   TCP failures (ux.md 6, "Silent").
const DESKTOP_SCAN_INTERFACES = new Set<PairingInterfaceId>(['ble', 'ant', 'wifi'])
const DESKTOP_NAMED_INTERFACES = new Set<PairingInterfaceId>(['ble', 'ant'])

const scanInterfaces = (interfaces: ReadonlyArray<PairingInterfaceState>, platform: PairingPlatform) =>
    platform === 'desktop'
        ? interfaces.filter(i => DESKTOP_SCAN_INTERFACES.has(i.id))
        : interfaces

const namedInterfaces = (interfaces: ReadonlyArray<PairingInterfaceState>, platform: PairingPlatform) =>
    platform === 'desktop'
        ? interfaces.filter(i => DESKTOP_NAMED_INTERFACES.has(i.id))
        : interfaces

export const canScanWithInterfaces = (interfaces: ReadonlyArray<PairingInterfaceState>, platform: PairingPlatform): boolean =>
    scanInterfaces(interfaces, platform).some(i => i.enabled && i.available)

export const getUnavailableInterfaces = (interfaces: ReadonlyArray<PairingInterfaceState>, platform: PairingPlatform): PairingInterfaceId[] =>
    namedInterfaces(interfaces, platform).filter(i => i.enabled && !i.available).map(i => i.id)

// a Wi-Fi-off hint on mobile is left out until it's confirmed on a device that the mobile Wi-Fi
// interface really reports itself unavailable while Wi-Fi is off
export type PairingHint = `bluetooth-${BluetoothIssue}` | 'ant'

export interface PairingHintInput {
    platform: PairingPlatform
    interfaces: ReadonlyArray<PairingInterfaceState>
    anyDeviceSelected: boolean
    /** the interface of the configured trainer; not set without a trainer */
    trainerInterface?: string
    /** the page's search has ended and found nothing to ride with */
    searchEndedWithNothing?: boolean
}

const isBrokenInterface = (interfaces: ReadonlyArray<PairingInterfaceState>, id: PairingInterfaceId): PairingInterfaceState | undefined =>
    interfaces.find(i => i.id === id && i.enabled && !i.available)

// a trainer on another interface doesn't need Bluetooth. A rider who turned Bluetooth off in the app
// did so on purpose: it's only worth a word if their trainer needs it, or nothing was found without it.
const getBluetoothHint = (input: PairingHintInput): PairingHint | undefined => {
    const { interfaces, trainerInterface, searchEndedWithNothing } = input
    if (trainerInterface && trainerInterface !== 'ble') return undefined

    const issue = getBluetoothIssue(interfaces.find(i => i.id === 'ble'))
    if (!issue || (issue === 'disabled' && !trainerInterface && !searchEndedWithNothing)) return undefined
    return `bluetooth-${issue}`
}

/**
 * Hint for a partially failing interface.
 * - mobile: why Bluetooth can't find the devices, unless the configured trainer doesn't use Bluetooth
 * - desktop: a missing ANT+ stick, only while no device is selected. Disabled interfaces never trigger
 *   a hint; Bluetooth, serial and TCP stay silent.
 */
export const getPairingHint = (input: PairingHintInput): PairingHint | undefined => {
    if (input.platform === 'mobile') return getBluetoothHint(input)
    if (input.anyDeviceSelected) return undefined

    if (isBrokenInterface(input.interfaces, 'ant')) return 'ant'
    return undefined
}

/**
 * The status line's states:
 * - S1 nothing can search, S1b a partial outage: no ANT+ stick on first use (desktop), or the reason why
 *   Bluetooth can't find devices (mobile);
 * - S2 ready, with its variants S2b (riding on the fallback), S2c (the trainer came back while on the
 *   fallback), S2d (ready while Resistance is switched off), S2e (ready, search found no trainer) and
 *   S2w (found something, the search is still looking for more);
 * - S3 connecting, S4 getting ready, S5 searching, S6 still searching after the help threshold;
 * - S7 the configured trainer can't be reached, with its variants S7a (an attempt the rider started
 *   by taking the trainer back into use is running) and S7b (that attempt didn't reach it either);
 *   S8 every required capability is switched off;
 * - S9 the search finished and found nothing.
 */
export type PairingStatusId = 'S1' | 'S1b' | 'S2' | 'S2b' | 'S2c' | 'S2d' | 'S2e' | 'S2w' | 'S3' | 'S4' | 'S5' | 'S6' | 'S7' | 'S7a' | 'S7b' | 'S8' | 'S9'

/** How long a partial outage has to hold, after the page has finished getting ready, before S1b shows. */
export const PARTIAL_OUTAGE_DEBOUNCE_MS = 2000

/** Where the configured trainer's connection attempt stands (see the Pairing page guidance). */
export type PairingStatusTrainerPhase = 'connecting' | 'connected' | 'unavailable'

/**
 * A connection attempt the rider started while the trainer can't be reached: `running` while it
 * runs, `failed` once it failed or timed out (until the rider starts another one). Not set otherwise.
 */
export type PairingTrainerRetry = 'running' | 'failed'

export interface PairingStatusInput extends PairingHintInput {
    initialising: boolean
    searching: boolean
    canStartRide: boolean
    readyDeviceName?: string
    connectingDeviceName?: string
    connectingIsTrainer?: boolean
    /** a search is running, something to ride with was found, and the search is still looking for more */
    stillLooking?: boolean
    /** the page's search has ended without a trainer (the ready text then says so) */
    searchEndedWithoutTrainer?: boolean
    /** only set while a trainer is configured */
    trainerPhase?: PairingStatusTrainerPhase
    /** the rider's own attempt to reach the trainer; only shown while the trainer can't be reached */
    trainerRetry?: PairingTrainerRetry
    /** the configured trainer's name, for display only */
    trainerName?: string
    /** Resistance, Power and Speed are all switched off */
    allRequiredSwitchedOff?: boolean
    /** Resistance is switched off with its trainer still remembered */
    resistanceSwitchedOff?: boolean
    /** the ride falls back to a power meter or speed sensor because the trainer isn't available */
    fallbackActive?: boolean
    /** the trainer connected while the fallback was active, and the page says so for a moment */
    fallbackReverted?: boolean
    /** the page has been searching for longer than the help threshold */
    helperThresholdReached?: boolean
    /** when the partial-outage condition started to hold, once the page had finished getting ready */
    partialOutageSince?: number
    /** the current time, for the partial-outage hold; defaults to now */
    now?: number
}

const getReadyStatus = (input: PairingStatusInput): PairingStatusId => {
    if (input.fallbackReverted) return 'S2c'
    if (input.fallbackActive) return 'S2b'
    if (input.resistanceSwitchedOff) return 'S2d'
    if (input.searchEndedWithoutTrainer) return 'S2e'
    return 'S2'
}

const isPartialOutageShown = (input: PairingStatusInput): boolean => {
    if (input.partialOutageSince === undefined || !getPairingHint(input))
        return false
    const now = input.now ?? Date.now()
    return now - input.partialOutageSince >= PARTIAL_OUTAGE_DEBOUNCE_MS
}

const UNAVAILABLE_STATUS_BY_RETRY: Record<PairingTrainerRetry, PairingStatusId> = { running: 'S7a', failed: 'S7b' }

// the trainer's own states: S3 while its attempt runs, S7 once it can't be reached (S7a/S7b around an
// attempt the rider started). While it can't be reached, nothing connecting - the trainer's own
// retries or any other device - brings S3 back.
const getTrainerStatus = (input: PairingStatusInput): PairingStatusId | undefined => {
    if (input.trainerPhase === 'connecting') return 'S3'
    if (input.trainerPhase === 'unavailable')
        return input.trainerRetry ? UNAVAILABLE_STATUS_BY_RETRY[input.trainerRetry] : 'S7'
    if (input.connectingDeviceName) return 'S3'
    return undefined
}

const getSearchingStatus = (input: PairingStatusInput): PairingStatusId => {
    if (input.initialising) return 'S4'
    if (input.searchEndedWithNothing) return 'S9'
    return input.helperThresholdReached ? 'S6' : 'S5'
}

/**
 * Priority: S1 > S2w > S2 (S2c > S2b > S2d > S2e > S2) > S8 > S3/S7 > S1b > S4 > S9 > S6/S5.
 * - S1b comes before S3/S7 if the configured trainer uses Bluetooth: the trainer can't be reached
 *   because of it, and waking it up wouldn't help.
 * - S3 shows while the configured trainer is still connecting, or for any connecting device without a
 *   configured trainer; once the trainer can't be reached, S7 holds instead.
 * - S1b needs the partial outage to have held for {@link PARTIAL_OUTAGE_DEBOUNCE_MS}; the caller
 *   keeps `partialOutageSince` and re-evaluates once that time has passed.
 */
export const derivePairingStatus = (input: PairingStatusInput): PairingStatusId => {
    if (!canScanWithInterfaces(input.interfaces, input.platform)) return 'S1'
    if (input.stillLooking) return 'S2w'
    if (input.canStartRide) return getReadyStatus(input)
    if (input.allRequiredSwitchedOff) return 'S8'

    const partialOutageShown = isPartialOutageShown(input)
    if (partialOutageShown && input.trainerInterface === 'ble') return 'S1b'

    const trainerStatus = getTrainerStatus(input)
    if (trainerStatus) return trainerStatus

    if (partialOutageShown) return 'S1b'
    return getSearchingStatus(input)
}

export type PairingTextVariant = 'full' | 'short'

export interface PairingGuidanceParams {
    platform?: PairingPlatform
    unavailable?: ReadonlyArray<PairingInterfaceId>
    hint?: PairingHint
    /** S1, S1b on mobile: what the app knows about the device's Bluetooth access */
    bluetooth?: BluetoothAccessInfo
    rideMode?: boolean
    deviceName?: string
    isTrainer?: boolean
    /** S2w: the capabilities the search is still looking for, in tile order */
    missing?: ReadonlyArray<string>
    /** S3 for the configured trainer, S7, S7a, S7b: the trainer's name */
    trainerName?: string
    /** S8: at least one of the switched-off capabilities still remembers its device, so it has a switch */
    switchedOffCanToggle?: boolean
    /** S2b: what the ride falls back to */
    fallbackCapability?: 'power' | 'speed'
}

/**
 * Tile copy while the configured trainer can't be reached: the role lines, and the footers of the
 * Resistance tile (also while an attempt the rider started runs, and while the ride falls back to
 * another device), of tiles holding the trainer, of a separate connected power meter or speed sensor,
 * and of an empty power or speed tile before and after the rider said the trainer isn't available.
 */
export type PairingTileTextId = 'tile-role-trainer' | 'tile-role-via-trainer' | 'tile-trainer-waiting' | 'tile-trainer-connecting'
    | 'tile-waiting-for-trainer' | 'tile-optional-for-now' | 'tile-tap-to-add' | 'tile-tap-to-use-again' | 'tile-not-used'

export type PairingGuidanceId = PairingStatusId | PairingTileTextId | 'row-required' | 'row-required-trainer' | 'row-required-trainer-waiting'
    | 'row-ready' | 'row-ready-without-resistance' | 'row-optional'
    | 'row-searching-trainer' | 'row-searching-found'

export interface PairingGuidanceText {
    text: string
    link?: string
    /** what the link does, if it solves a Bluetooth issue */
    action?: BluetoothAction
    subtext?: string
    /**
     * `text` without a tip that only makes sense with no other guidance nearby (e.g. a "pedal to
     * wake it" aside) - for when the helper panel is open beside this text and already covers that
     * ground. Only set where `text` actually has something to drop; otherwise callers fall back to
     * `text` itself.
     */
    stateOnlyText?: string
}

const formatList = (names: string[]): string => {
    if (names.length <= 1) return names.join('')
    return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

const getHintText = (hint: PairingHint, bluetooth: BluetoothAccessInfo | undefined, isShort: boolean): PairingGuidanceText => {
    if (hint === 'ant')
        return { text: 'ANT+ stick not found. If you use one, plug it in, try another USB port, or close other apps that use it.' }

    const { text, shortText, link, action } = getBluetoothIssueDisplay(hint.slice('bluetooth-'.length) as BluetoothIssue, bluetooth)
    return { text: isShort ? shortText : text, ...(link ? { link, action } : {}) }
}

const getNoSearchText = (params: PairingGuidanceParams, isShort: boolean): PairingGuidanceText => {
    const names = (params.unavailable ?? []).map(id => INTERFACE_LABELS[id])
    const list = formatList(names)

    if (params.platform === 'mobile') {
        const { hint, bluetooth } = params
        const hintText = hint ? getHintText(hint, bluetooth, isShort) : undefined
        // both off: name both, the link still turns Bluetooth on
        const bothOff = hint === 'bluetooth-off' && names.length > 1
        if (hintText && !bothOff) return hintText

        const text = `${list} ${names.length > 1 ? 'are' : 'is'} off.`
        return { ...hintText, text: isShort ? text : `Can't search: ${text}` }
    }

    if (names.length === 2) return { text: `Can't search: ${list} are both unavailable.`, link: 'Check connections' }
    return { text: `Can't search: ${list} unavailable.`, link: 'Check connections' }
}

const SENSOR_NAMES: Record<string, string> = {
    heartrate: 'heart-rate monitor',
    cadence: 'cadence sensor',
    speed: 'speed sensor',
    power: 'power meter',
}

// names the most important thing still missing: the trainer, else the one sensor, else "other sensors"
const getStillLookingText = (device: string, missing: ReadonlyArray<string>, isShort: boolean): PairingGuidanceText => {
    if (missing.includes('control'))
        return isShort
            ? { text: `Found ${device}. Looking for a trainer…` }
            : { text: `Found ${device}. Still looking for a smart trainer: if you have one, pedal a few strokes to wake it up. No trainer? Stop searching.` }

    const sensors = missing.filter(c => SENSOR_NAMES[c] !== undefined).map(c => SENSOR_NAMES[c])
    if (sensors.length === 1)
        return isShort
            ? { text: `Found ${device}. Looking for a ${sensors[0]}…` }
            : { text: `Found ${device}. Still looking for a ${sensors[0]}. Don't have one? Stop searching.` }

    return isShort
        ? { text: `Found ${device}. Looking for other sensors…` }
        : { text: `Found ${device}. Still looking for other sensors, like a ${sensors[0] ?? SENSOR_NAMES.heartrate}. No more sensors? Stop searching.` }
}

const getReadyText = (device: string, rideMode: boolean | undefined, isShort: boolean): PairingGuidanceText => {
    if (isShort) return { text: `Ready to ride with ${device}.` }
    const tail = `You can add optional sensors, or press ${rideMode ? 'Start' : 'OK'}.`
    return { text: `Ready to ride with ${device}. ${tail}` }
}

const getReadyWithoutTrainerText = (device: string, isShort: boolean): PairingGuidanceText =>
    isShort
        ? { text: `Ready with ${device}. No trainer found.` }
        : { text: `Ready to ride with ${device}. No smart trainer found. Have one? Wake it up, then search again.` }

const getConnectingText = (device: string, isTrainer: boolean | undefined, isShort: boolean): PairingGuidanceText => {
    if (isTrainer)
        return { text: isShort ? `Connecting to ${device}…` : `Connecting to your trainer ${device}…` }
    return { text: `Connecting to ${device}…` }
}

const getReadyWithoutResistanceText = (device: string, isShort: boolean): PairingGuidanceText =>
    isShort
        ? { text: `Ready with ${device}. No resistance control.` }
        : { text: `Ready to ride with ${device}, without resistance control (Resistance is switched off).` }

const getFallbackText = (capability: PairingGuidanceParams['fallbackCapability'], isShort: boolean): PairingGuidanceText => {
    const sensor = capability === 'speed' ? SENSOR_NAMES.speed : SENSOR_NAMES.power
    return isShort
        ? { text: `Ready with ${sensor}. No resistance control.` }
        : { text: `Ready to ride with your ${sensor}, without resistance control, until you next open Devices.` }
}

const getFallbackRevertedText = (isShort: boolean): PairingGuidanceText =>
    isShort
        ? { text: 'Trainer connected. Resistance control is on.' }
        : { text: 'Your trainer connected. Resistance control is back on.' }

const getTrainerUnreachableText = (trainer: string, isShort: boolean): PairingGuidanceText =>
    isShort
        ? { text: `Can't reach ${trainer}. Pedal to wake it`, link: 'Not available?', stateOnlyText: `Can't reach ${trainer}.` }
        : {
            text: `Can't reach your trainer ${trainer}. Pedal a few strokes to wake it up.`,
            link: 'Not available today?',
            stateOnlyText: `Can't reach your trainer ${trainer}.`,
        }

const getTrainerRetryRunningText = (trainer: string, isShort: boolean): PairingGuidanceText =>
    isShort
        ? { text: `Trying to reach ${trainer}…`, link: 'Not available?' }
        : { text: `Trying to reach your trainer ${trainer}…`, link: 'Not available today?' }

const getTrainerRetryFailedText = (trainer: string, isShort: boolean): PairingGuidanceText =>
    isShort
        ? { text: `Still can't reach ${trainer}`, link: 'Not available?' }
        : {
            text: `Still can't reach your trainer ${trainer}. Check it's switched on and not connected to another app.`,
            link: 'Not available today?',
            stateOnlyText: `Still can't reach your trainer ${trainer}.`,
        }

const getAllSwitchedOffText = (canToggle: boolean | undefined, isShort: boolean): PairingGuidanceText => {
    if (isShort)
        return { text: canToggle ? 'To ride: all switched off. Switch one on.' : 'To ride: all switched off. Tap one to choose.' }
    const remedy = canToggle ? 'Switch one back on to ride.' : 'Tap one to choose a device.'
    return { text: `Resistance, Power and Speed are all switched off. ${remedy}` }
}

const getStillSearchingText = (isShort: boolean): PairingGuidanceText =>
    isShort
        ? { text: 'Still searching', link: 'Need help?' }
        : { text: 'Still searching…', link: "Can't find your trainer?" }

const getSearchingText = (isShort: boolean): PairingGuidanceText =>
    isShort
        ? { text: 'Searching… Pedal to wake your trainer.' }
        : { text: 'Searching for devices… Tip: pedal a few strokes to wake up your trainer.' }

const getSearchEndedText = (isShort: boolean): PairingGuidanceText =>
    isShort
        ? { text: 'Nothing found. Wake it, then search again.' }
        : { text: 'Search finished, nothing found. Wake your trainer or sensor (pedal a few strokes or press a button), then search again.' }

const getRowLabelText = (id: PairingGuidanceId): PairingGuidanceText | undefined => {
    switch (id) {
        case 'row-required':
            return { text: 'TO RIDE', subtext: 'connect any one' }
        case 'row-required-trainer':
            return { text: 'TO RIDE', subtext: 'connecting to your trainer' }
        case 'row-required-trainer-waiting':
            return { text: 'TO RIDE', subtext: 'waiting for your trainer' }
        case 'row-ready':
            return { text: '✓ READY TO RIDE' }
        case 'row-ready-without-resistance':
            return { text: '✓ READY TO RIDE', subtext: 'without resistance control' }
        case 'row-optional':
            return { text: 'OPTIONAL', subtext: 'extras, not needed' }
        case 'row-searching-trainer':
            return { text: 'TO RIDE', subtext: 'still looking for a trainer' }
        case 'row-searching-found':
            return { text: 'TO RIDE', subtext: 'trainer found' }
        default:
            return undefined
    }
}

const getTileText = (id: PairingGuidanceId, isShort: boolean): PairingGuidanceText | undefined => {
    switch (id) {
        case 'tile-role-trainer':
            return { text: 'Your trainer' }
        case 'tile-role-via-trainer':
            return { text: 'via your trainer' }
        case 'tile-trainer-waiting':
            return { text: isShort ? 'Waiting…' : 'Waiting to connect' }
        case 'tile-trainer-connecting':
            // the rider's own attempt: the same words a connecting tile shows
            return { text: 'Connecting…' }
        case 'tile-tap-to-use-again':
            return { text: 'Tap to use again' }
        case 'tile-not-used':
            return { text: 'Not used' }
        case 'tile-waiting-for-trainer':
            // the short footer says the state only: the role line above it already says "via your trainer"
            return { text: isShort ? 'Waiting…' : 'Waiting for trainer' }
        case 'tile-optional-for-now':
            return { text: 'Optional for now' }
        case 'tile-tap-to-add':
            return { text: 'Tap to add' }
        default:
            return undefined
    }
}

export const getPairingGuidanceText = (
    id: PairingGuidanceId,
    params: PairingGuidanceParams = {},
    variant: PairingTextVariant = 'full'
): PairingGuidanceText => {
    const rowLabel = getRowLabelText(id)
    if (rowLabel) return rowLabel

    const isShort = variant === 'short'
    const tileText = getTileText(id, isShort)
    if (tileText) return tileText

    const device = params.deviceName ?? ''

    switch (id as PairingStatusId) {
        case 'S1':
            return getNoSearchText(params, isShort)
        case 'S1b':
            return getHintText(params.hint!, params.bluetooth, isShort)
        case 'S2':
            return getReadyText(device, params.rideMode, isShort)
        case 'S2b':
            return getFallbackText(params.fallbackCapability, isShort)
        case 'S2c':
            return getFallbackRevertedText(isShort)
        case 'S2d':
            return getReadyWithoutResistanceText(device, isShort)
        case 'S2e':
            return getReadyWithoutTrainerText(device, isShort)
        case 'S2w':
            return getStillLookingText(device, params.missing ?? [], isShort)
        case 'S3':
            return getConnectingText(device, params.isTrainer, isShort)
        case 'S4':
            return { text: 'Getting ready to search…' }
        case 'S5':
            return getSearchingText(isShort)
        case 'S6':
            return getStillSearchingText(isShort)
        case 'S7':
            return getTrainerUnreachableText(params.trainerName ?? '', isShort)
        case 'S7a':
            return getTrainerRetryRunningText(params.trainerName ?? '', isShort)
        case 'S7b':
            return getTrainerRetryFailedText(params.trainerName ?? '', isShort)
        case 'S8':
            return getAllSwitchedOffText(params.switchedOffCanToggle, isShort)
        case 'S9':
            return getSearchEndedText(isShort)
    }
}

/**
 * The label of the ride row. While a search is still looking for more devices (`stillLooking`), it
 * says whether the trainer has been found; otherwise it follows whether a trainer is selected and,
 * if so, whether that trainer can't be reached right now.
 *
 * A ride that is ready on another device because the trainer isn't available (the fallback) says so,
 * and takes priority over waiting for the trainer.
 *
 * @param trainerSelected a trainer is configured on the Resistance tile
 * @param stillLooking a search is still looking for more devices
 * @param trainerPhase the configured trainer's connection phase, if known
 * @param fallbackReady the ride is ready on the fallback device, without the trainer
 */
export const getPairingRowLabelId = (
    trainerSelected: boolean,
    stillLooking: boolean = false,
    trainerPhase?: PairingStatusTrainerPhase,
    fallbackReady: boolean = false
): PairingGuidanceId => {
    if (stillLooking)
        return trainerSelected ? 'row-searching-found' : 'row-searching-trainer'
    if (fallbackReady)
        return 'row-ready-without-resistance'
    if (!trainerSelected)
        return 'row-required'
    // "connecting" would contradict the status line while the trainer can't be reached
    return trainerPhase === 'unavailable' ? 'row-required-trainer-waiting' : 'row-required-trainer'
}

export const getCapabilityHelpText = (capability: string, variant: PairingTextVariant = 'full'): string | undefined => {
    const isShort = variant === 'short'
    switch (capability) {
        case 'control': return 'Smart trainer'
        case 'power': return 'Power meter'
        case 'speed': return 'Speed sensor'
        case 'heartrate': return 'Heart-rate monitor'
        case 'cadence': return 'Cadence sensor'
        case 'app_control': return isShort ? 'Remote buttons' : 'Remote buttons, e.g. Zwift Play'
        default: return undefined
    }
}

export const getEmptyTileFooterText = (role: PairingRole): string =>
    role === 'required' ? 'Searching…' : 'Optional'

/**
 * A tile's part while the configured trainer can't be reached: `trainer` is the Resistance tile,
 * `via-trainer` any other tile holding the trainer, `separate` a power meter or speed sensor that is
 * a different device and connected.
 */
export type PairingTrainerRole = 'trainer' | 'via-trainer' | 'separate'

export interface PairingTileStateInput {
    capability: string
    role?: PairingRole
    /** the rider switched the capability off */
    disabled?: boolean
    /** the selected device's udid */
    selected?: string
    connectState?: string
    /** nothing can search */
    noSearch?: boolean
    /** the row is ready to ride */
    canStartRide?: boolean
    /** only set while a trainer is configured */
    trainerPhase?: PairingStatusTrainerPhase
    /** the rider's own attempt to reach the trainer */
    trainerRetry?: PairingTrainerRetry
    /** the configured trainer's udid */
    trainerUdid?: string
    /** the rider said in the helper that the trainer isn't available today */
    trainerUnavailablePicked?: boolean
    /** a power meter or speed sensor other than the trainer is connected */
    separateSensor?: boolean
    /** the ride falls back to another device because the trainer isn't available */
    fallbackActive?: boolean
}

export interface PairingTileState {
    trainerRole?: PairingTrainerRole
    /** the line under the title that says how the tile relates to the trainer */
    roleLabel?: string
    /** when set, shown as the footer instead of the state text, the connect state or the empty-tile footer */
    footerText?: { full: string, short: string }
    /** the page is waiting for this tile: it gets the amber outline */
    awaited: boolean
    /** a device is there but deliberately not used right now, because the ride falls back to another one */
    dimmed?: boolean
}

// the tiles that can stand in for the trainer when it isn't available
const TRAINER_REPLACEMENTS = new Set(['power', 'speed'])

const ACTIVE_TRAINER_PHASES = new Set<PairingStatusTrainerPhase>(['connecting', 'unavailable'])

const tileFooter = (id: PairingTileTextId): { full: string, short: string } => ({
    full: getPairingGuidanceText(id).text,
    short: getPairingGuidanceText(id, {}, 'short').text,
})

const tileRoleLabel = (id: PairingTileTextId): string => getPairingGuidanceText(id).text

// the ride falls back to another device: the Resistance tile, and every other tile still holding the
// trainer, are dimmed. A tap on the Resistance tile takes the trainer back into use.
const getFallbackTileState = (input: PairingTileStateInput): PairingTileState | undefined => {
    if (input.capability === 'control')
        return { trainerRole: 'trainer', roleLabel: tileRoleLabel('tile-role-trainer'), footerText: tileFooter('tile-tap-to-use-again'), awaited: false, dimmed: true }
    if (input.selected !== undefined && input.selected === input.trainerUdid)
        return { trainerRole: 'via-trainer', footerText: tileFooter('tile-not-used'), awaited: false, dimmed: true }
    return undefined
}

// the trainer can't be reached: the Resistance tile, tiles holding the trainer, and the power and
// speed tiles that could stand in for it. Any other tile keeps its usual state.
const getUnavailableTrainerTileState = (input: PairingTileStateInput): PairingTileState | undefined => {
    const { capability, selected, trainerUdid } = input

    if (input.fallbackActive)
        return getFallbackTileState(input)

    if (capability === 'control') {
        const footer = input.trainerRetry === 'running' ? 'tile-trainer-connecting' : 'tile-trainer-waiting'
        return { trainerRole: 'trainer', roleLabel: tileRoleLabel('tile-role-trainer'), footerText: tileFooter(footer), awaited: true }
    }

    const canReplace = TRAINER_REPLACEMENTS.has(capability)
    // the rider said the trainer isn't available, and nothing that could replace it is connected yet
    const needsReplacement = canReplace && input.trainerUnavailablePicked === true && !input.separateSensor

    if (selected !== undefined && selected === trainerUdid)
        return {
            trainerRole: 'via-trainer',
            roleLabel: tileRoleLabel('tile-role-via-trainer'),
            footerText: tileFooter(needsReplacement ? 'tile-tap-to-add' : 'tile-waiting-for-trainer'),
            awaited: needsReplacement,
        }

    if (!canReplace)
        return undefined
    if (!selected)
        return { footerText: tileFooter(needsReplacement ? 'tile-tap-to-add' : 'tile-optional-for-now'), awaited: needsReplacement }
    if (input.connectState === 'connected')
        // no footer override: a separate meter that's already connected looks exactly like any
        // other connected tile (T5) - the way to ride without the trainer lives in the status
        // line and helper, not as an action implied by this tile's footer
        return { trainerRole: 'separate', awaited: false }
    return undefined
}

// outside the trainer's own states: an empty required tile, and the Resistance tile while its trainer
// connects or can't be reached
const isAwaitedByDefault = (input: PairingTileStateInput): boolean => {
    if (!input.selected)
        return input.role === 'required'
    return input.capability === 'control' && input.trainerPhase !== undefined && ACTIVE_TRAINER_PHASES.has(input.trainerPhase)
}

/**
 * How a tile relates to the configured trainer, its footer when that overrides the usual one, and
 * whether the page is waiting for it (the amber outline).
 *
 * A switched-off tile and every tile while nothing can search have neither, and aren't waited for.
 * Otherwise, while the trainer can't be reached, the Resistance tile, tiles holding the trainer and
 * the power and speed tiles say how they relate to it. Nothing is waited for once the row is ready.
 *
 * @param input the tile, the trainer and what the rider said in the helper
 */
export const getPairingTileState = (input: PairingTileStateInput): PairingTileState => {
    if (input.disabled || input.noSearch)
        return { awaited: false }

    const trainerState = input.trainerPhase === 'unavailable' ? getUnavailableTrainerTileState(input) : undefined
    const state = trainerState ?? { awaited: isAwaitedByDefault(input) }
    return input.canStartRide ? { ...state, awaited: false } : state
}
