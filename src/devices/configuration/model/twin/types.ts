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

/** A half which has been added to a controller for this session, and is not saved yet */
export interface TwinAttachment {
    side: TwinSide
    half: TwinHalf
    /** the announced settings of the added half */
    settings: TwinDeviceSettings
    /** the settings of the controller before the half has been added */
    previous: TwinDeviceSettings
    /** true, if a device search would have listed the half as a device of its own */
    reportedBySearch: boolean
    timer?: ReturnType<typeof setTimeout>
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
    /** removes an adapter which may be connected: its connections are released */
    discardAdapter(adapter:IncyclistDeviceAdapter): void
    /** the saved settings of a device have changed */
    changed(udid:string): void
    /** the halves which a device may connect to have changed */
    refresh(udid:string): void
    /** adds a device which has been found by a search */
    addDevice(settings:TwinDeviceSettings): void
    /** removes a device from the device list and the adapters */
    removeDevice(udid:string): void
    log(event:{message:string, [key:string]:unknown}): void
}
