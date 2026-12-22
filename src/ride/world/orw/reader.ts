import type { OrwIndex, WorldTier } from "./types"

/** ORW format versions this build can read (0.x versions are not compatible with each other) */
export const SUPPORTED_WORLD_FORMAT_VERSIONS = ['0.1']

export const WORLD_TIERS: Array<WorldTier> = ['high', 'mid', 'low']

/** error of the world feature; `code` is shown to the rider and logged */
export class WorldError extends Error {
    constructor(public code: string, message: string) {
        super(message)
    }
}

const bytesToString = (data: string | ArrayBuffer | Uint8Array): string => {
    if (typeof data === 'string')
        return data
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
    if (typeof TextDecoder !== 'undefined')
        return new TextDecoder().decode(bytes)

    // platforms without TextDecoder
    let out = ''
    for (let i = 0; i < bytes.length; i += 0x8000)
        out += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return decodeURIComponent(escape(out))
}

/** parses and validates the index (`world.json`) */
export const readIndex = (data: string | ArrayBuffer | Uint8Array): OrwIndex => {
    let index: OrwIndex
    try {
        index = JSON.parse(bytesToString(data))
    }
    catch (err: any) {
        throw new WorldError('format', `world.json is not valid JSON: ${err.message}`)
    }

    if (index?.format !== 'orw')
        throw new WorldError('format', 'not an ORW package')
    if (!SUPPORTED_WORLD_FORMAT_VERSIONS.includes(index.formatVersion))
        throw new WorldError('format-version', `unsupported world format ${index.formatVersion}`)
    if (!index.path?.url || !index.tiers || !index.coverage)
        throw new WorldError('format', 'world.json is incomplete')
    return index
}

/** a world must not be shown for a different route */
export const checkRouteHash = (index: OrwIndex, routeHash?: string): void => {
    if (!routeHash || !index.route?.hash)
        return
    if (index.route.hash !== routeHash)
        throw new WorldError('hash-mismatch', `the world belongs to a different route (${index.route.hash} instead of ${routeHash})`)
}

/** the tier asked for, else the closest lower one the package has, else a higher one. Single authority for the tier choice. */
export const pickTier = (available: Array<WorldTier>, wanted: WorldTier): WorldTier => {
    const have = WORLD_TIERS.filter(t => available.includes(t))
    if (!have.length)
        throw new WorldError('format', 'the world has no tier')
    const i = Math.max(WORLD_TIERS.indexOf(wanted), 0)
    const order = [...WORLD_TIERS.slice(i), ...WORLD_TIERS.slice(0, i).reverse()]
    return order.find(t => have.includes(t)) as WorldTier
}

export const tiersOf = (tiers: Partial<Record<WorldTier, unknown>> | undefined): Array<WorldTier> =>
    WORLD_TIERS.filter(t => !!tiers?.[t])
