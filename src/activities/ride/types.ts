import { HealthStatus } from "../../devices"
import { Dimension, Unit } from "../../i18n"
import { RoutePoint } from "../../types"
import { ActivityDetailsUI } from "../base"
import type { WorkoutGraphActuals, WorkoutGraphPlan } from "../../ride/page"
import type { DonationChannelId } from "../../settings/support/types"

export type ActivitySaveState = 'unsaved' | 'saving' | 'saved'
export type ActivityState = 'ininitalized' | 'active' | 'paused' | 'completed' | 'idle'

export type ActivityWorkoutSummaryGraph = {
    plan: WorkoutGraphPlan
    actuals: WorkoutGraphActuals
}

export type ActivitySummaryDonation = {
    text: string
    shortText: string
    links: { id: DonationChannelId; label: string; url: string }[]
    hideLabel: string
}

export type ActivitySummaryDisplayProperties = {
    activity?: ActivityDetailsUI
    /** deprecated: kept for older UI bundles, mirrors `donation` */
    showDonate?: boolean
    /** present only when the donation line should be shown */
    donation?: ActivitySummaryDonation
    showSave?: boolean
    /** the activity is being saved */
    isSaving?: boolean
    /** the user has saved the activity */
    isSaved?: boolean
    /** set if the last attempt to save the activity failed: the activity is not stored yet and can be saved again */
    saveError?: 'storage-full' | 'failed'
    showContinue?: boolean
    /** false: the ride is being saved or was saved, "Continue" must not be offered as an active option */
    canContinue?: boolean
    showMap?: boolean
    // true for a route-less workout (routeType==='None') - there's no GPS/route data to show on
    // a map in this case, so the summary should render the workout profile instead (see
    // workoutGraph). Mutually exclusive with showMap.
    showWorkoutSummary?: boolean
    workoutGraph?: ActivityWorkoutSummaryGraph
    preview?: string
    units?: Record<Dimension,Unit>
}

export type ActivityUpdate = {
    time: number, 
    speed: number, 
    routeDistance: number, 
    distance: number
}


export interface ActivityDashboardDataItem {
    value: string | number | undefined
    unit?: string
    label?: string
    info?: string
}

export interface ActivityDashboardItem {
    title: string
    data: ActivityDashboardDataItem[]
    size?: number
    dataState?: HealthStatus
}

export interface CurrentActivityData { 
    position?:RoutePoint, 
    distance?:number, 
    routeDistance?:number, 
    time?:number, 
    speed?:number, 
    power?:number, 
    slope?:number, 
    heartrate?:number, 
    cadence?:number, 
    timeRemaining?:number, 
    distanceRemaining?:number,
    lap?:number, 
    gear?:string }

export type ActivityDashboardDisplayProperties = ActivityDashboardItem[]