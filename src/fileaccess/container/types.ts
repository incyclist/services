/** applies the container rebase to every string of a record (in place) and returns the number of changed strings */
export type RecordRebaser = (record: unknown) => number

/** number of changed records per store, as logged after a migration */
export type ContainerMigrationCounts = {
    routes: number
    details: number
    activities: number
    workouts: number
    settings: number
}

/** result of migrating one store */
export type StoreMigrationResult = {
    counts: Partial<ContainerMigrationCounts>
    failed?: boolean
}

/** access to the stores that are migrated after a container change */
export interface ContainerMigration {
    /** ids of the routes whose reset download might be recovered */
    getRecoveryCandidates(): Array<string>
    /** recovers the downloads of the queued routes, processing the queue from the front */
    relocateDownloads(queue: Array<string>, onError: (err: Error) => void): Promise<number>
    migrateRoutes(rebase: RecordRebaser): Promise<{ routes: number, details: number }>
    migrateActivities(rebase: RecordRebaser): Promise<number>
    migrateWorkouts(rebase: RecordRebaser): Promise<number>
    migrateSettings(rebase: RecordRebaser): Promise<number>
    /** called once the repair has ended, with the routes that were waiting for it */
    onRepaired(candidates: Array<string>): void
}
