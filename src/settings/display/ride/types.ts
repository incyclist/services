
export type TRideView = 'sv'|'sat'|'map'

export interface TRideViewOption {
    label: string
    disabled?: boolean
    message?: string
    /** set when the option is disabled because of the running ride (not because of the platform) */
    reason?: 'simulation'
}

export interface TVideoOption {
    enableAudio: boolean
}

/** how a 3D world is drawn; `auto` chooses from the computer */
export type TWorldQuality = 'auto'|'high'|'mid'|'low'

export interface TWorldQualityProps {
    value: TWorldQuality
    /** in the order to show them */
    options: Array<{ value: TWorldQuality, label: string }>
}

export interface RideSettingsDisplayProps  {
    rideView: TRideView
    rideViewOptions: Map<TRideView,TRideViewOption>
    /** only while the ride view of the running ride is restricted: link text that explains how to lift it */
    rideViewHelp?: { label: string }
    /** only where 3D worlds can be shown */
    worldQuality?: TWorldQualityProps
    showVideo?:boolean
    videoOptions?: TVideoOption
}