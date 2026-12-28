import { getBindings } from '../../api'
import { AppChannel } from '../../api/appInfo'
import { getDownloadFolder } from './folder'

describe('getDownloadFolder', () => {
    const originalAppInfo = getBindings().appInfo
    const originalDownloadManager = getBindings().downloadManager

    afterEach(() => {
        getBindings().appInfo = originalAppInfo
        getBindings().downloadManager = originalDownloadManager
    })

    test.each<AppChannel>(['mobile', 'tv'])('%s: the fixed folder of the app', (channel) => {
        getBindings().appInfo = { getChannel: () => channel } as any
        getBindings().downloadManager = { getVideoDir: () => '/app/videos' } as any

        expect(getDownloadFolder()).toBe('/app/videos')
    })
})
