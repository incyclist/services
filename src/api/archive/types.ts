export type UnzipOptions = {
    /** replace the target folder if it exists (default: the unzip fails) */
    replace?: boolean
    /** refuse archives that unpack to more than this many bytes */
    maxBytes?: number
    /** refuse archives with more entries than this */
    maxEntries?: number
}

export type UnzipResult = {
    files: number
    bytes: number
}

/** the error of a failed unzip carries a `code`: `unsafe-path`, `unsafe-link`, `too-large`, `too-many-entries`, `exists` or `unzip-failed` */
export type ArchiveError = Error & { code?: string }

/**
 * Unpacks archives (the ZIP of a downloaded 3D world). Desktop only; where `isSupported()` is false (or the
 * binding is missing) callers must not offer anything that needs it.
 */
export interface IArchiveBinding {
    isSupported(): boolean

    /**
     * Unpacks a ZIP file into a new folder. The folder either holds the complete content or does not exist.
     * Entries that leave the folder, absolute paths and links are refused.
     *
     * @throws ArchiveError
     */
    unzip(file: string, dest: string, opts?: UnzipOptions): Promise<UnzipResult>
}
