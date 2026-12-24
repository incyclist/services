import type { WorldCommand } from "./contract"
import { lapDifference } from "./lap"

/** the view is moved with a seek instead of a speed change once it is further off than this (m) */
export const SEEK_THRESHOLD = 30
/** largest difference taken into account for the speed correction (m) */
export const MAX_DIFFERENCE = 20
/** the difference is closed within this time (s) */
export const CORRECTION_TIME = 5

/**
 * Keeps the 3D world in sync with the ride, as VideoSyncHelper does for videos.
 *
 * The view advances by speed x frame time. The service reports the rider's route distance and speed;
 * the view reports where it actually is. The helper answers with a command: a new speed that slowly
 * closes the difference, or a seek if the view is too far off.
 */
export class WorldSyncHelper {
    protected viewDistance: number | undefined
    protected lastSpeed: number | undefined
    protected lap: number | undefined

    /** a circuit: all distances are within the lap of this length (m), differences go the short way round */
    setLap(lap: number | undefined) {
        this.lap = lap
    }

    /** the view reported its position */
    onPlayback(routeDistance: number) {
        this.viewDistance = routeDistance
    }

    reset() {
        this.viewDistance = undefined
        this.lastSpeed = undefined
    }

    /**
     * @param routeDistance rider position along the route (m)
     * @param riderSpeed rider speed (m/s)
     * @returns the command to send to the view, or undefined if nothing has to change
     */
    onRiderUpdate(routeDistance: number, riderSpeed: number): WorldCommand | undefined {
        if (this.viewDistance === undefined) {
            // the view has not reported yet: place it
            this.viewDistance = routeDistance
            this.lastSpeed = riderSpeed
            return { type: 'seek', routeDistance }
        }

        // > 0: view is ahead
        const diff = this.lap ? lapDifference(routeDistance, this.viewDistance, this.lap) : this.viewDistance - routeDistance
        if (Math.abs(diff) > SEEK_THRESHOLD) {
            this.viewDistance = routeDistance
            this.lastSpeed = riderSpeed
            return { type: 'seek', routeDistance }
        }

        const capped = Math.max(-MAX_DIFFERENCE, Math.min(MAX_DIFFERENCE, diff))
        const speed = Math.max(0, riderSpeed - capped / CORRECTION_TIME)
        if (speed === this.lastSpeed)
            return undefined
        this.lastSpeed = speed
        return { type: 'speed', speed }
    }
}
