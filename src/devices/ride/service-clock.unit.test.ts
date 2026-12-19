/* eslint-disable @typescript-eslint/no-explicit-any */
import { AntPwrAdapter, IncyclistCapability } from 'incyclist-devices'
import { DeviceRideService } from './service'
import { AdapterRideInfo } from './types'
import { Inject } from '../../base/decorators'

// A change of the system clock (e.g. a laptop without RTC battery syncing its time during a ride)
// must neither flag a healthy device as dead, nor hide a device that has stopped sending data.

describe('DeviceRideService - system clock changes',()=>{
    const DAYS_2 = 2*24*60*60*1000

    let service:DeviceRideService
    let ai:AdapterRideInfo
    let elapsed:number
    let prepareReconnect:jest.SpyInstance

    // advances the timers (and with it the health check) by 1s per step
    const passTime = (seconds:number, systemClockJumpMs:number=0) => {
        for (let i=0;i<seconds;i++) {
            elapsed += 1000
            jest.setSystemTime(Date.now()+1000+(i===0 ? systemClockJumpMs : 0))
            jest.advanceTimersByTime(1000)
        }
    }

    beforeEach( ()=>{
        jest.useFakeTimers().setSystemTime(new Date('2020-01-01'))
        elapsed = 0

        Inject('Clock', { getElapsedMs: ()=>elapsed })
        Inject('DeviceConfiguration', {
            getEnabledInterfaces: jest.fn().mockReturnValue([]),
            getAllAdapters: jest.fn().mockReturnValue([]),
            getModeSettings: jest.fn().mockReturnValue({}),
            getSelectedDevices: jest.fn().mockReturnValue([]),
        })
        Inject('DeviceAccess', { getInterface: jest.fn() })

        service = new DeviceRideService()
        prepareReconnect = jest.spyOn(service,'prepareReconnect').mockResolvedValue(undefined)

        const adapter = new AntPwrAdapter({deviceID:'2606', profile:'PWR', interface:'ant'})
        ai = { udid:'1', adapter, capabilities:[IncyclistCapability.Power], isStarted:true }
        service.startHealthCheck(ai)
    })

    afterEach( ()=>{
        service.stopHealthCheck(ai)
        Inject('Clock', null)
        Inject('DeviceConfiguration', null)
        Inject('DeviceAccess', null)
        service.reset()
        jest.useRealTimers()
        jest.clearAllMocks()
    })

    test('system clock jumping forward does not flag the device as unhealthy',()=>{
        passTime(3)
        passTime(1, DAYS_2)
        passTime(3)

        expect(prepareReconnect).not.toHaveBeenCalled()
        expect(ai.dataStatus).toBe('green')
    })

    test('system clock jumping backwards does not hide a device that stopped sending data',()=>{
        passTime(3)
        passTime(1, -DAYS_2)
        passTime(70)

        expect(prepareReconnect).toHaveBeenCalled()
        expect(ai.dataStatus).toBe('red')
    })
})
