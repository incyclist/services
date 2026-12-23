import semver from 'semver'
import { getBindings } from '../../api'
import { useAppState } from '../../appstate'
import type { FeatureToggle } from '../../appstate/types'
import { SUPPORTED_WORLD_FORMAT_VERSIONS } from './orw/reader'

/**
 * Checks the toggles for 3D worlds on this channel: `VIRTUAL_WORLDS` everywhere, and on mobile also
 * `VIRTUAL_WORLDS_MOBILE` (mobile spike, default off: without it mobile rides such a route as a normal GPX route).
 *
 * @param hasFeature reads a feature toggle
 */
export const worldsAllowed = (hasFeature: (name: FeatureToggle) => boolean): boolean => {
    if (!hasFeature('VIRTUAL_WORLDS'))
        return false
    if (getBindings()?.appInfo?.getChannel() === 'mobile')
        return !!hasFeature('VIRTUAL_WORLDS_MOBILE')
    return true
}

/**
 * Checks if this installation can show 3D worlds (see `worldsAllowed`).
 */
export const worldsEnabled = (): boolean => {
    try {
        return worldsAllowed(name => useAppState().hasFeature(name))
    }
    catch {
        return false
    }
}

/**
 * Checks if a catalog entry with a world is offered by this installation.
 *
 * @param entry `hasWorld`, the app version the world needs (`minVersion`) and, if the entry carries it, the world block
 * @returns false if worlds are not available here, the app is older than the world needs or the format is not known
 */
export const isWorldOffered = (entry: { hasWorld?: boolean, minVersion?: string, world?: { formatVersion?: string } }): boolean => {
    if (!entry?.hasWorld || !worldsEnabled())
        return false
    const format = entry.world?.formatVersion
    if (format && !SUPPORTED_WORLD_FORMAT_VERSIONS.includes(format))
        return false
    if (entry.minVersion && semver.valid(entry.minVersion)) {
        // the route server checks `minVersion` against the version of the UI, not of the desktop shell
        const version = getBindings()?.appInfo?.getUIVersion()
        if (version && semver.valid(version) && semver.lt(version, entry.minVersion))
            return false
    }
    return true
}
