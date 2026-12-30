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

// mobile GPUs, as the Android WebView / WKWebView report them. First guess of the mobile spike, to be tuned by the stats logs.
// Checked before the desktop rules (an `Apple GPU` is not an Apple M chip).
const MOBILE: Array<[RegExp, WorldTier]> = [
    [/adreno\D*[78]\d{2}\b/i, 'high'],                     // Snapdragon 8 Gen 1 and later (S23: Adreno 740)
    [/adreno\D*6\d{2}\b/i, 'mid'],                          // Snapdragon 8xx of 2019-2021 (Tab S6: Adreno 640)
    [/mali-g(7[6-9]|7\d{2}|6[1-9]\d)\b|immortalis/i, 'mid'], // recent Mali (G76+, G610+) / Immortalis
    [/^apple gpu$/i, 'mid'],                                // WKWebView hides the model: an iPad M1 and an A12 look the same
    [/\b(adreno|mali|powervr)\b/i, 'low']                   // older mobile GPUs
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
    const mobile = MOBILE.find(([r]) => r.test(renderer))
    if (mobile)
        return mobile[1]
    if (STRONG.some(r => r.test(renderer)))
        return 'high'
    if (WEAK.some(r => r.test(renderer)))
        return 'low'
    return 'mid'
}
