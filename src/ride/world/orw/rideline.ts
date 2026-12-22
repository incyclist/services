import { WorldError } from "./reader"

/** The ride line (`path.bin`): little-endian float32 records [s, x, y, z] (route distance, world frame position of the road) */
export type RideLine = {
    data: Float32Array
    count: number
    from: number
    to: number
}

export const decodeRideLine = (buffer: ArrayBuffer, spec: { count: number }): RideLine => {
    if (buffer.byteLength !== spec.count * 16)
        throw new WorldError('format', `path.bin has ${buffer.byteLength} bytes, expected ${spec.count * 16}`)
    if (spec.count < 2)
        throw new WorldError('format', 'path.bin has less than 2 points')

    const data = new Float32Array(buffer)
    return { data, count: spec.count, from: data[0], to: data[(spec.count - 1) * 4] }
}
