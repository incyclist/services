import { WorldError } from "./reader"

/** The ride line (`path.bin`): little-endian float32 records [s, x, y, z] (route distance, world frame position of the road) */
export type RideLine = {
    data: Float32Array
    count: number
    from: number
    to: number
}

/** start and end are closer than this (m): the line is a circuit */
const CLOSED_TOLERANCE = 0.5

/** a circuit: the last point of the line is the first one, in position and height */
export const isClosed = ({ data, count }: RideLine): boolean => {
    const last = (count - 1) * 4
    return Math.hypot(data[last + 1] - data[1], data[last + 2] - data[2], data[last + 3] - data[3]) < CLOSED_TOLERANCE
}

export const decodeRideLine = (buffer: ArrayBuffer, spec: { count: number }): RideLine => {
    if (buffer.byteLength !== spec.count * 16)
        throw new WorldError('format', `path.bin has ${buffer.byteLength} bytes, expected ${spec.count * 16}`)
    if (spec.count < 2)
        throw new WorldError('format', 'path.bin has less than 2 points')

    const data = new Float32Array(buffer)
    return { data, count: spec.count, from: data[0], to: data[(spec.count - 1) * 4] }
}
