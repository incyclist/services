import { Inject } from "../../../base/decorators/Injection"
import { DevicesPageService } from "./service"
import { Observer } from "../../../base/types"

/* eslint-disable @typescript-eslint/no-explicit-any */
describe('DevicesPageService - switching an interface off and on', ()=> {

    let service: DevicesPageService
    let ble: { name: string, enabled: boolean, state: string }

    const pairing = {
        getState: jest.fn(),
        changeInterfaceSettings: jest.fn(),
    }

    beforeEach( ()=> {
        ble = { name:'ble', enabled:true, state:'connected' }
        pairing.getState.mockImplementation( ()=>({ capabilities:[], interfaces:[ble] }))
        pairing.changeInterfaceSettings.mockImplementation( async (_name,settings)=>{ ble.enabled = settings.enabled })

        Inject('DevicePairing', pairing)
        service = new DevicesPageService()
        ;(service as any).pageObserver = new Observer()
        ;(service as any).openInterfaceSettings('ble')
    })

    afterEach( ()=> {
        (service as any).reset()
        Inject('DevicePairing', null)
        jest.clearAllMocks()
    })

    test.each([ ['disableInterface',false], ['enableInterface',true] ] as const)('%s changes the settings of that interface', (fn,enabled)=> {
        service[fn]('ble')

        expect(pairing.changeInterfaceSettings).toHaveBeenCalledWith('ble',{name:'ble',enabled})
    })

    test('the open dialog and the page are updated', ()=> {
        const onDialogUpdate = jest.fn()
        service.getInterfaceSettingsObserver().on('update',onDialogUpdate)
        const emit = jest.spyOn((service as any).getPageObserver(), 'emit')

        service.disableInterface('ble')

        expect(onDialogUpdate).toHaveBeenCalled()
        expect(service.getInterfaceSettingsDisplayProps()).toEqual({ enabled:false, state:'disabled' })
        expect(emit).toHaveBeenCalledWith('page-update')
    })

    test('the dialog is not updated once it is closed', ()=> {
        const observer = service.getInterfaceSettingsObserver()
        const emit = jest.spyOn(observer,'emit')
        service.closeInterfaceSettings()
        emit.mockClear()

        ;(service as any).updatePage()

        expect(emit).not.toHaveBeenCalledWith('update')
    })

    test('a reopened dialog does not update the listeners of the one before', ()=> {
        const before = jest.fn()
        const current = jest.fn()
        service.getInterfaceSettingsObserver().on('update',before)
        service.closeInterfaceSettings()

        ;(service as any).openInterfaceSettings('ble')
        service.getInterfaceSettingsObserver().on('update',current)
        service.disableInterface('ble')

        expect(before).not.toHaveBeenCalled()
        expect(current).toHaveBeenCalled()
    })

    test('an interface that is switched off is not shown as an error', ()=> {
        const state = (enabled:boolean) => (service as any).getInterfaceDisplayProps({ name:'ble', enabled, state:'disconnected' }).state

        expect(state(false)).toBe('disabled')
        expect(state(true)).toBe('error')
    })
})
