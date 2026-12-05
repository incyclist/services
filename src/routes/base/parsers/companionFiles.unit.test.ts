import { FileInfo, getBindings } from '../../../api'
import { EPMParser } from './epm'
import { TacxParser } from './tacx/TacxParser'

const DIR = 'content://provider/tree/primary%3AVideos/document/primary%3AVideos'

/** A file as the library scan describes it on Android: encoded uri, decoded base name */
const androidFile = (base: string): FileInfo => {
    const uri = `${DIR}%2F${encodeURIComponent(base)}`
    const dot = base.lastIndexOf('.')
    return {
        type: 'file', filename: uri, url: uri, dir: DIR, delimiter: '%2F',
        base, name: base.slice(0, dot), ext: base.slice(dot + 1).toLowerCase()
    }
}

const plainFile = (dir: string, base: string): FileInfo => {
    const dot = base.lastIndexOf('.')
    return {
        type: 'file', filename: `${dir}/${base}`, url: undefined, dir, delimiter: '/',
        base, name: base.slice(0, dot), ext: base.slice(dot + 1).toLowerCase()
    }
}

class TestEPMParser extends EPMParser {
    loadCompanion(fileInfo: FileInfo) { return this.loadEpp({ fileInfo } as any) }
}

class TestTacxParser extends TacxParser {
    context(file: FileInfo) { return this.buildContext(file) }
    async videoUrl(pgmfFile: FileInfo, videoFile: string) {
        const data: any = {}
        await this.buildVideoFileInfo({ pgmfFile, rlvData: { rlvInfo: { videoFile } } } as any, data)
        return data.videoUrl
    }
}

describe('companion files of a route', () => {

    describe('EPM: the EPP file', () => {
        const open = jest.fn()

        beforeEach(() => {
            open.mockReset().mockResolvedValue({ data: Buffer.from('') })
            getBindings().loader = { open }
        })

        test.each([
            'skyrunners-hausrunde',
            'skyrunners hausrunde',
            'Grüße, Tour [1] & #2'
        ])('Android uri of "%s"', async (name) => {
            await new TestEPMParser().loadCompanion(androidFile(`${name}.epm`))

            const file = open.mock.calls[0][0]
            expect(file.filename).toBe(androidFile(`${name}.epp`).filename)
            expect(file.url).toBe(androidFile(`${name}.epp`).url)
            expect(file.base).toBe(`${name}.epp`)
        })

        test('upper case extension keeps its case', async () => {
            await new TestEPMParser().loadCompanion(plainFile('/routes', 'TOUR.EPM'))

            expect(open.mock.calls[0][0].filename).toBe('/routes/TOUR.EPP')
        })

        test('folder named like the route file', async () => {
            await new TestEPMParser().loadCompanion(plainFile('/routes/tour.epm', 'tour.epm'))

            expect(open.mock.calls[0][0].filename).toBe('/routes/tour.epm/tour.epp')
        })
    })

    describe('Tacx: the RLV/PGMF pair', () => {

        test.each([
            ['rlv', 'pgmf', 'pgmfFile'],
            ['pgmf', 'rlv', 'rlvFile']
        ])('Android uri with spaces: %s finds %s', (from, to, key) => {
            const context = new TestTacxParser().context(androidFile(`IT Hausrunde.${from}`))

            expect(context[key].filename).toBe(androidFile(`IT Hausrunde.${to}`).filename)
            expect(context[key].url).toBe(androidFile(`IT Hausrunde.${to}`).url)
        })

        test('upper case extension keeps its case', () => {
            const file = { ...plainFile('/routes', 'TOUR.RLV'), ext: 'rlv' }

            expect(new TestTacxParser().context(file).pgmfFile.filename).toBe('/routes/TOUR.PGMF')
        })

        describe('video url on mobile', () => {
            beforeEach(() => {
                getBindings().appInfo = { getChannel: () => 'mobile' } as any
                getBindings().path = { parse: (p: string) => ({ base: p, name: p.split('.')[0], ext: '.avi' }) } as any
            })

            afterEach(() => {
                delete getBindings().appInfo
                delete getBindings().path
            })

            test('Android uri', async () => {
                const url = await new TestTacxParser().videoUrl(androidFile('IT Hausrunde.pgmf'), 'IT Video.avi')

                expect(url).toBe(androidFile('IT Video.avi').filename)
            })

            test('iOS file url stays decoded', async () => {
                const pgmf = plainFile('file:///routes', 'IT Hausrunde.pgmf')
                const url = await new TestTacxParser().videoUrl(pgmf, 'IT Video.avi')

                expect(url).toBe('file:///routes/IT Video.avi')
            })
        })
    })
})
