import { ActivitiesRepository } from '../../activities/base/repo/db'
import { useRouteList } from '../../routes/list/service'
import { useRoutesDbLoader } from '../../routes/list/loaders/db'
import { getDownloadFolder } from '../../routes/download/folder'
import { useUserSettings } from '../../settings'
import { WorkoutsDbLoader } from '../../workouts/list/loaders/db'
import type { ContainerMigration, RecordRebaser } from './types'

/**
 * Rebases the routes kept in memory (descriptions and loaded details) and the routes repo
 *
 * @returns the number of changed descriptions and details records in the repo
 */
export const migrateRoutes = async (rebase: RecordRebaser): Promise<{ routes: number, details: number }> => {
    for (const route of useRouteList().getAllRoutes() ?? []) {
        rebase(route?.description)
        if (route?.details)
            rebase(route.details)
    }

    return useRoutesDbLoader().rebaseStoredPaths(rebase)
}

/** Rebases the activities repo, returns the number of changed activities */
export const migrateActivities = async (rebase: RecordRebaser): Promise<number> => {
    return new ActivitiesRepository().rebaseStoredPaths(rebase)
}

/** Rebases the workouts repo, returns the number of changed workouts */
export const migrateWorkouts = async (rebase: RecordRebaser): Promise<number> => {
    return new WorkoutsDbLoader().rebaseStoredPaths(rebase)
}

/** Rebases the user settings, returns the number of changed top level settings */
export const migrateSettings = async (rebase: RecordRebaser): Promise<number> => {
    const settings = useUserSettings()
    const all = settings.getAll() as Record<string, unknown>

    let changed = 0
    for (const key of Object.keys(all ?? {})) {
        const holder = { value: all[key] }
        if (rebase(holder) > 0) {
            settings.set(key, holder.value, false)
            changed++
        }
    }

    if (changed > 0)
        await settings.save()
    return changed
}

/**
 * The ids of all routes whose download might have been reset while the video is still on disk
 */
export const getRecoveryCandidates = (): Array<string> => {
    const list = useRouteList()
    return (list.getAllRoutes() ?? [])
        .map(route => route?.description?.id)
        .filter(id => id && list.getCard(id)?.isRecoveryCandidate?.())
}

/**
 * Brings back the downloads of the queued routes, if the downloaded file is still in the download folder
 *
 * The queue is processed from the front, so that routes moved to the front are processed next.
 *
 * @param queue ids of the routes to check, emptied while processing
 * @param onError called for every route that could not be checked
 * @returns the number of recovered downloads
 */
export const relocateDownloads = async (queue: Array<string>, onError: (err: Error) => void): Promise<number> => {
    const folder = getDownloadFolder()
    if (!folder) {
        queue.splice(0)
        return 0
    }

    let recovered = 0
    while (queue.length > 0) {
        const id = queue.shift()
        try {
            if (await useRouteList().getCard(id)?.relocateDownload(folder)) // NOSONAR - sequential on purpose: the queue can be re-ordered while it runs (prioritise)
                recovered++
        }
        catch (err) {
            onError(err as Error)
        }
    }
    return recovered
}

/** lets the cards that were waiting for the repair show their final state */
export const updateCards = (ids: Array<string>): void => {
    const list = useRouteList()
    ids.forEach(id => list.getCard(id)?.emitUpdate())
}

/** the stores of this app, as migrated after a container change */
export const containerMigration: ContainerMigration = {
    getRecoveryCandidates,
    relocateDownloads,
    migrateRoutes,
    migrateActivities,
    migrateWorkouts,
    migrateSettings,
    onRepaired: updateCards
}
