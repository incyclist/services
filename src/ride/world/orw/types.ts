/** Types of an Open Ride World (ORW) package. The format is internal to services: front ends never parse it. */

export type WorldTier = 'high' | 'mid' | 'low'

export type OrwChunk = {
    id: string
    kind: 'near' | 'far'
    /** route distance range the chunk belongs to (m) */
    from: number
    to: number
    bbox?: Array<number>
    /** world frame (x east, y north, z up), metres */
    offset: [number, number, number]
    /** relative to the package root */
    url: string
    bytes: number
    /** near chunks only: route distance ranges [from, to) in which the chunk is needed; replaces the load window */
    load?: Array<[number, number]>
}

export type OrwEnvironment = {
    sun?: { azimuth: number, elevation: number }
    sky?: { zenith: Array<number>, horizon: Array<number> }
    haze?: { colour: Array<number>, distance: number }
}

export type OrwTier = {
    chunks: Array<OrwChunk>
    archive?: { url: string, bytes: number }
    textures?: Array<{ url: string, bytes: number }>
}

export type OrwIndex = {
    format: 'orw'
    formatVersion: string
    id: string
    build: number
    title?: string
    origin?: { lat: number, lng: number, alt: number }
    coverage: { from: number, to: number }
    route: { distance: number, hash: string }
    path: { url: string, step: number, count: number }
    environment?: OrwEnvironment
    tiers: Partial<Record<WorldTier, OrwTier>>
    attribution?: Array<string>
    licence?: string
}
