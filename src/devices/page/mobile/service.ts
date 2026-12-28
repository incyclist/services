import { Injectable, Singleton } from '../../../base/decorators'

import { PairingPageService } from '../base/service'
import { createStateMachineOrchestrator } from './orchestrator'
import type { PairingOrchestrator } from '../base/orchestrator'

import { Observer } from '../../../base/types'
import type { InterfaceDisplayProps, InterfaceDisplayState, InterfaceSettingsDisplayProps, PairingDisplayProps, TInterface } from '../../../types'

import { EnrichedInterfaceSetting, InterfaceState, useDeviceAccess } from '../../access'
import { toPairingInterfaceStates } from '../../pairing'
import type { PairingPlatform } from '../../pairing'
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
            const ifs = this.state.interfaces??[]
            useDeviceAccess().enrichWithAccessState(ifs)

            const interfaces = ifs.map( i=>{ return this.getInterfaceDisplayProps(i) })

            const status = this.getStatusDisplayProps(toPairingInterfaceStates(ifs))
            const noSearch = status.id==='S1'

            return {

                title,
                readyToStart: this.canStartRide(),
                status,
                capabilities: this.getCapabilityRowsDisplayProps(noSearch),
                interfaces,
                deviceSelection: this.getDeviceListDisplayProps(),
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

        const ifs = this.state.interfaces??[]
        const info = ifs.find( isd => isd.name == this.openedInterfaceSettings)

        return {
            state: this.getInterfaceDisplayState(info),
            enabled: info.enabled,
        }

    }

    enableInterface( i:TInterface) {
        this.switchInterface(i,true)
    }

    disableInterface( i:TInterface) {
        this.switchInterface(i,false)
    }

    // not yet implemented: BleInterfaceSettings already calls these, but mobile has no backing
    // action for reconnect/refresh yet
    reconnectInterface( i?:TInterface) { /* not yet implemented */ }
    refreshInterface( i?:TInterface) { /* not yet implemented */ }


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

    // an interface that the rider has switched off is not in an error state
    protected getInterfaceDisplayState( {enabled,state}:EnrichedInterfaceSetting):InterfaceDisplayState {
        return enabled===false ? 'disabled' : this.mapInterfaceState(state)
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
    protected getIncyclist() {
        return useIncyclist()
    }
}

/** The pairing page service for mobile. Kept under its original name for existing callers. */
export { MobilePairingPageService as DevicesPageService }
