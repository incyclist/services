import routeData from  '../../__tests__/data/rlv/holzweiler.json'
import { VideoSyncHelper } from './VideoSyncHelper'
import { createFromJson } from '../routes/base/utils/route'
import { Route } from 'incyclist-devices'
import { RouteApiDetail } from '../routes/base/api/types'
import { RLVActivityStatus, RLVPlaybackStatus } from './types'

describe('VideoSyncHelper',()=>{

    describe('getVideoTimeByPosition',()=>{

        const route = createFromJson(routeData as unknown as RouteApiDetail)

        test('middle of ride', () => {
            // Assume video duration is available in routeData or route object
            const videoSyncHelper = new VideoSyncHelper(route,0)
            
            const time = videoSyncHelper.getVideoTimeByPosition(5000)
            expect(time).toBeCloseTo(578,0)
        })

        test('beyond end loop mode', () => {
            const totalDistance = route.description.distance??0
            const videoSyncHelper = new VideoSyncHelper(route,0,{loopMode:true})
            
            const time = videoSyncHelper.getVideoTimeByPosition(totalDistance + 10)
            expect(time).toBeCloseTo(2.5,1)
        })

        test('beyond end non-loop mode', () => {
            const totalDistance = route.description.distance??0
            const videoSyncHelper = new VideoSyncHelper(route,0,{loopMode:false})
            
            const time = videoSyncHelper.getVideoTimeByPosition(totalDistance + 10)
            expect(time).toBe(993)

        })

        test('beginning', () => {
            const videoSyncHelper = new VideoSyncHelper(route,0,{loopMode:false})
            const time = videoSyncHelper.getVideoTimeByPosition(0)
            expect(time).toBe(0)
        })

        test('negative time', () => {
            const videoSyncHelper = new VideoSyncHelper(route,0,{loopMode:false})
            const time = videoSyncHelper.getVideoTimeByPosition(-10)
            expect(time).toBe(0)
        })
        

    })

    describe('update',()=>{
        const route = createFromJson(routeData as unknown as RouteApiDetail)

        
        let updateTime:any
        let updateRate:any

        const initMock = ( sh:any, rlvStatus:Partial<RLVPlaybackStatus>, activityStatus:Partial<RLVActivityStatus>) => {            
            const prevRlvStatus = sh.rlvStatus??{}
            const prevActStatus = sh.activityStatus??{}
            sh.rlvStatus = { ...prevRlvStatus, ...rlvStatus}
            sh.activityStatus = { ...prevActStatus, ...activityStatus}

            sh.logEvent = jest.fn() // (...args )=> console.log(args))
            updateTime = sh.updateTime = jest.fn()
            updateRate = sh.updateRate = jest.fn()
        }
        test('rlv in lap 1, activity in lap 2', () => {
            // Assume video duration is available in routeData or route object
            const videoSyncHelper = new VideoSyncHelper(route,0,{loopMode:true})
            const totalDistance = route.description.distance??0
            
            initMock(videoSyncHelper, { routeDistance:8296, speed:30, rate:1, time:9000}, {routeDistance:8300, speed:30})
            videoSyncHelper.onUpdate(['activity:lap','activity:sped'])           
            expect(videoSyncHelper.logEvent).toHaveBeenCalledWith( expect.objectContaining({delta:-4}))
            expect(updateTime).not.toHaveBeenCalled()
            expect(updateRate).toHaveBeenCalledWith( expect.closeTo(1.1,1)) // speed up playback
        })

        test('rlv in lap 2, activity in lap 1', () => {
            // Assume video duration is available in routeData or route object
            const videoSyncHelper = new VideoSyncHelper(route,0,{loopMode:true})
            const totalDistance = route.description.distance??0
            
            initMock(videoSyncHelper, { routeDistance:3, speed:30, rate:1, time:9000}, {routeDistance:8296, speed:30})
            videoSyncHelper.onUpdate(['activity:lap','activity:sped'])           
            expect(videoSyncHelper.logEvent).toHaveBeenCalledWith( expect.objectContaining({delta:4.9}))
            expect(updateTime).not.toHaveBeenCalled()
            expect(updateRate).toHaveBeenCalledWith( expect.closeTo(0.9,1)) // slow down playback
        })

        test('rlv in lap 3, activity in lap 2', () => {
            // Assume video duration is available in routeData or route object
            const videoSyncHelper = new VideoSyncHelper(route,0,{loopMode:true})
            const totalDistance = route.description.distance??0
            
            initMock(videoSyncHelper, { routeDistance:3, speed:30, rate:1, time:9000}, {routeDistance:16595, speed:30})
            videoSyncHelper.onUpdate(['activity:lap','activity:sped'])      
            
            expect(videoSyncHelper.logEvent).toHaveBeenCalledWith( expect.objectContaining({delta:3.8}))
            expect(updateTime).not.toHaveBeenCalled()
            expect(updateRate).toHaveBeenCalledWith( expect.closeTo(0.9,1))  // slow down playback
      })

    })

    describe('rate changes',()=>{
        const route = createFromJson(routeData as unknown as RouteApiDetail)

        const setup = (rlvStatus:Record<string,any>={}, activityStatus:Record<string,any>={}) => {
            const sh:any = new VideoSyncHelper(route,0,{loopMode:true, observer:{emit:jest.fn()} as any})
            sh.logEvent = jest.fn()
            sh.send = jest.fn()
            sh.isPaused = false
            sh.rlvStatus = { ...sh.rlvStatus, rate:1, speed:30, time:500, ...rlvStatus}
            sh.activityStatus = { ...sh.activityStatus, speed:30, ...activityStatus}
            return sh
        }

        afterEach(()=>{ jest.useRealTimers() })

        test('first change is sent', () => {
            const sh = setup()
            sh.updateRate(1.5)
            expect(sh.send).toHaveBeenCalledWith('rate-update',1.5)
        })

        test('changes within 500ms are skipped', () => {
            jest.useFakeTimers()
            const sh = setup()
            sh.updateRate(1.5)
            jest.advanceTimersByTime(300)
            sh.rlvStatus.rate = 1.5
            sh.updateRate(2)
            expect(sh.send).toHaveBeenCalledTimes(1)

            jest.advanceTimersByTime(300)
            sh.updateRate(2)
            expect(sh.send).toHaveBeenCalledTimes(2)
        })

        test('changes below 5% are skipped', () => {
            jest.useFakeTimers()
            const sh = setup()
            sh.updateRate(1.03)
            expect(sh.send).not.toHaveBeenCalled()
            sh.updateRate(1.06)
            expect(sh.send).toHaveBeenCalledWith('rate-update',1.06)
        })

        test('pausing is never throttled', () => {
            const sh = setup()
            sh.updateRate(1.5)
            sh.rlvStatus.rate = 1.5
            sh.updateRate(0)
            expect(sh.send).toHaveBeenLastCalledWith('rate-update',0)
        })

        test('a forward request resets the throttle', () => {
            const sh = setup()
            sh.updateRate(1.5)
            sh.rlvStatus.rate = 1.5
            sh.updateTime(600)
            sh.updateRate(2)
            expect(sh.send).toHaveBeenLastCalledWith('rate-update',2)
        })

        test('catch-up rate is limited', () => {
            const sh = setup({speed:10}, {speed:10})
            sh.bufferedTime = 7000
            // 100m behind: unlimited this would ask for (10+72)/10 = 8.2
            expect(sh.getCorrectedRate(-100)).toBeCloseTo(2,5)
        })

        test('slowing down is not limited by the boost', () => {
            const sh = setup({speed:10}, {speed:10})
            sh.bufferedTime = 7000
            expect(sh.getCorrectedRate(5)).toBeCloseTo((10-5/5*3.6)/10,5)
        })
    })

    describe('forward requests',()=>{
        const route = createFromJson(routeData as unknown as RouteApiDetail)

        test('are limited to once per minute, rate correction continues', () => {
            const sh:any = new VideoSyncHelper(route,0,{loopMode:true})
            sh.logEvent = jest.fn()
            sh.updateRate = jest.fn()
            sh.send = jest.fn()
            sh.isPaused = false
            sh.rlvStatus = { ...sh.rlvStatus, routeDistance:100, speed:30, rate:1, time:50, ts:Date.now(), tsLastTimeRequest:Date.now()-1000}
            sh.activityStatus = { ...sh.activityStatus, routeDistance:400, speed:30, ts:Date.now()}

            sh.onUpdate(['activity:distance'])

            expect(sh.rlvStatus.timeRequested).toBeUndefined()
            expect(sh.updateRate).toHaveBeenCalled()
        })
    })

    describe('freeze robustness',()=>{
        const route = createFromJson(routeData as unknown as RouteApiDetail)

        const setup = (rlvStatus:Record<string,any>={}, activityStatus:Record<string,any>={}) => {
            const sh:any = new VideoSyncHelper(route,0,{loopMode:true})
            sh.logEvent = jest.fn()
            sh.send = jest.fn()
            sh.isPaused = false
            sh.rlvStatus = { ...sh.rlvStatus, routeDistance:100, rate:1, speed:30, time:50, ts:Date.now(), ...rlvStatus}
            sh.activityStatus = { ...sh.activityStatus, routeDistance:100, speed:30, ts:Date.now(), ...activityStatus}
            return sh
        }

        beforeEach(()=>{ jest.useFakeTimers() })
        afterEach(()=>{ jest.useRealTimers() })

        test('a frozen video does not hide the gap to the rider', () => {
            const sh = setup({}, {routeDistance:100})
            jest.advanceTimersByTime(30000)     // video reports nothing, rider moves 250m

            sh.onUpdate(['activity:distance'])

            expect(sh.send).toHaveBeenCalledWith('time-update', expect.any(Number))
        })

        test('rate stays at 4x or below when the recorded speed is close to zero', () => {
            const sh = setup({speed:0.5})
            sh.onUpdate(['activity:speed'])

            expect(sh.send).toHaveBeenCalledWith('rate-update', 4)
        })

        test('the recorded speed used for the rate has a floor of 5 km/h', () => {
            const sh = setup({speed:1}, {speed:10})
            expect(sh.getKeepPaceRate()).toBe(2)
        })

        test('a seek that does not complete is retried once and then given up', () => {
            const sh = setup()
            sh.updateTime(600)

            jest.advanceTimersByTime(5000)
            sh.checkSeekTimeout()
            expect(sh.send).toHaveBeenCalledTimes(2)
            expect(sh.rlvStatus.timeRequested).toBe(600)

            jest.advanceTimersByTime(5000)
            sh.checkSeekTimeout()
            expect(sh.rlvStatus.timeRequested).toBeUndefined()
        })

        test('the rate limit recovers after a waiting event, also if the limited rate is too close to the current one to be requested', () => {
            // a player that buffers 2.3s, plays at 1.25x and waits for data once - the rider needs more
            const sh = setup({rate:1.25, speed:30}, {speed:48})
            let playerRate = 1.25
            let time = 50
            let highestRate = 0
            sh.send = jest.fn( (key:string, value:number) => { if (key==='rate-update') { playerRate = value; highestRate = Math.max(highestRate, value) } })
            sh.maxSuccessRate = 1.37
            sh.rlvStatus.rateRequested = 1.25
            sh.onVideoWaiting(time, 1.25, 2.3, [])
            expect(sh.maxRate).toBe(1)

            for (let i=0;i<60;i++) {
                jest.advanceTimersByTime(500)
                time += 0.5*playerRate
                sh.onVideoPlaybackUpdate(time, playerRate, {bufferedTime:2.3})
                sh.updateRate(1.6)
            }

            expect(sh.maxRate).toBeGreaterThan(2)
            expect(highestRate).toBeCloseTo(1.6)
        })

        test('a pending rate request is kept for 2s', () => {
            const sh = setup()
            sh.updateRate(2)

            sh.onVideoPlaybackUpdate(50.2, 1, {})
            expect(sh.rlvStatus.rateRequested).toBe(2)

            jest.advanceTimersByTime(2100)
            sh.onVideoPlaybackUpdate(52.3, 1, {})
            expect(sh.logEvent).toHaveBeenCalledWith({message:'video rate update timeout'})
        })
    })

    describe('stall detection',()=>{
        const route = createFromJson(routeData as unknown as RouteApiDetail)

        const setup = () => {
            const sh:any = new VideoSyncHelper(route,0)
            sh.logEvent = jest.fn()
            sh.onActivityUpdate(0.1,1)      // starts the playback
            return sh
        }
        const stalls = (sh:any) => sh.logEvent.mock.calls.filter( c => c[0].message==='video stalled')

        beforeEach(()=>{ jest.useFakeTimers() })
        afterEach(()=>{ jest.useRealTimers() })

        test('a position step shortly after the previous one counts as progress', () => {
            const sh = setup()
            const video = (time:number) => sh.onVideoPlaybackUpdate(time, 0.2, {})

            jest.advanceTimersByTime(1100)
            video(0.25)
            jest.advanceTimersByTime(600)
            video(0.5)                          // only 600ms after the previous step
            jest.advanceTimersByTime(1500)
            video(0.5)
            sh.onActivityUpdate(1,2)            // 2.1s after the first, 1.5s after the second step

            expect(stalls(sh)).toHaveLength(0)
        })

        test('a video which stops progressing is reported as stalled', () => {
            const sh = setup()
            sh.onVideoPlaybackUpdate(0.2, 0.2, {})

            for (let i=1;i<=5;i++) {
                jest.advanceTimersByTime(1000)
                sh.onVideoPlaybackUpdate(0.2, 0.2, {})
                sh.onActivityUpdate(i,1+i*0.01)
            }

            expect(stalls(sh)).toHaveLength(1)
        })
    })
})
