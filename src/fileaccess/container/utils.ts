/** a path separator, plain or percent-encoded */
const SEP = '(?:/|%2[Ff])'
const UUID = '[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}'

/**
 * `/var/mobile/Containers/Data/Application/<UUID>/`, optionally below `/private`, with plain or
 * percent-encoded separators. Group 1 is everything before the UUID, group 2 the UUID.
 */
const CONTAINER_PATTERN = `(${SEP}(?:private${SEP})?var${SEP}mobile${SEP}Containers${SEP}Data${SEP}Application${SEP})(${UUID})(?=${SEP})`

const createPattern = (global: boolean): RegExp => new RegExp(CONTAINER_PATTERN, global ? 'g' : '')

/**
 * Returns the UUID of the iOS app data container a path or URL points into
 *
 * @param pathOrUrl plain path, `file://` or `video://` URL, percent-encoded or not
 * @returns the container UUID, or `undefined` if the value does not point into an app data container
 */
export const getContainerUuid = (pathOrUrl: string | undefined | null): string | undefined => {
    if (typeof pathOrUrl !== 'string')
        return undefined
    return createPattern(false).exec(pathOrUrl)?.[2]
}

/**
 * Replaces the UUID of an iOS app data container in a path or URL by the current one
 *
 * Scheme, `/private` prefix and encoding style of the value are kept, only the UUID changes.
 * Values that do not point into an app data container, or that already use the current one,
 * are returned unchanged.
 *
 * @param pathOrUrl plain path, `file://` or `video://` URL, percent-encoded or not
 * @param currentUuid UUID of the container the app is running in
 * @returns the rebased value
 */
export const rebaseContainerPath = (pathOrUrl: string, currentUuid: string | undefined): string => {
    if (typeof pathOrUrl !== 'string' || !currentUuid)
        return pathOrUrl

    return pathOrUrl.replaceAll(createPattern(true), (match: string, prefix: string, uuid: string) =>
        uuid.toLowerCase() === currentUuid.toLowerCase() ? match : prefix + currentUuid)
}

/**
 * Applies a rebase function to every string value of a record (nested objects and arrays included)
 *
 * The record is changed in place. Strings that the function returns unchanged are not touched.
 *
 * @param record the record to walk
 * @param rebase function that returns the rebased value of a string
 * @returns the number of strings that have been changed
 */
export const rebaseRecord = (record: unknown, rebase: (value: string) => string): number => {
    const visited = new WeakSet<object>()

    const walk = (node: unknown): number => {
        if (node === null || typeof node !== 'object' || visited.has(node))
            return 0
        visited.add(node)

        let changed = 0
        const target = node as Record<string, unknown>
        for (const key of Object.keys(target)) {
            const value = target[key]
            if (typeof value === 'string') {
                const rebased = rebase(value)
                if (rebased !== value) {
                    target[key] = rebased
                    changed++
                }
            }
            else {
                changed += walk(value)
            }
        }
        return changed
    }

    return walk(record)
}
