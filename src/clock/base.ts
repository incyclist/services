import { Injectable } from "../base/decorators";
import { IncyclistService } from "../base/service";
import { useClock } from "./service";

/**
 * Base class for services that measure durations or timeouts.
 *
 * Durations must be calculated from `now()`, which is not affected by changes of the system clock,
 * and never from differences of `Date.now()`. Wall-clock time (`Date.now()`) is only meant for timestamps that are stored or shown.
 *
 * @class
 * @public
 * @noInheritDoc
 */
export class TimeAwareService extends IncyclistService {

    @Injectable
    protected getClock() {
        return useClock()
    }

    /**
     * Time base for all durations/timeouts: ms since app launch, not affected by changes of the system clock
     */
    protected now():number {
        return this.getClock().getElapsedMs()
    }

    /**
     * ms since the given timestamp (taken from `now()`), Infinity if no timestamp has been recorded yet
     */
    protected msSince(ts?:number):number {
        return ts===undefined ? Infinity : this.now()-ts
    }
}
