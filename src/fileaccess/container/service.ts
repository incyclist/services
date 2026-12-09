import { getBindings } from '../../api'
import { Injectable, Singleton } from '../../base/decorators'
import { IncyclistService } from '../../base/service'
import { useUserSettings } from '../../settings'
import type { ContainerMigration, ContainerMigrationCounts, StoreMigrationResult } from './types'
import { getContainerUuid, rebaseContainerPath, rebaseRecord } from './utils'
import { trimTrailingSlashes } from '../../utils/string'

/** user setting that holds the container root of the last successful migration */
const SETTINGS_KEY = 'system.containerRoot'

/** a repair that takes longer is logged (once) */
const SLOW_REPAIR_MS = 30_000

/**
 * Keeps stored paths valid when iOS moves the app to a new data container
 *
 * iOS changes the UUID of the app's data container on app updates, which breaks every absolute
 * path that was persisted before (downloaded videos, activities, imported route folders, ...).
 *
 * The service detects such a change at app start and rewrites the stored paths of all stores once,
 * in the background. In addition, {@link rebase} is applied wherever local files are opened, as a
 * safety net for anything the migration has missed or not yet reached.
 *
 * Only active on iOS: on every other platform {@link rebase} returns its input and the migration
 * never runs.
 *
 * @noInheritDoc
 * @extends IncyclistService
 */
@Singleton
export class ContainerPathService extends IncyclistService {

    protected repairing = false
    protected repairDone?: Promise<void>
    protected queue: Array<string> = []
    protected slowTimer?: ReturnType<typeof setTimeout>
    protected rebasedOnRead = new Set<string>()

    constructor() {
        super('ContainerPaths')
    }

    /**
     * The root of the app's data container, i.e. the parent of the app directory
     *
     * @returns the root, including a trailing separator, or `undefined` if the app directory is unknown
     */
    getCurrentRoot(): string | undefined {
        try {
            const appDir = this.getBindings()?.appInfo?.getAppDir?.()
            if (!appDir)
                return undefined

            const dir = trimTrailingSlashes(appDir)
            const idx = dir.lastIndexOf('/')
            return idx > 0 ? dir.slice(0, idx + 1) : undefined
        }
        catch {
            return undefined
        }
    }

    /** true only on iOS, when the app runs in a data container whose paths can be rebased */
    isActive(): boolean {
        try {
            if (this.getBindings()?.appInfo?.getOS?.()?.platform !== 'ios')
                return false
            return this.getCurrentUuid() !== undefined
        }
        catch {
            return false
        }
    }

    /**
     * Points a path or URL that refers to an older data container of this app to the current one
     *
     * @param pathOrUrl plain path, `file://` or `video://` URL, percent-encoded or not
     * @returns the rebased value; unchanged if it does not refer to an older container or if the service is not active
     */
    rebase(pathOrUrl: string): string {
        if (typeof pathOrUrl !== 'string' || !this.isActive())
            return pathOrUrl
        return rebaseContainerPath(pathOrUrl, this.getCurrentUuid())
    }

    /**
     * Same as {@link rebase}, used where a local file is opened. A value that had to be rebased
     * (i.e. was missed by the migration) is logged once per caller.
     *
     * @param pathOrUrl the path or URL that is about to be opened
     * @param fn name of the caller, for logging
     * @returns the rebased value
     */
    rebaseOnRead(pathOrUrl: string, fn: string): string {
        const rebased = this.rebase(pathOrUrl)
        if (rebased !== pathOrUrl && !this.rebasedOnRead.has(fn)) {
            this.rebasedOnRead.add(fn)
            this.logEvent({ message: 'path rebased on read', fn })
        }
        return rebased
    }

    /**
     * Applies {@link rebaseOnRead} to every string of a file description that is about to be opened
     *
     * @param info the file description, it is not changed
     * @param fn name of the caller, for logging
     * @returns a copy with rebased values, or the description itself if nothing had to be changed
     */
    rebaseFileOnRead<T extends object>(info: T, fn: string): T {
        if (!info || !this.isActive())
            return info

        const copy = { ...info }
        const changed = rebaseRecord(copy, value => this.rebaseOnRead(value, fn))
        return changed > 0 ? copy : info
    }

    /** true while the migration that was started at app start is running */
    isRepairing(): boolean {
        return this.repairing
    }

    /**
     * Resolves once the running migration has ended - successfully or not. Resolves immediately
     * if no migration is running. Never rejects.
     */
    whenRepaired(): Promise<void> {
        return this.repairing && this.repairDone !== undefined ? this.repairDone : Promise.resolve()
    }

    /**
     * Lets the recovery of a route's download run next, e.g. because the user has just opened it
     *
     * @param routeId id of the route
     */
    prioritise(routeId: string): void {
        const idx = this.queue.indexOf(routeId)
        if (idx > 0) {
            this.queue.splice(idx, 1)
            this.queue.unshift(routeId)
        }
    }

