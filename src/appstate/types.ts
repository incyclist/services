export type FeatureToggle = 'WEBBLE_WINDOWS' | 'MOBILE_NEXT_VIDEO' | 'VIDEO_ROUTE' | 'SV_EAGER_INIT' | 'VIRTUAL_SHIFTING_FC82' | 'NEW_UI' | 'BRIDGE_MODE' | 'NEARBY_RIDERS_THROTTLE' | 'VIRTUAL_WORLDS' | 'VIRTUAL_WORLDS_MOBILE'

export type Interfaces = 'ant'|'ble'|'serial'|'wifi'|'tcpip'

export type BLEFeatures = {
    services: Array<string>
    characteristics:  Array<string>
}

export type WifiFeatures = BLEFeatures


export type AppFeatures = {
    interfaces: Array<Interfaces> | '*',
    ble: BLEFeatures | '*',
    wifi: WifiFeatures | '*'
}