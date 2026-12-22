import { describeWorldError } from './errors'

const CODES = ['format', 'format-version', 'hash-mismatch', 'load-failed', 'chunk-failed', 'out-of-coverage', 'no-webgl2', 'context-lost', 'renderer-error', 'start-timeout', 'unknown']

describe('describeWorldError', () => {
    test('missing files and unreadable files are told apart', () => {
        expect(describeWorldError('load-failed', "ENOENT: no such file or directory, open '/x/world.json'")).toMatch(/could not be found/)
        expect(describeWorldError('load-failed', 'EACCES')).toMatch(/damaged/)
    })

    test('start reasons follow the table', () => {
        expect(describeWorldError('format-version')).toBe('This 3D world needs a newer Incyclist version.')
        expect(describeWorldError('hash-mismatch')).toMatch(/damaged/)
        expect(describeWorldError('no-webgl2')).toBe('Your computer cannot show 3D worlds.')
        expect(describeWorldError('start-timeout')).toMatch(/took too long.*try again/i)
    })

    test('a streamed world that cannot be loaded is a connection problem', () => {
        expect(describeWorldError('chunk-failed', '', 'start', true)).toMatch(/internet connection/)
        expect(describeWorldError('chunk-failed', '', 'start', false)).toMatch(/damaged/)
    })

    test('reasons for a ride that has to end say that the ride was saved', () => {
        expect(describeWorldError('chunk-failed', '', 'ride')).toMatch(/cannot be loaded any further.*saved/)
        expect(describeWorldError('context-lost', '', 'ride')).toMatch(/stopped showing.*saved/)
    })

    test('no technical wording for the rider', () => {
        for (const phase of ['start', 'ride'] as const)
            for (const code of CODES)
                expect(describeWorldError(code, 'ENOENT x', phase)).not.toMatch(/ENOENT|WebGL|json|chunk|hash|\(/i)
    })
})
