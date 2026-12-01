import type { BleDeviceSettings, IncyclistDeviceAdapter } from 'incyclist-devices'
import type { CapabilitySetting, DeviceListEntry } from '../repository'

export type TwinSide = 'left'|'right'

export interface TwinHalf {
    address: string
    id?: string
}

/** Settings of a controller which consists of two halves, or of one of these halves */
export type TwinDeviceSettings = BleDeviceSettings & {
    side?: TwinSide
    halves?: Partial<Record<TwinSide,TwinHalf>>
}

/** What the handling of twin controllers needs from the device configuration */
export interface TwinConfigurationAccess {
    getDevices(): DeviceListEntry[]
    getCapabilities(): CapabilitySetting[]
    getAdapter(udid:string): IncyclistDeviceAdapter|undefined
    /** the adapter the devices library holds for these settings */
    createAdapter(settings:TwinDeviceSettings): IncyclistDeviceAdapter|undefined
    /** removes an adapter from the devices library */
    forgetAdapter(adapter:IncyclistDeviceAdapter): void
    /** removes a device from the device list and the adapters */
    removeDevice(udid:string): void
    log(event:{message:string, [key:string]:unknown}): void
}
