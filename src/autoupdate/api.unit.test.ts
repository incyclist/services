import { IncyclistUpdatesApi } from "./api"
import fs from 'fs'

describe( 'IncyclistUpdatesApi',()=>{

    describe('getLatestAppVersion',()=>{

        let api:IncyclistUpdatesApi, a
        let mockServerResult, mockServerError

        beforeEach( ()=>{
            
            a = api = new IncyclistUpdatesApi()
            a._get = jest.fn( async ()=> {
                if (mockServerError) throw mockServerError
                return {data:mockServerResult}
            })
            a.getBaseUrl = jest.fn().mockReturnValue('https://incyclist.com')
        })

        afterEach( ()=> {
            a.reset()
            mockServerError  = undefined
            mockServerResult = undefined
        })



        test('mac - valid response',async ()=>{
            mockServerResult = {version:'1.0.0', path:'incyclist.dmg'}

            const res = await api.getLatestAppVersion('darwin')
            expect(res).toMatchObject({
                version:'1.0.0', 
                path:'incyclist.dmg',
                downloadUrl: 'https://incyclist.com/download/app/latest/mac/incyclist.dmg',
                url: 'https://incyclist.com'
            })
        })
        test.each([
            ['x64','x64'],
            ['arm64','arm64'],
        ])('mac - macOS 11 on %s gets the legacy build',async (arch,dir)=>{
            mockServerResult = {version:'1.0.0', path:'incyclist.dmg'}

            const res = await api.getLatestAppVersion('darwin',{release:'20.6.0',arch})

            expect(a._get).toHaveBeenCalledWith(`/download/app/macos11/darwin/${dir}/latest-mac`)
            expect(res?.downloadUrl).toBe(`https://incyclist.com/download/app/macos11/darwin/${dir}/incyclist.dmg`)
        })

        test.each(['19.6.0','21.6.0','25.0.0'])('mac - Darwin %s gets the regular build',async (release)=>{
            mockServerResult = {version:'1.0.0', path:'incyclist.dmg'}

            await api.getLatestAppVersion('darwin',{release,arch:'x64'})

            expect(a._get).toHaveBeenCalledWith('/download/app/latest/mac/latest-mac')
        })

        test('mac - error response',async ()=>{
            mockServerError = new Error('some error')

            const res = await api.getLatestAppVersion('darwin')
            expect(res).toBeUndefined()
        })


        test('linux - valid response',async ()=>{
            
            mockServerResult = fs.readFileSync('./__tests__/data/autoupdate/latest-linux.yml',{ encoding: 'utf8', flag: 'r' })

            const res = await api.getLatestAppVersion('linux')

            expect(res).toMatchObject({
                version:'0.9.9', 
                path:'Incyclist-0.9.9.AppImage',
                downloadUrl: 'https://incyclist.com/download/app/latest/linux/x64/Incyclist-0.9.9.AppImage',
                url: 'https://incyclist.com'
            })
        })
        test('linux - error response',async ()=>{
            mockServerError = new Error('some error')

            const res = await api.getLatestAppVersion('linux')
            expect(res).toBeUndefined()
        })

        test('windows - valid response',async ()=>{
            
            mockServerResult = fs.readFileSync('./__tests__/data/autoupdate/RELEASES',{ encoding: 'utf8', flag: 'r' })

            const res = await api.getLatestAppVersion('win32')
            expect(res).toMatchObject({
                version:'0.9.9', 
                path:'incyclist-0.9.9-setup.exe',
                downloadUrl: 'https://incyclist.com/download/app/latest/win64/incyclist-0.9.9-setup.exe',
                url: 'https://incyclist.com'
            })
        })
        test('windows - error response',async ()=>{
            mockServerError = new Error('some error')

            const res = await api.getLatestAppVersion('win32')
            expect(res).toBeUndefined()
        })

        test('windows - last line has no -full.nupkg version segment -> version is undefined, no hang',async ()=>{
            // FIXES_BACKLOG #64 (typescript:S8786): the old regex (/.* incyclist-(.*)-full.nupkg/)
            // had two adjacent unbounded wildcard groups - a catastrophic-backtracking shape.
            // A feed line that never reaches "-full.nupkg" is exactly the kind of input that
            // would previously make the engine backtrack extensively. It must still resolve
            // quickly and simply fail to extract a version.
            mockServerResult = '08E38ACE91E5F22678CAEA107D63C87403A36358 incyclist-0.9.6-delta.nupkg 104184594'

            const start = Date.now()
            const res = await api.getLatestAppVersion('win32')
            const elapsed = Date.now()-start

            expect(res.version).toBeUndefined()
            expect(elapsed).toBeLessThan(1000)
        })


        test('unknown platform',async ()=>{

            mockServerResult = {version:'1.0.0', path:'incyclist.dmg'}
            const res = await api.getLatestAppVersion('some other platform')

            expect(res).toBeUndefined()
        })

        describe('timeout handling',()=>{

            test.each([
                ['mac','darwin'],
                ['linux','linux'],
                ['windows','win32'],
            ])('%s - timeout error is not logged as error',async (_name,platform)=>{
                mockServerError = Object.assign( new Error('timeout of 5000ms exceeded'), {code:'ECONNABORTED'})
                const logErrorSpy = jest.spyOn(a,'logError')

                const res = await api.getLatestAppVersion(platform)

                expect(res).toBeUndefined()
                expect(logErrorSpy).not.toHaveBeenCalled()
            })

            test('a real error is still logged',async ()=>{
                mockServerError = new Error('some error')
                const logErrorSpy = jest.spyOn(a,'logError')

                await api.getLatestAppVersion('darwin')

                expect(logErrorSpy).toHaveBeenCalled()
            })

            test('Network Error is still filtered (existing behaviour)',async ()=>{
                mockServerError = new Error('Network Error')
                const logErrorSpy = jest.spyOn(a,'logError')

                await api.getLatestAppVersion('darwin')

                expect(logErrorSpy).not.toHaveBeenCalled()
            })

        })

    } )

    describe('_get',()=>{

        let api:IncyclistUpdatesApi, a

        beforeEach( ()=>{
            a = api = new IncyclistUpdatesApi()
            a.getBaseUrl = jest.fn().mockReturnValue('https://updates.incyclist.com')
        })

        afterEach( ()=> {
            a.reset()
        })

        test('issues the request with an explicit timeout',async ()=>{
            const get = jest.fn().mockResolvedValue({data:{}})
            a.getApi = jest.fn().mockReturnValue({get})

            await a._get('/some/path')

            expect(get).toHaveBeenCalledWith(
                'https://updates.incyclist.com/some/path',
                expect.objectContaining({timeout: expect.any(Number)})
            )
            const [,config] = get.mock.calls[0]
            expect(config.timeout).toBeGreaterThan(0)
        })

        test('caller-supplied config is preserved and can override the timeout',async ()=>{
            const get = jest.fn().mockResolvedValue({data:{}})
            a.getApi = jest.fn().mockReturnValue({get})

            await a._get('/some/path', {timeout: 123, responseType:'text'})

            expect(get).toHaveBeenCalledWith(
                'https://updates.incyclist.com/some/path',
                expect.objectContaining({timeout: 123, responseType:'text'})
            )
        })

    })
})
