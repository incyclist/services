import { describeWorldError } from './errors'

describe('describeWorldError', () => {
    test('missing files and unreadable files are told apart', () => {
        expect(describeWorldError('load-failed', "ENOENT: no such file or directory, open '/x/world.json'")).toMatch(/not found/)
        expect(describeWorldError('load-failed', 'EACCES')).toMatch(/could not be read/)
    })

    test('no technical wording for the rider', () => {
        for (const code of ['format', 'format-version', 'hash-mismatch', 'load-failed', 'chunk-failed', 'out-of-coverage', 'no-webgl2', 'context-lost', 'start-timeout', 'unknown'])
            expect(describeWorldError(code, 'ENOENT x')).not.toMatch(/ENOENT|WebGL|json|chunk|hash|\(/i)
    })
})
