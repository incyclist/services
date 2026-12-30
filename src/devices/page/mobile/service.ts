import { Injectable, Singleton } from '../../../base/decorators'

import { PairingPageService } from '../base/service'
import { createStateMachineOrchestrator } from './orchestrator'
import type { PairingOrchestrator } from '../base/orchestrator'

import { Observer } from '../../../base/types'
import type { DeviceSelectionProps, InterfaceDisplayProps, InterfaceDisplayState, InterfaceSettingsDisplayProps, PairingDisplayProps, TInterface } from '../../../types'

import { EnrichedInterfaceSetting, InterfaceState, useDeviceAccess } from '../../access'
import { getBluetoothIssue, getBluetoothIssueDisplay, toPairingInterfaceStates } from '../../pairing'
import type { BluetoothIssueDisplayProps, PairingPlatform } from '../../pairing'
import { useIncyclist } from '../../../ui'

/**
 * Pairing page for mobile. Mobile uses the state machine orchestrator and shows the Android exit
 * action and the BLE/WiFi interface states.
 */
@Singleton
export class MobilePairingPageService extends PairingPageService {

    protected openedInterfaceSettings!: TInterface
    protected interfaceSettingsObserver: Observer|undefined

    protected createOrchestrator(): PairingOrchestrator {
        return createStateMachineOrchestrator()
    }

    protected getUsageMode(): 'page' | 'direct' {
        return 'page'
    }

    protected getPlatform(): PairingPlatform {
        return 'mobile'
    }

    getPageDisplayProperties():PairingDisplayProps {

        const title = 'Devices'

        const onExit = ()=> {
            try {
                const ui = this.getBindings().ui
                this.getIncyclist().onAppExit()
                    .then( ()=>{
                        ui.quit()
                    })
                    .catch( ()=>{})
            }
            catch(err) {
                this.logError(err,'onExit')
            }
        }

        try {
            const ifs = this.getInterfaces()

            const interfaces = ifs.map( i=>{ return this.getInterfaceDisplayProps(i) })

            const status = this.getStatusDisplayProps(toPairingInterfaceStates(ifs))
            const noSearch = status.id==='S1'

            return {

                title,
                readyToStart: this.canStartRide(),
                status,
                capabilities: this.getCapabilityRowsDisplayProps(noSearch),
                interfaces,
                deviceSelection: this.withBluetoothIssue(this.getDeviceListDisplayProps(), ifs),
                showInterfaceSettings: this.openedInterfaceSettings,
                buttons: this.getButtonsDisplayProps(noSearch),
                onExit,
                ...this.getGuidanceDisplayProps(),
                pendingConflict: this.getPendingConflictDisplayProps(),
            }

        }
        catch(err) {
            this.logError(err,'getPageDisplayProperties')
            return {
                title,
                capabilities: { top:[], bottom:[]},
                interfaces:[],
                buttons: [{ label:'Skip', primary:true, onClick:this.onSkip.bind(this) }],
                showInterfaceSettings: this.openedInterfaceSettings,
                onExit
            }

        }

    }


    public getInterfaceSettingsObserver():Observer {
        this.interfaceSettingsObserver = this.interfaceSettingsObserver??new Observer()
        return this.interfaceSettingsObserver

    }

    public getInterfaceSettingsDisplayProps():InterfaceSettingsDisplayProps {
        if (!this.openedInterfaceSettings)
            return

        const ifs = this.getInterfaces()
        const info = ifs.find( isd => isd.name == this.openedInterfaceSettings)

        return {
            state: this.getInterfaceDisplayState(info),
            enabled: info.enabled,
            bluetoothIssue: this.getBluetoothIssueDisplayProps(ifs),
        }

    }

    enableInterface( i:TInterface) {
        this.switchInterface(i,true)
    }

    disableInterface( i:TInterface) {
        this.switchInterface(i,false)
    }

    // not yet implemented: BleInterfaceSettings already calls it, but mobile has no backing
    // action for reconnect yet
    reconnectInterface( i?:TInterface) { /* not yet implemented */ }

    /** To be called when the app has checked the access to an interface again (e.g. its permission). */
    refreshInterface( i?:TInterface) {
        this.updatePage()
    }

    closeInterfaceSettings() {
        this.openedInterfaceSettings = undefined
        this.interfaceSettingsObserver?.stop()
        // the next time the dialog is opened, it gets a new observer without the listeners of this one
        this.interfaceSettingsObserver = undefined
        this.updatePage()
    }

    protected switchInterface( name:TInterface, enabled:boolean) {
        this.getDevicePairing().changeInterfaceSettings(name,{name,enabled})
            .catch( err=>{ this.logError(err,'switchInterface') })
        this.updatePage()
    }

    // the interface dialog has its own observer: keep it up to date while it is open
    protected updatePage() {
        super.updatePage()
        if (this.openedInterfaceSettings)
            this.interfaceSettingsObserver?.emit('update')
    }

    // the interfaces with their current access state, which can change without a new pairing state
    protected getInterfaces():EnrichedInterfaceSetting[] {
        return this.getDeviceAccess().enrichWithAccessState(this.state.interfaces??[])
    }

    protected getBluetoothIssueDisplayProps(ifs:EnrichedInterfaceSetting[]):BluetoothIssueDisplayProps|undefined {
        const ble = toPairingInterfaceStates(ifs).find( i=>i.id==='ble')
        const issue = getBluetoothIssue(ble)
        return issue ? getBluetoothIssueDisplay(issue, ble?.bluetooth) : undefined
    }

    // a list that shows devices doesn't need to mention that the rider has turned Bluetooth off
    protected withBluetoothIssue(props:DeviceSelectionProps|undefined, ifs:EnrichedInterfaceSetting[]):DeviceSelectionProps|undefined {
        const bluetoothIssue = props ? this.getBluetoothIssueDisplayProps(ifs) : undefined
        if (!bluetoothIssue || (bluetoothIssue.issue==='disabled' && props.devices.length>0))
            return props
        return {...props, bluetoothIssue}
    }

    // an interface that the rider has switched off is not in an error state
    protected getInterfaceDisplayState( info:EnrichedInterfaceSetting):InterfaceDisplayState {
        const {enabled,state,permissionDenied,bluetooth} = info
        if (enabled===false)
            return 'disabled'
        return permissionDenied || bluetooth?.locationOff ? 'error' : this.mapInterfaceState(state)
    }

    protected mapInterfaceState( state:InterfaceState ):InterfaceDisplayState {
        const mapping:Record<InterfaceState,InterfaceDisplayState> = {
            connected: 'scanning',
            connecting: "idle",
            disconnected: "error",
            disconnecting: 'idle',
            unavailable: 'error',
            unknown:'idle'
        }

        return mapping[state]
    }

    protected getInterfaceDisplayProps( info:EnrichedInterfaceSetting):InterfaceDisplayProps {

        const {name} = info
        return {
            name,
            state: this.getInterfaceDisplayState(info),
            onClick: ()=>{ this.openInterfaceSettings(name as TInterface)}
        }

    }

    protected openInterfaceSettings( i:TInterface) {
        this.openedInterfaceSettings = i
        this.updatePage()
    }

    @Injectable
    protected getDeviceAccess() {
        return useDeviceAccess()
    }

    @Injectable
    protected getIncyclist() {
        return useIncyclist()
    }
}

/** The pairing page service for mobile. Kept under its original name for existing callers. */
export { MobilePairingPageService as DevicesPageService }
