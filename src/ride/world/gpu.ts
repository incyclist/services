import type { WorldTier } from './orw/types'

/** what the graphics adapter is good for */
export type GpuClass = WorldTier | 'software'

const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic|mesa offscreen|vmware|virtualbox|parallels/i
const WEAK = [
    /intel.*\b(hd|uhd)\b.*graphics/i,         // Intel HD / UHD Graphics (not Iris Xe, not Arc)
    /\bgma\b/i,
    /geforce\s+(gt|g|9)\s*\d{2,3}\b/i,         // old low-end NVIDIA (GT 710, 9600, ...)
    /radeon\s+(hd|r[2-5])\b/i,                 // old AMD
    /\b(mali|adreno|powervr|videocore)\b/i     // mobile / embedded
]
const STRONG = [
    /geforce\s+(gtx|rtx)/i,
    /quadro|nvidia\s+rtx|nvidia\s+a\d{3,4}/i,
    /radeon\s+(rx|pro)\b/i,
    /intel.*\barc\b/i,
    /apple\s+m\d/i
]

/**
 * Chooses the tier that a computer starts with, from the name of its graphics adapter as the browser reports it.
 *
 * The rules are a first guess that the stats logs (tier, adapter, frame times) will tune:
 * software rendering → no world; discrete or Apple GPUs → `high`; integrated GPUs of recent generations → `mid`;
 * old or weak adapters → `low`. An adapter that is not known is treated as `mid`.
 *
 * @param renderer name of the graphics adapter
 * @returns the class of the adapter
 */
export const classifyGpu = (renderer?: string): GpuClass => {
    if (!renderer)
        return 'mid'
    if (SOFTWARE.test(renderer))
        return 'software'
    if (STRONG.some(r => r.test(renderer)))
        return 'high'
    if (WEAK.some(r => r.test(renderer)))
        return 'low'
    return 'mid'
}
