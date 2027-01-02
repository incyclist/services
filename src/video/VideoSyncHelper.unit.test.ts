import routeData from  '../../__tests__/data/rlv/holzweiler.json'
import { VideoSyncHelper } from './VideoSyncHelper'
import { createFromJson } from '../routes/base/utils/route'
import { Route } from 'incyclist-devices'
import { RouteApiDetail } from '../routes/base/api/types'
import { RLVActivityStatus, RLVPlaybackStatus } from './types'

describe('VideoSyncHelper',()=>{

    describe('setFileSize',()=>{
        const route = createFromJson(routeData as unknown as RouteApiDetail)

        test('calculates the average bitrate', () => {
            // the video is 993s long
            expect(new VideoSyncHelper(route,0).setFileSize(993*1e6)).toBeCloseTo(8,1)
        })

        test('unknown size', () => {
            expect(new VideoSyncHelper(route,0).setFileSize(0)).toBeUndefined()
        })

        test('route without video mappings', () => {
            const helper:any = new VideoSyncHelper(route,0)
            delete helper.mapping
            expect(helper.setFileSize(993*1e6)).toBeUndefined()
        })

        describe('speed of the connection at the start', () => {
            const fill = (source:string, size?:number) => {
                const helper = new VideoSyncHelper(route,0,{videoSource:source} as any)
                const logEvent = jest.spyOn(helper as any,'logEvent').mockImplementation(()=>undefined)
                if (size)
                    helper.setFileSize(size)
                for (let i=0;i<=5;i++) {
                    helper.onInitialLoad(0, {bufferedTime:1+i*5, networkState:i===5 ? 1 : 2})
                    jest.advanceTimersByTime(1000)
                }
                return logEvent.mock.calls.map( ([event]) => event )
            }
            beforeEach(()=>{ jest.useFakeTimers() })
            afterEach(()=>{ jest.useRealTimers() })

            test('is logged before the rider starts', () => {
                expect(fill('remote', 993*1e6)).toEqual([expect.objectContaining(
                    {message:'video delivery rate', phase:'start', deliveryRate:5, connectionSpeed:40, videoBitrate:8, bufferedAhead:26})])
            })

            test('has no connectionSpeed, if the size of the video is not known', () => {
                expect(fill('remote')).toEqual([expect.objectContaining({deliveryRate:5, connectionSpeed:undefined})])
            })

            test('is not logged for a local video', () => {
                expect(fill('local', 993*1e6)).toEqual([])
            })
        })

        test('the speed of the connection is part of the "video delivery rate" log', () => {
            jest.useFakeTimers()
            try {
                const helper = new VideoSyncHelper(route,0,{videoSource:'remote'})
                const logEvent = jest.spyOn(helper as any,'logEvent').mockImplementation(()=>undefined)
                helper.setFileSize(993*1e6)
                helper.resume()

                helper.onVideoWaiting(100,1,0,[])
                jest.advanceTimersByTime(10000)
                helper.onVideoWaiting(105,1,0,[])

                expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({message:'video delivery rate', deliveryRate:0.5, connectionSpeed:4}))
            }
            finally {
                jest.useRealTimers()
            }
        })
    })

    describe('last video mapping jumps back in time',()=>{
        const create = (...invalid:Array<Record<string,number>>) => {
            const data = structuredClone(routeData) as unknown as RouteApiDetail
            data.video!.mappings.push(...invalid as any)
            return new VideoSyncHelper(createFromJson(data),0,{loopMode:false}) as any
        }
        const distance = createFromJson(routeData as unknown as RouteApiDetail).description.distance??0
        const invalid = {distance, time:267.4, frame:8023, videoSpeed:-0}

        test('the video ends at its real end', () => {
            expect(create(invalid).getVideoTimeByPosition(distance)).toBe(993)
            expect(create(invalid,{...invalid,time:100}).getVideoTimeByPosition(distance)).toBe(993)
        })

        test('the position is known beyond the invalid time', () => {
            const expected = create().getPositionByVideoTime(578)
            expect(expected).toBeCloseTo(5000,-2)
            expect(create(invalid).getPositionByVideoTime(578)).toBe(expected)
        })

        test('the video is not stopped at the invalid time', () => {
            const helper = create(invalid)
            helper.resume()
            helper.send = jest.fn()
            helper.onVideoPlaybackUpdate(300,1,{readyState:4,bufferedTime:20})
            expect(helper.send).not.toHaveBeenCalledWith('rate-update',0)
            expect(helper.rlvStatus.time).toBe(300)
        })

        test('the rest of the route is filled up, if the valid mappings are too short', () => {
            const data = structuredClone(routeData) as unknown as RouteApiDetail
            const valid = data.video!.mappings.filter( m=>m.distance<distance-100 )
            const last = valid.at(-1)!
            // the speed of the last valid record has been calculated from the invalid one
            data.video!.mappings = [...valid.slice(0,-1), {...last, videoSpeed:-5}, invalid]
            const helper = new VideoSyncHelper(createFromJson(data),0,{loopMode:false}) as any

            expect(helper.getVideoTimeByPosition(distance)).toBeGreaterThan(last.time)
            expect(helper.mapping.at(-1).distance).toBeCloseTo(distance)
        })

        test('valid mappings are not changed', () => {
            const {mappings} = (routeData as unknown as RouteApiDetail).video!
            expect(create().mapping.slice(0,mappings.length)).toEqual(mappings)
        })

        test.each([
            ['the inserted first record', [{distance:50,time:5,videoSpeed:-100},{distance:1000,time:2,videoSpeed:-100}]],
            ['the only valid record', [{distance:0,time:5,videoSpeed:-100},{distance:1000,time:2,videoSpeed:-100}]],
            ['the record before', [{distance:0,time:0,videoSpeed:36},{distance:900,time:90,videoSpeed:-3.6},{distance:895,time:95,videoSpeed:-5},{distance:1000,time:20,videoSpeed:-5}]]
        ])('does not fill up with the negative speed of %s', (_,mappings) => {
            const data = structuredClone(routeData) as unknown as RouteApiDetail
            data.distance = 1000
            data.video!.mappings = mappings as any
            const helper = new VideoSyncHelper(createFromJson(data),0,{loopMode:false}) as any
            expect(helper.mapping.length).toBeLessThanOrEqual(mappings.length)
        })
    })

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

    describe('stall rate control',()=>{
        const route = createFromJson(routeData as unknown as RouteApiDetail)

        const setup = (rlvStatus:Record<string,any>={}, activityStatus:Record<string,any>={}, videoSource:any='remote') => {
            const sh:any = new VideoSyncHelper(route,0,{loopMode:true, videoSource})
            sh.logEvent = jest.fn()
            sh.send = jest.fn()
            sh.isPaused = false
            sh.rlvStatus = { ...sh.rlvStatus, routeDistance:100, rate:1, speed:30, time:50, ts:Date.now(), ...rlvStatus}
            sh.activityStatus = { ...sh.activityStatus, routeDistance:100, speed:30, ts:Date.now(), ...activityStatus}
            return sh
        }
        const events = (sh:any, message:string) => sh.logEvent.mock.calls.filter( c => c[0].message===message).map( c=>c[0])

        // plays the given number of seconds, the video advancing with the achieved rate
        const play = (sh:any, seconds:number, reportedRate:number, achievedRate:number, props:any={bufferedTime:5}) => {
            for (let i=0;i<seconds*2;i++) {
                jest.advanceTimersByTime(500)
                sh.rlvStatus.time += 0.5*achievedRate
                sh.onVideoPlaybackUpdate(sh.rlvStatus.time, reportedRate, props)
            }
        }

        beforeEach(()=>{ jest.useFakeTimers() })
        afterEach(()=>{ jest.useRealTimers() })

        test('the achieved rate is measured from the video progress, not from the reported rate', () => {
            const sh = setup()
            play(sh, 6, 2, 1.2)
            expect(sh.getMeasuredRate()).toBeCloseTo(1.2,1)
        })

        test('no achieved rate is available before enough progress was seen', () => {
            const sh = setup()
            play(sh, 1, 1, 1)
            expect(sh.getMeasuredRate()).toBeUndefined()
        })

        test('the success rate is learned from the achieved rate', () => {
            const sh = setup()
            sh.maxSuccessRate = 0.0625
            play(sh, 8, 2, 1.2)
            expect(sh.maxSuccessRate).toBeCloseTo(1.2,1)
        })

        test('the success rate is not learned while the buffer is empty', () => {
            const sh = setup()
            sh.maxSuccessRate = 0.0625
            play(sh, 8, 2, 2, {bufferedTime:0.5})
            expect(sh.maxSuccessRate).toBe(0.0625)
        })

        test('a stall alone does not block rate increases', () => {
            const sh = setup({isStalled:true, rate:1.5}, {}, 'local')
            sh.updateRate(2.5)
            expect(sh.send).toHaveBeenCalledWith('rate-update',2.5)
        })

        test('rate increases are not requested while a remote video starves', () => {
            const sh = setup({isStalled:true, rate:1.5})
            sh.playerState = {readyState:2}
            sh.bufferedTime = 1
            sh.updateRate(2.5)
            expect(sh.send).not.toHaveBeenCalled()
        })

        test('rate decreases are still requested while the video starves', () => {
            const sh = setup({isStalled:true, rate:2})
            sh.playerState = {readyState:2}
            sh.bufferedTime = 1
            sh.updateRate(1)
            expect(sh.send).toHaveBeenCalledWith('rate-update',1)
        })

        test('rate increases are not requested while the player waits for data', () => {
            const sh = setup({rate:1.5})
            sh.playerState = {readyState:2, networkState:2}
            sh.bufferedTime = 1
            sh.updateRate(2.5)
            expect(sh.send).not.toHaveBeenCalled()
        })

        test('rate increases are requested for a player with a full buffer at readyState 2', () => {
            const sh = setup({rate:1.5}, {}, 'local')
            sh.playerState = {readyState:2, networkState:2}
            sh.bufferedTime = 4000
            sh.updateRate(2.5)
            expect(sh.send).toHaveBeenCalledWith('rate-update',2.5)
        })

        test('a waiting event caps the rate of a local video at the achieved rate, but not below 1', () => {
            const sh = setup({}, {}, 'local')
            play(sh, 6, 2, 1.4)
            delete sh.rlvStatus.rateRequested
            sh.onVideoWaiting(sh.rlvStatus.time, 2, 1, [])
            expect(sh.maxRate).toBeCloseTo(1.4,1)

            const sh2 = setup({}, {}, 'local')
            play(sh2, 6, 2, 0.5)
            delete sh2.rlvStatus.rateRequested
            sh2.onVideoWaiting(sh2.rlvStatus.time, 2, 1, [])
            expect(sh2.maxRate).toBe(1)
        })

        test('a completed forward resets the learned limit for local video', () => {
            const sh = setup({}, {}, 'local')
            sh.maxRate = 1.3
            sh.maxSuccessRate = 1.2
            sh.tsLastIssue = Date.now()
            sh.updateTime(600)
            sh.onVideoPlaybackUpdate(600.1, 1, {bufferedTime:5})
            expect(sh.maxRate).toBe(4)
            expect(sh.maxSuccessRate).toBe(1)
            expect(sh.tsLastIssue).toBeUndefined()
        })

        describe('limit of a local video that gets stuck',()=>{
            // the video plays for some time, with the progress reported by the player
            const playFor = (sh:any, seconds:number, rate:number) => {
                for (let i=0;i<seconds*2;i++) {
                    jest.advanceTimersByTime(500)
                    sh.onVideoPlaybackUpdate(sh.rlvStatus.time+0.5*rate, rate, {bufferedTime:4000})
                }
            }
            const stall = (sh:any, rate:number) => {
                playFor(sh, 10, rate)
                jest.advanceTimersByTime(2500)
                sh.checkIfStalled()
            }

            test('is raised while the video keeps playing', () => {
                const sh = setup({}, {}, 'local')
                stall(sh, 1.5)
                stall(sh, 1.5)
                playFor(sh, 125, 1.2)
                expect(sh.limitRate(4)).toBeCloseTo(1.35*1.05)
            })

            test('is kept after a forward', () => {
                const sh = setup({}, {}, 'local')
                stall(sh, 1.5)
                stall(sh, 1.5)
                sh.updateTime(600)
                sh.onVideoPlaybackUpdate(600.1, 1, {bufferedTime:4000})

                expect(sh.maxRate).toBe(4)
                expect(sh.limitRate(2)).toBeCloseTo(1.35)
                expect(sh.limitRate(0.7)).toBe(0.7)
            })

            test('a single stall does not limit the rate', () => {
                const sh = setup({}, {}, 'local')
                stall(sh, 1.5)
                sh.updateTime(600)
                sh.onVideoPlaybackUpdate(600.1, 1, {bufferedTime:4000})
                expect(sh.limitRate(2)).toBe(2)
            })

            test('a slow forward is no reason to limit the rate', () => {
                const sh = setup({}, {}, 'local')
                for (let i=1;i<=3;i++) {
                    playFor(sh, 10, 1.5)
                    sh.updateTime(i*100)
                    jest.advanceTimersByTime(2500)
                    sh.checkIfStalled()
                    sh.onVideoPlaybackUpdate(i*100+0.1, 1.5, {bufferedTime:4000})
                }
                expect(events(sh,'video stalled')).toHaveLength(3)
                expect(sh.localRateLimit.get()).toBeUndefined()
            })

            test('a slow start after a pause is no reason to limit the rate', () => {
                const sh = setup({}, {}, 'local')
                for (let i=1;i<=3;i++) {
                    playFor(sh, 10, 1.5)
                    sh.pause()
                    jest.advanceTimersByTime(5000)
                    sh.resume()
                    jest.advanceTimersByTime(2500)
                    sh.checkIfStalled()
                }
                expect(events(sh,'video stalled').length).toBeGreaterThan(1)
                expect(sh.localRateLimit.get()).toBeUndefined()
            })

            test('a stall in a hidden window is no reason to limit the rate', () => {
                Object.defineProperty(globalThis, 'document', { value: { visibilityState:'hidden' }, configurable: true })
                try {
                    const sh = setup({}, {}, 'local')
                    stall(sh, 1.5)
                    stall(sh, 1.5)
                    expect(events(sh,'video stalled')).toHaveLength(2)
                    expect(sh.localRateLimit.get()).toBeUndefined()
                }
                finally {
                    delete (globalThis as { document?: unknown }).document
                }
            })

            test.each(['remote','converted'])('does not exist for a %s video', (source) => {
                expect(setup({}, {}, source).localRateLimit).toBeUndefined()
            })
        })

        describe('limit of a remote video',()=>{
            // the connection delivered 8s of video in 10s
            const limited = (rlvStatus:Record<string,any>={}, videoSource:any='remote') => {
                const sh = setup(rlvStatus, {}, videoSource)
                sh.onVideoWaiting(100, sh.rlvStatus.rate, 0, [])
                jest.advanceTimersByTime(10000)
                sh.onVideoWaiting(108, sh.rlvStatus.rate, 0, [])
                sh.bufferedTime = 0
                return sh
            }

            test('does not exist before the player had to wait', () => {
                const sh = setup()
                sh.updateRate(2.5)
                expect(sh.send).toHaveBeenCalledWith('rate-update',2.5)
            })

            test('is based on the delivered speed, whatever rate worked before', () => {
                const sh = limited({rate:2})
                sh.maxSuccessRate = 4
                sh.updateRate(2.5)
                expect(sh.send).toHaveBeenCalledWith('rate-update',expect.closeTo(0.72))
            })

            test('ignores the reported buffer, if the player has to wait in spite of it', () => {
                const sh = limited()
                sh.onVideoWaiting(110, 1, 500, [])
                sh.onVideoPlaybackUpdate(110.5, 1, {bufferedTime:499.5, networkState:2, readyState:4})
                expect(sh.remoteRateLimit.getLimit(499.5)).toBeCloseTo(0.72)
                sh.onVideoPlaybackUpdate(111, 1, {bufferedTime:510, networkState:2, readyState:4})
                expect(sh.remoteRateLimit.getLimit(510)).toBe(4)
            })

            test('is no minimum: a slow rider still gets a slow video', () => {
                // recorded in a car at 50 km/h, climbing at 10 km/h
                const sh = limited({rate:0.72})
                sh.updateRate(0.2)
                expect(sh.send).toHaveBeenCalledWith('rate-update',0.2)
            })

            test('is sent, if the requested rate is the one the video is playing with', () => {
                const sh = limited({rate:2.5})
                sh.updateRate(2.5)
                expect(sh.send).toHaveBeenCalledWith('rate-update',expect.closeTo(0.72))
            })

            test('is normal speed if the video does not progress and the speed is not known', () => {
                const sh = setup({rate:2, tsProgress:Date.now()})
                jest.advanceTimersByTime(3000)
                sh.checkIfStalled()
                sh.updateRate(2.5)
                expect(sh.send).toHaveBeenCalledWith('rate-update',1)
            })

            test('does not follow from a pause of the download, while the video is still playing', () => {
                const sh = setup()
                sh.onVideoStalled(50, 20)
                sh.updateRate(2.5)
                expect(sh.send).toHaveBeenCalledWith('rate-update',2.5)
            })

            test('is kept after a forward', () => {
                const sh = limited()
                sh.updateTime(600)
                sh.onVideoPlaybackUpdate(600.1, 1, {bufferedTime:5})
                expect(sh.limitRate(4)).toBeCloseTo(0.72)
            })

            test('follows, when the connection gets faster', () => {
                const sh = limited()
                sh.rlvStatus.time = 108
                for (let i=0;i<50;i++) {        // played at 0.5x, loaded at 2x
                    jest.advanceTimersByTime(250)
                    sh.rlvStatus.time += 0.125
                    sh.onVideoPlaybackUpdate(sh.rlvStatus.time, 0.5, {bufferedTime:1+i*0.375, readyState:4, networkState:2})
                }
                expect(sh.limitRate(4)).toBeGreaterThan(1.7)
            })

            test('suppresses forwards, also with some buffer', () => {
                const sh = limited()
                sh.bufferedTime = 10
                expect(sh.suppressForward(-400)).toBe(true)
                expect(events(sh,'video forward suppressed')).toEqual([expect.objectContaining({reason:'slow-connection'})])
                expect(sh.suppressForward(-1500)).toBe(false)
            })

            test('does not apply to a local video', () => {
                const sh = limited({rate:2}, 'local')
                sh.maxSuccessRate = 4
                sh.updateRate(2.5)
                expect(sh.send).toHaveBeenCalledWith('rate-update',2.5)
                expect(sh.suppressForward(-400)).toBe(false)
            })
        })

        test('the delivered rate is measured for a remote video and dropped on a seek', () => {
            const sh = setup()
            sh.onVideoWaiting(100, 1.5, 0, [])
            jest.advanceTimersByTime(10000)
            sh.onVideoWaiting(108, 1.5, 0, [])
            expect(sh.getFreezeMonitorState()).toEqual(expect.objectContaining({deliveryRate:0.8, deliverySeconds:10}))

            sh.updateTime(600)
            sh.onVideoPlaybackUpdate(600.1, 1, {bufferedTime:5})
            jest.advanceTimersByTime(10000)
            sh.onVideoWaiting(605, 1.5, 0, [])
            expect(sh.getFreezeMonitorState().deliverySeconds).toBe(10)
        })

        describe('report of a slow connection',()=>{
            const lagging = (videoSource:any='remote', isLimited=true) => {
                const sh = setup({}, {}, videoSource)
                sh.remoteRateLimit.isActive = jest.fn( ()=>isLimited)
                return sh
            }
            // the video stays the given distance behind the rider
            const ride = (sh:any, seconds:number, lag:number) => {
                for (let i=0;i<seconds;i++) {
                    jest.advanceTimersByTime(1000)
                    sh.checkSlowConnection(-lag)
                }
            }
            const reports = (sh:any) => sh.send.mock.calls.filter( c=>c[0]==='slow-connection').length

            test('is sent once, after the video was far behind for a while', () => {
                const sh = lagging()
                ride(sh, 30, 600)
                expect(reports(sh)).toBe(0)
                ride(sh, 1, 600)
                expect(reports(sh)).toBe(1)
                expect(events(sh,'video slow connection')).toHaveLength(1)

                ride(sh, 100, 600)
                expect(reports(sh)).toBe(1)
            })

            test('is triggered by the updates of the rider', () => {
                const sh = lagging()
                for (let i=0;i<40;i++) {
                    jest.advanceTimersByTime(1000)
                    sh.onActivityUpdate(800+i, 30)
                }
                expect(reports(sh)).toBe(1)
            })

            test('is not sent if the lag was short', () => {
                const sh = lagging()
                ride(sh, 25, 600)
                ride(sh, 1, 400)
                ride(sh, 25, 600)
                expect(reports(sh)).toBe(0)
            })

            test('is not sent if a pause interrupted the lag', () => {
                const sh = lagging()
                ride(sh, 25, 600)
                sh.pause()
                jest.advanceTimersByTime(60000)
                sh.isPaused = false
                ride(sh, 25, 600)
                expect(reports(sh)).toBe(0)
            })

            test('is not sent if the video is ahead of the rider', () => {
                const sh = lagging()
                ride(sh, 60, -600)
                expect(reports(sh)).toBe(0)
            })

            test('is not sent if the connection is not the reason', () => {
                const fast = lagging('remote', false)
                ride(fast, 60, 600)
                expect(reports(fast)).toBe(0)

                const local = lagging('local')
                ride(local, 60, 600)
                expect(reports(local)).toBe(0)
            })
        })

        describe('forward with a starving buffer',()=>{
            const behind = (sh:any, distance:number) => {
                sh.rlvStatus.tsLastTimeRequest = Date.now()-120000
                sh.activityStatus.routeDistance = sh.rlvStatus.routeDistance+distance
            }

            test('is suppressed for remote video with an empty buffer', () => {
                const sh = setup()
                sh.bufferedTime = 1
                behind(sh, 400)
                sh.onUpdate(['activity:distance'])

                expect(sh.rlvStatus.timeRequested).toBeUndefined()
                expect(sh.send).not.toHaveBeenCalledWith('time-update', expect.anything())
                expect(events(sh,'video forward suppressed')).toEqual([expect.objectContaining({reason:'starving-buffer', bufferedTime:1})])
                expect(sh.forwardsSuppressed).toBe(1)
            })

            test('is logged only once per 10 seconds', () => {
                const sh = setup()
                sh.bufferedTime = 1
                behind(sh, 400)
                sh.onUpdate(['activity:distance'])
                jest.advanceTimersByTime(2000)
                sh.rlvStatus.ts = Date.now()
                sh.activityStatus.ts = Date.now()
                sh.onUpdate(['activity:distance'])

                expect(events(sh,'video forward suppressed')).toHaveLength(1)
                expect(sh.forwardsSuppressed).toBe(2)
            })

            test('is done for remote video if the gap is huge', () => {
                const sh = setup()
                sh.bufferedTime = 1
                behind(sh, 1500)
                sh.onUpdate(['activity:distance'])
                expect(sh.rlvStatus.timeRequested).toBeDefined()
            })

            test('is done for remote video with a healthy buffer', () => {
                const sh = setup()
                sh.bufferedTime = 10
                behind(sh, 400)
                sh.onUpdate(['activity:distance'])
                expect(sh.rlvStatus.timeRequested).toBeDefined()
            })

            test('is done for local video, whatever the buffer says', () => {
                const sh = setup({}, {}, 'local')
                sh.bufferedTime = 1
                behind(sh, 400)
                sh.onUpdate(['activity:distance'])
                expect(sh.rlvStatus.timeRequested).toBeDefined()
            })

            test('the rate correction continues while the forward is suppressed', () => {
                const sh = setup()
                sh.bufferedTime = 1
                sh.updateRate = jest.fn()
                behind(sh, 400)
                sh.onUpdate(['activity:distance'])
                expect(sh.updateRate).toHaveBeenCalled()
            })
        })
    })

    describe('stall recovery',()=>{
        const route = createFromJson(routeData as unknown as RouteApiDetail)

        const setup = (videoSource:any='local') => {
            const sh:any = new VideoSyncHelper(route,0,{loopMode:true, videoSource})
            sh.logEvent = jest.fn()
            sh.send = jest.fn()
            sh.onUpdate = jest.fn()
            sh.isPaused = false
            sh.bufferedTime = 5000
            sh.rlvStatus = { ...sh.rlvStatus, rate:1.2, speed:30, time:100, ts:Date.now(), tsProgress:Date.now()}
            sh.activityStatus = { ...sh.activityStatus, speed:30, ts:Date.now()}
            sh.lastRateSent = 1.8
            return sh
        }
        const events = (sh:any, message:string) => sh.logEvent.mock.calls.filter( c => c[0].message===message).map( c=>c[0])
        const nudges = (sh:any) => sh.send.mock.calls.filter( c => c[0]==='time-update')
        let distance = 0
        const wait = (sh:any, seconds:number) => {
            for (let i=0;i<seconds;i++) {
                jest.advanceTimersByTime(1000)
                sh.onActivityUpdate(++distance, 30)
            }
        }
        const video = (sh:any, time:number) => sh.onVideoPlaybackUpdate(time, 1, {bufferedTime:5000})

        beforeEach(()=>{ jest.useFakeTimers(); distance=0 })
        afterEach(()=>{ jest.useRealTimers() })

        test('a video stuck with a full buffer is moved on after 3s, at normal speed at most', () => {
            const sh = setup()
            wait(sh, 2)
            expect(nudges(sh)).toHaveLength(0)
            wait(sh, 2)

            expect(sh.send).toHaveBeenCalledWith('rate-update', 1)
            expect(nudges(sh)).toEqual([['time-update', 101]])
            expect(events(sh,'video stall recovery')).toEqual([expect.objectContaining({attempt:1, kind:'nudge', bufferedTime:5000, rateBefore:1.8})])
        })

        test('a second attempt goes further, then it gives up', () => {
            const sh = setup()
            wait(sh, 20)
            expect(nudges(sh)).toEqual([['time-update', 101], ['time-update', 103]])
            expect(sh.stallRecoveries).toBe(2)
            expect(sh.stallRecoveryFailures).toBe(1)
            expect(events(sh,'video stall recovery failed')).toEqual([expect.objectContaining({attempts:2, videoSource:'local'})])
            expect(sh.rlvStatus.timeRequested).toBeUndefined()
        })

        test('a local video is moved to the position of the rider', () => {
            const sh = setup()
            distance = 1000
            wait(sh, 4)
            const [, target] = nudges(sh)[0]
            expect(target).toBeCloseTo(sh.getVideoTimeByPosition(sh.activityStatus.routeDistance), 0)
            expect(target).toBeGreaterThan(101)
        })

        test('a remote video is moved to the rider only if that position is buffered', () => {
            const sh = setup('remote')
            sh.bufferedTime = 3000
            sh.buffers = [{start:0, end:3000}]
            distance = 1000
            wait(sh, 4)
            expect(nudges(sh)[0][1]).toBeGreaterThan(101)

            const sh2 = setup('remote')
            sh2.bufferedTime = 30
            sh2.buffers = [{start:90, end:130}]
            distance = 1000
            wait(sh2, 4)
            expect(nudges(sh2)).toEqual([['time-update', 100.1]])
        })

        test('the recovery seek does not block the forward which remains as fallback', () => {
            const sh = setup()
            wait(sh, 10)
            expect(sh.canRequestForward()).toBe(true)
        })

        test('the recovery seek does not reset the learned rate limit', () => {
            const sh = setup()
            wait(sh, 4)
            sh.maxRate = 1.3
            video(sh, 101)
            expect(sh.maxRate).toBe(1.3)
        })

        test('no more than normal speed is requested after the recovery failed', () => {
            const sh = setup()
            wait(sh, 10)
            sh.maxRate = 4
            delete sh.tsLastIssue
            expect(sh.limitRate(2.5)).toBe(1)
        })

        test('the video is still counted as frozen while a recovery seek is pending', () => {
            const sh = setup()
            wait(sh, 4)
            expect(sh.getFreezeMonitorState().expectedPlaying).toBe(true)
        })

        test('a forward does not end a stall before the video plays', () => {
            const sh = setup()
            sh.rlvStatus.isStalled = true
            sh.rlvStatus.tsStalled = Date.now()
            sh.updateTime(600)
            video(sh, 600)
            expect(sh.rlvStatus.isStalled).toBe(true)
            video(sh, 601)
            expect(sh.rlvStatus.isStalled).toBe(false)
        })

        test('a new lap after a resume is no stuck video', () => {
            const sh = setup()
            sh.pause()
            sh.resume()
            sh.rlvStatus.lapRequested = true
            sh.rlvStatus.time = 0
            jest.advanceTimersByTime(5000)
            sh.checkStallRecovery()
            expect(nudges(sh)).toHaveLength(0)
        })

        test('the position jump of the nudge does not count as recovered', () => {
            const sh = setup()
            wait(sh, 4)
            video(sh, 101)
            expect(sh.rlvStatus.isStalled).toBe(true)
            expect(events(sh,'video stall recovered')).toHaveLength(0)
        })

        test('a video which plays again is reported as recovered', () => {
            const sh = setup()
            wait(sh, 4)
            video(sh, 102)
            expect(events(sh,'video stall recovered')).toEqual([expect.objectContaining({durationMs:4000})])
            expect(sh.rlvStatus.isStalled).toBe(false)

            sh.rlvStatus.rate = 1
            wait(sh, 5)
            expect(events(sh,'video stall recovery').at(-1).attempt).toBe(1)
        })

        test('a stall reported by the player is recovered as well', () => {
            const sh = setup()
            sh.onVideoStalled(100, 5000)
            wait(sh, 4)
            expect(nudges(sh)).toHaveLength(1)
        })

        test('a remote video with an almost empty buffer is not nudged', () => {
            const sh = setup('remote')
            sh.bufferedTime = 2
            wait(sh, 10)
            expect(nudges(sh)).toHaveLength(0)
        })

        test('a remote video with a healthy buffer is nudged', () => {
            const sh = setup('remote')
            sh.bufferedTime = 30
            wait(sh, 4)
            expect(nudges(sh)).toHaveLength(1)
        })

        test('a paused video is not nudged', () => {
            const sh = setup()
            sh.rlvStatus.isStalled = true
            sh.rlvStatus.tsStalled = Date.now()
            sh.pause()
            jest.advanceTimersByTime(10000)
            sh.checkStallRecovery()
            expect(nudges(sh)).toHaveLength(0)
        })

        test('no nudge while a forward is pending', () => {
            const sh = setup()
            sh.updateTime(600)
            sh.send.mockClear()
            wait(sh, 4)
            expect(nudges(sh)).toHaveLength(0)
        })

        test('a video which does not start again after a resume is restarted', () => {
            const sh = setup('remote')
            sh.bufferedTime = 0
            sh.pause()
            sh.rlvStatus.rate = 0
            sh.resume()
            wait(sh, 4)

            expect(nudges(sh)).toEqual([['time-update', 100]])
            expect(events(sh,'video stall recovery')[0]).toMatchObject({kind:'resume'})
        })

        test('a video which plays after a resume is left alone', () => {
            const sh = setup()
            sh.pause()
            sh.resume()
            for (let i=1;i<=6;i++) {
                video(sh, 100+i)
                wait(sh, 1)
            }
            expect(nudges(sh)).toHaveLength(0)
        })

        test('the first start of the video is no resume which needs a restart', () => {
            const sh = setup()
            delete sh.rlvStatus.tsProgress
            sh.rlvStatus.rate = 0
            sh.pause()
            sh.resume()
            wait(sh, 10)
            expect(nudges(sh)).toHaveLength(0)
        })
    })

    describe('a video which is paused on purpose',()=>{
        const route = createFromJson(routeData as unknown as RouteApiDetail)

        const setup = () => {
            const sh:any = new VideoSyncHelper(route,0,{loopMode:true, videoSource:'local'})
            sh.logEvent = jest.fn()
            sh.onUpdate = jest.fn()
            sh.observer = {emit:jest.fn()}
            sh.isPaused = false
            sh.bufferedTime = 5000
            sh.rlvStatus = { ...sh.rlvStatus, rate:0.45, speed:30, time:100, ts:Date.now(), tsProgress:Date.now()}
            sh.activityStatus = { ...sh.activityStatus, speed:5, ts:Date.now()}
            return sh
        }
        const events = (sh:any, message:string) => sh.logEvent.mock.calls.filter( c => c[0].message===message)
        let distance = 0
        const wait = (sh:any, seconds:number) => {
            for (let i=0;i<seconds;i++) {
                jest.advanceTimersByTime(1000)
                sh.onActivityUpdate(++distance, 5)
            }
        }

        beforeEach(()=>{ jest.useFakeTimers(); distance=0 })
        afterEach(()=>{ jest.useRealTimers() })

        test('is no stall, although the player still reports its last rate', () => {
            const sh = setup()
            sh.send('rate-update',0)
            wait(sh, 10)

            expect(events(sh,'video stalled')).toHaveLength(0)
            expect(events(sh,'video stall recovery')).toHaveLength(0)
        })

        test('is not restarted by a resume recovery', () => {
            const sh = setup()
            sh.pause()
            sh.resume()
            sh.send('rate-update',0)
            wait(sh, 10)

            expect(events(sh,'video stall recovery')).toHaveLength(0)
        })

        test('gets the full time to start again', () => {
            const sh = setup()
            sh.send('rate-update',0)
            wait(sh, 10)
            sh.send('rate-update',1)
            wait(sh, 1)

            expect(events(sh,'video stalled')).toHaveLength(0)
        })

        test('ends a stall', () => {
            const sh = setup()
            sh.rlvStatus.isStalled = true
            sh.send('rate-update',0)

            expect(sh.rlvStatus.isStalled).toBe(false)
        })

        test('a seek which lands a frame early is completed', () => {
            const sh = setup()
            sh.updateTime(600)
            sh.onVideoPlaybackUpdate(599.98, 1, {bufferedTime:5000})

            expect(sh.rlvStatus.timeRequested).toBeUndefined()
            expect(events(sh,'video forwarded')).toHaveLength(1)
        })
    })

    describe('app in background',()=>{
        const route = createFromJson(routeData as unknown as RouteApiDetail)

        const setup = () => {
            const sh:any = new VideoSyncHelper(route,0,{loopMode:false, videoSource:'remote'})
            sh.logEvent = jest.fn()
            sh.observer = {emit:jest.fn()}
            ride(sh, 100)
            for (let i=1;i<=10;i++) {
                jest.advanceTimersByTime(1000)
                play(sh, 100+i*8)
                ride(sh, 100+i*8)
            }
            sh.logEvent.mockClear()
            sh.observer.emit.mockClear()
            return sh
        }
        const ride = (sh:any, distance:number, speed=28.8) => sh.onActivityUpdate(distance, speed)
        const play = (sh:any, distance:number, bufferedTime=48) => sh.onVideoPlaybackUpdate(sh.getVideoTimeByPosition(distance), 1, {bufferedTime})
        const events = (sh:any, message:string) => sh.logEvent.mock.calls.filter( c => c[0].message===message)
        const seeks = (sh:any) => sh.observer.emit.mock.calls.filter( c => c[0]==='time-update').map( c => c[1])

        beforeEach(()=>{ jest.useFakeTimers() })
        afterEach(()=>{ jest.useRealTimers() })

        test('the video jumps to the rider with the first position after the return', () => {
            const sh = setup()
            sh.onBackground()
            jest.advanceTimersByTime(20000)
            sh.onForeground()

            play(sh, 180)               // the position of the rider is not known yet
            expect(seeks(sh)).toEqual([])

            ride(sh, 340)
            expect(seeks(sh)).toEqual([sh.getVideoTimeByPosition(340)])
        })

        test('the jump does not wait for the forward limit, the buffer or the connection', () => {
            const sh = setup()
            sh.rlvStatus.tsLastTimeRequest = Date.now()
            sh.remoteRateLimit.onWaiting()
            sh.bufferedTime = 0
            sh.onBackground()
            jest.advanceTimersByTime(40000)
            sh.onForeground()
            ride(sh, 500)

            expect(seeks(sh)).toHaveLength(1)
            expect(events(sh,'video forward suppressed')).toHaveLength(0)
        })

        test('is neither a stall nor a freeze, also if the ride continues to be updated', () => {
            const sh = setup()
            sh.onBackground()
            for (let i=1;i<=30;i++) {
                jest.advanceTimersByTime(1000)
                ride(sh, 180+i*8)
            }
            sh.onVideoWaiting(10, 1, 0, [])
            sh.onVideoStalled(10, 0)
            sh.onForeground()
            ride(sh, 430)

            for (const message of ['video stalled','video freeze','video stall recovery','video forward retry'])
                expect(events(sh,message)).toHaveLength(0)
            expect(sh.remoteRateLimit.isActive()).toBe(false)
            expect(seeks(sh)).toHaveLength(1)
        })

        test('no jump, if the rider is (almost) at the position of the video', () => {
            const sh = setup()
            sh.onBackground()
            jest.advanceTimersByTime(1000)
            sh.onForeground()
            ride(sh, 190)

            expect(seeks(sh)).toEqual([])
        })

        test('only the first position after the return leads to a jump', () => {
            const sh = setup()
            sh.onBackground()
            jest.advanceTimersByTime(1000)
            sh.onForeground()
            ride(sh, 185)
            ride(sh, 250)

            expect(seeks(sh)).toEqual([])
        })

        test('a player that does not continue after the return is detected', () => {
            const sh = setup()
            sh.onBackground()
            jest.advanceTimersByTime(20000)
            sh.onForeground()
            for (let i=1;i<=4;i++) {
                jest.advanceTimersByTime(1000)
                ride(sh, 180+i*2, 7.2)
            }

            expect(events(sh,'video stalled')).toHaveLength(1)
            expect(events(sh,'video stall recovery')).toHaveLength(1)
        })

        test('repeated notifications are ignored', () => {
            const sh = setup()
            sh.onForeground()
            sh.onBackground()
            sh.onBackground()
            sh.onForeground()
            sh.onForeground()

            expect(events(sh,'video in background')).toHaveLength(1)
            expect(events(sh,'video back in foreground')).toHaveLength(1)
        })

        test('a paused video stays paused', () => {
            const sh = setup()
            sh.pause()
            sh.onBackground()
            sh.onForeground()

            expect(sh.isPaused).toBe(true)
            expect(sh.freezeMonitor.timer).toBeUndefined()
        })

        test('a stopped video is left alone', () => {
            const sh = setup()
            sh.onBackground()
            sh.stop()
            sh.onForeground()

            expect(events(sh,'video back in foreground')).toHaveLength(0)
        })
    })

    describe('dead player',()=>{
        const route = createFromJson(routeData as unknown as RouteApiDetail)

        const setup = (videoSource:any='local') => {
            const sh:any = new VideoSyncHelper(route,0,{loopMode:true, videoSource})
            sh.logEvent = jest.fn()
            sh.send = jest.fn()
            sh.onUpdate = jest.fn()
            sh.isPaused = false
            sh.bufferedTime = 5000
            sh.rlvStatus = { ...sh.rlvStatus, rate:1, speed:30, time:100, ts:Date.now(), tsProgress:Date.now()}
            sh.activityStatus = { ...sh.activityStatus, speed:30, ts:Date.now()}
            sh.lastRateSent = 1
            return sh
        }
        const events = (sh:any, message:string) => sh.logEvent.mock.calls.filter( c => c[0].message===message).map( c=>c[0])
        const sent = (sh:any, key:string) => sh.send.mock.calls.filter( c => c[0]===key)
        let distance = 0
        const wait = (sh:any, seconds:number) => {
            for (let i=0;i<seconds;i++) {
                jest.advanceTimersByTime(1000)
                sh.onActivityUpdate(++distance, 30)
            }
        }
        // the recovery gives up, then the forward does not complete either
        const die = (sh:any) => {
            wait(sh, 10)
            sh.updateTime(600)
            wait(sh, 12)
        }

        beforeEach(()=>{ jest.useFakeTimers(); distance=0 })
        afterEach(()=>{ jest.useRealTimers() })

        test('the video is reloaded once, if the forward times out after a failed recovery', () => {
            const sh = setup()
            die(sh)

            expect(sent(sh,'reload')).toHaveLength(1)
            expect(events(sh,'video reload')).toEqual([expect.objectContaining({reason:'seek-timeout'})])
        })

        test('a reload is not reported as done on the position jump of a later seek', () => {
            const sh = setup()
            sh.playerState = {readyState:1}
            wait(sh, 10)
            const target = sh.send.mock.calls.find( c => c[0]==='reload')[1]

            sh.seek(target+20)
            sh.checkReloaded(target+20)
            expect(events(sh,'video reload done')).toHaveLength(0)

            sh.checkReloaded(target+21)
            expect(events(sh,'video reload done')).toHaveLength(1)
        })

        test('the video is reloaded right away, if the player has no data', () => {
            const sh = setup()
            sh.playerState = {readyState:1}
            wait(sh, 10)

            expect(events(sh,'video reload')).toEqual([expect.objectContaining({reason:'no-data'})])
        })

        test('no further recovery is tried while the player does not react', () => {
            const sh = setup()
            wait(sh, 40)

            expect(events(sh,'video stall recovery')).toHaveLength(2)
        })

        test('recovery is tried again after a confirmed forward, and reloads if it fails again', () => {
            const sh = setup()
            wait(sh, 10)
            sh.updateTime(600)
            sh.onVideoPlaybackUpdate(600, 1, {bufferedTime:5000, readyState:4})
            wait(sh, 10)

            expect(events(sh,'video stall recovery')).toHaveLength(4)
            expect(events(sh,'video reload')).toEqual([expect.objectContaining({reason:'recovery-failed'})])
        })

        test('the events tell if the window was hidden', () => {
            Object.defineProperty(globalThis, 'document', { value: { visibilityState:'hidden' }, configurable: true })
            try {
                const sh = setup()
                sh.freezeMonitor.start()
                wait(sh, 10)
                sh.updateTime(600)
                sh.onVideoPlaybackUpdate(600, 1, {bufferedTime:5000, readyState:4})
                wait(sh, 10)
                sh.freezeMonitor.finish()

                for (const message of ['video stalled', 'video freeze', 'video stall recovery', 'video stall recovery failed', 'video reload'])
                    expect(events(sh,message)[0]).toMatchObject({windowHidden:true})
            }
            finally {
                delete (globalThis as { document?: unknown }).document
            }
        })

        test('is not reloaded again within 2 minutes', () => {
            const sh = setup()
            sh.playerState = {readyState:1}
            wait(sh, 10)
            jest.advanceTimersByTime(20000)
            sh.failuresWithoutProgress = 1
            sh.requestReload('seek-timeout')

            expect(sent(sh,'reload')).toHaveLength(1)
        })

        test('a reload which works is reported', () => {
            const sh = setup()
            sh.playerState = {readyState:1}
            wait(sh, 10)
            const [, time] = sent(sh,'reload')[0]
            sh.onVideoPlaybackUpdate(time, 1, {bufferedTime:5000, readyState:4})
            jest.advanceTimersByTime(1000)
            sh.onVideoPlaybackUpdate(time+1.5, 1, {bufferedTime:5000, readyState:4})

            expect(events(sh,'video reload done')).toHaveLength(1)
        })

        test('a converted video is not reloaded', () => {
            const sh = setup('converted')
            sh.playerState = {readyState:1}
            die(sh)

            expect(sent(sh,'reload')).toHaveLength(0)
        })
    })

    describe('onPlaybackError',()=>{
        const route = createFromJson(routeData as unknown as RouteApiDetail)
        const DECODE = {code:3}
        const NETWORK = {code:2}

        const setup = (videoSource:any='local') => {
            const sh:any = new VideoSyncHelper(route,0,{loopMode:true, videoSource})
            sh.logEvent = jest.fn()
            sh.send = jest.fn()
            sh.onUpdate = jest.fn()
            sh.isPaused = false
            sh.bufferedTime = 5000
            sh.rlvStatus = { ...sh.rlvStatus, rate:1, speed:30, time:100, ts:Date.now(), tsProgress:Date.now()}
            sh.lastRateSent = 1
            sh.getRiderVideoTime = () => riderTime
            return sh
        }
        const events = (sh:any, message:string) => sh.logEvent.mock.calls.filter( c => c[0].message===message).map( c=>c[0])
        const reloads = (sh:any) => sh.send.mock.calls.filter( c => c[0]==='reload').map( c=>c[1])
        let riderTime = 100
        const wait = (sh:any, seconds:number) => {
            for (let i=0;i<seconds;i++) {
                jest.advanceTimersByTime(1000)
                sh.onActivityUpdate(i+1, 30)
            }
        }

        beforeEach(()=>{ jest.useFakeTimers(); riderTime = 100 })
        afterEach(()=>{ jest.useRealTimers() })

        test('the video is loaded again at once, and continues behind the damaged part', () => {
            const sh = setup()
            sh.onPlaybackError(DECODE)

            expect(reloads(sh)).toEqual([105])
            expect(events(sh,'video reload')).toEqual([expect.objectContaining({reason:'player-error'})])
        })

        test('continues at the rider, who is already further', () => {
            const sh = setup()
            riderTime = 130
            sh.onPlaybackError(DECODE)

            expect(reloads(sh)).toEqual([130])
        })

        test('nothing is skipped if the video itself is not damaged', () => {
            const sh = setup('remote')
            sh.onPlaybackError(NETWORK)

            expect(reloads(sh)).toEqual([100])
        })

        test('a repeated error is retried later and skips more, 3 times at most', () => {
            const sh = setup()
            sh.onPlaybackError(DECODE)
            sh.onPlaybackError(DECODE)
            expect(reloads(sh)).toEqual([105])
            wait(sh, 6)
            expect(reloads(sh)).toEqual([105, 110])

            sh.onPlaybackError(DECODE)
            wait(sh, 10)
            expect(reloads(sh)).toHaveLength(2)
            wait(sh, 6)
            expect(reloads(sh)).toEqual([105, 110, 115])

            sh.onPlaybackError(DECODE)
            wait(sh, 60)
            expect(reloads(sh)).toHaveLength(3)
        })

        test('an error long after the last one is handled at once again', () => {
            const sh = setup()
            sh.onPlaybackError(DECODE)
            jest.advanceTimersByTime(130000)
            sh.rlvStatus.time = riderTime = 230
            sh.onPlaybackError(DECODE)

            expect(reloads(sh)).toEqual([105, 235])
        })

        test('no recovery is tried while the reload is pending', () => {
            const sh = setup()
            sh.onPlaybackError(DECODE)
            delete sh.rlvStatus.timeRequested
            sh.onPlaybackError(DECODE)
            wait(sh, 4)

            expect(events(sh,'video stall recovery')).toHaveLength(0)
        })

        test('during a pause the video is loaded again as soon as the ride continues', () => {
            const sh = setup()
            sh.pause()
            sh.onPlaybackError(DECODE)
            expect(reloads(sh)).toHaveLength(0)

            sh.resume()
            wait(sh, 1)
            expect(reloads(sh)).toHaveLength(1)
        })

        test('a converted or a stopped video is not loaded again', () => {
            const converted = setup('converted')
            converted.onPlaybackError(DECODE)
            expect(reloads(converted)).toHaveLength(0)

            const stopped = setup()
            stopped.stop()
            stopped.onPlaybackError(DECODE)
            expect(reloads(stopped)).toHaveLength(0)
        })
    })
})
