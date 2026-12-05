import { getBindings } from '../../../api'
import { RouteParser } from '.'
import { IncyclistXMLParser } from './incyclist'

const parse = async (content: string, base = 'route.xml') => {
    getBindings().loader = { open: jest.fn().mockResolvedValue({ data: content }) }
    const [name, ext] = [base.slice(0, base.lastIndexOf('.')), base.slice(base.lastIndexOf('.') + 1)]
    return RouteParser.parse({ type: 'file', filename: `/routes/${base}`, url: undefined, base, name, ext, dir: '/routes', delimiter: '/' })
}

describe('route files that cannot be imported', () => {

    test.each([
        ['an XML file that is no route', '<configuration><a/></configuration>', 'route.xml', 'Not a route file', 'UNSUPPORTED'],
        ['a GPX file named .xml', '<?xml version="1.0"?><gpx><trk/></gpx>', 'tour.gpx.xml', 'This is a GPX file. Rename it to .gpx', 'UNSUPPORTED'],
        ['a macOS metadata file', '\x00\x05\x16\x07', '._tour.xml', 'macOS metadata file, not a route', 'UNSUPPORTED'],
        ['a macOS metadata GPX file', '\x00\x05\x16\x07', '._tour.gpx', 'macOS metadata file, not a route', 'UNSUPPORTED'],
        ['content that is not XML', '{"a":1}', 'route.xml', 'Not a valid route file', 'PARSE_FAILED'],
        ['an EPM file that is not XML', 'MZ binary', 'route.epm', 'Not a valid route file', 'PARSE_FAILED'],
        ['an EPM file with other XML', '<other/>', 'route.epm', 'Not a route file', 'UNSUPPORTED']
    ])('%s', async (_title, content, base, message, code) => {
        await expect(parse(content, base)).rejects.toMatchObject({ message, code })
    })

    test('a broken XML file keeps the position of the error', async () => {
        await expect(parse('<gpx-import><a></gpx-import>')).rejects.toThrow(/Line: 0/)
    })
})

describe('cuts of an Incyclist XML route', () => {

    class TestParser extends IncyclistXMLParser {
        cut(data: any, route: any) { this.processCuts(data, route) }
        get log() { return this.logger }
    }

    const createRoute = () => ({
        title: 'ride',
        points: [{ routeDistance: 0, distance: 0 }, { routeDistance: 50, distance: 50 }],
        video: { mappings: [{ time: 0, distance: 0, videoSpeed: 20 }, { time: 10, distance: 50, videoSpeed: 20 }] }
    })

    test.each([
        ['no video mapping at its time', { time: '00:00:07' }, 'no video mapping at cut time'],
        ['its time at the first video mapping', { time: '00:00:00' }, 'no video mapping before cut'],
        ['no time', {}, 'cut without time']
    ])('a cut with %s is skipped and logged', (_title, cut, reason) => {
        const parser = new TestParser()
        const logEvent = jest.spyOn(parser.log, 'logEvent')
        const route: any = createRoute()

        parser.cut({ cuts: [cut] }, route)

        expect(logEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'route cut skipped', route: 'ride', reason }))
        expect(route.points).toEqual(createRoute().points)
        expect(route.video.mappings).toEqual(createRoute().video.mappings)
        expect(route.distance).toBe(50)
    })
})