    /**
     * Detects a change of the data container and rewrites the stored paths of all stores
     *
     * On the first start with this check (no container root stored yet), downloads that had been
     * reset because their file seemed to be missing are recovered as well. The current root is
     * only stored after everything succeeded, so a failed migration runs again at the next start.
     *
     * @param migration access to the stores that have to be migrated
     */
    checkAndMigrate(migration: ContainerMigration): Promise<void> {
        try {
            if (!this.isActive() || this.repairing)
                return this.whenRepaired()

            const current = this.getCurrentRoot()
            const stored = this.getUserSettings().getValue(SETTINGS_KEY, undefined)
            if (stored === current)
                return Promise.resolve()

            const firstStart = !stored
            this.logEvent({ message: 'container change detected', previous: firstStart ? 'none' : 'changed' })

            this.repairing = true
            this.queue = firstStart ? migration.getRecoveryCandidates() : []
            this.startSlowTimer()
            this.repairDone = this.migrate(migration, { current, stored }, this.queue.slice())
            return this.repairDone
        }
        catch (err) {
            this.logFailure(err as Error, 'checkAndMigrate')
            return Promise.resolve()
        }
    }

    reset(): void {
        super.reset()
        this.stopSlowTimer()
        this.repairing = false
        this.repairDone = undefined
        this.queue = []
        this.rebasedOnRead = new Set<string>()
    }

    protected async migrate(migration: ContainerMigration, roots: { current: string, stored?: string }, candidates: Array<string>): Promise<void> {
        const started = Date.now()
        const rebase = (record: unknown) => rebaseRecord(record, value => this.rebase(value))
        let failed = false
        const counts: ContainerMigrationCounts = { routes: 0, details: 0, activities: 0, workouts: 0, settings: 0 }

        try {
            await migration.relocateDownloads(this.queue, err => {
                failed = true
                this.logFailure(err, 'relocateDownload')
            })

            const steps: Array<() => Promise<StoreMigrationResult>> = [
                () => this.runStep(async () => migration.migrateRoutes(rebase)),
                () => this.runStep(async () => ({ activities: await migration.migrateActivities(rebase) })),
                () => this.runStep(async () => ({ workouts: await migration.migrateWorkouts(rebase) })),
                () => this.runStep(async () => ({ settings: await migration.migrateSettings(rebase) })),
            ]

            for (const step of steps) {
                const result = await step()
                Object.assign(counts, result.counts)
                failed = failed || !!result.failed
            }

            // the settings migration also rebases the stored root, so it is always written: the
            // current root after success, the previous value otherwise (to rerun at the next start)
            this.getUserSettings().set(SETTINGS_KEY, failed ? (roots.stored ?? null) : roots.current)

            this.logEvent({ message: 'container paths migrated', ...counts, durationMs: Date.now() - started })
        }
        catch (err) {
            this.logFailure(err as Error, 'checkAndMigrate')
        }
        finally {
            this.stopSlowTimer()
            this.repairing = false
            this.queue = []
            this.onRepairDone(migration, candidates)
        }
    }

    protected async runStep(step: () => Promise<Partial<ContainerMigrationCounts>>): Promise<StoreMigrationResult> {
        try {
            return { counts: await step() }
        }
        catch (err) {
            this.logFailure(err as Error, 'checkAndMigrate')
            return { counts: {}, failed: true }
        }
    }

    /** lets the cards that were waiting for the repair show their final state */
    protected onRepairDone(migration: ContainerMigration, candidates: Array<string>): void {
        this.emit('repaired')
        try {
            migration.onRepaired(candidates)
        }
        catch (err) {
            this.logFailure(err as Error, 'onRepairDone')
        }
    }

    protected startSlowTimer(): void {
        this.stopSlowTimer()
        const started = Date.now()
        this.slowTimer = setTimeout(() => {
            this.slowTimer = undefined
            this.logEvent({ message: 'container repair slow', durationMs: Date.now() - started })
        }, SLOW_REPAIR_MS)

        // a pending timer must never be a reason for the process to stay alive
        ;(this.slowTimer as unknown as { unref?: () => void })?.unref?.()
    }

    protected stopSlowTimer(): void {
        if (this.slowTimer)
            clearTimeout(this.slowTimer)
        this.slowTimer = undefined
    }

    protected logFailure(err: Error, fn: string): void {
        this.logEvent({ message: 'error', error: err?.message, fn, stack: err?.stack })
    }

    protected getCurrentUuid(): string | undefined {
        return getContainerUuid(this.getBindings()?.appInfo?.getAppDir?.())
    }

    @Injectable
    protected getBindings() {
        return getBindings()
    }

    @Injectable
    protected getUserSettings() {
        return useUserSettings()
    }
}

/**
 * @returns the {@link ContainerPathService} singleton
 */
export const useContainerPaths = () => new ContainerPathService()
