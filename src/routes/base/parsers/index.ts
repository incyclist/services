export  * from './kwt'

import { FileInfo } from '../../../api'
import { ParserFactory } from './factory'
import { GPXParser } from './gpx'
import { IncyclistXMLParser } from './incyclist'
import { KWTParser } from './kwt'
import { MultipleXMLParser } from './multixml'
import { RouteApiDetail } from '../api/types'
import { BikeLabParser } from './bikelab'
import { EPMParser } from './epm'
import { TacxParser } from './tacx/TacxParser'

import type { ParseResult } from './types'
import { fixIncorrectFileInfo } from './utils'
import { RouteImportError } from '../../library/errors'

export const useParsers = () => {

    // lazy init of parsers
    const parsers = ParserFactory.getInstance()
    if (!parsers.isInitialized()) {
        parsers.add( new MultipleXMLParser([KWTParser,IncyclistXMLParser,BikeLabParser]) )
        parsers.add( new GPXParser() )
        parsers.add( new EPMParser() )
        parsers.add( new TacxParser() )
        parsers.setInitialized(true)
    }
    return parsers;
}


export class RouteParser {
    /** Why none of the parsers of the file's extension accepted it */
    protected static buildError(results: Array<PromiseSettledResult<unknown>>): Error {
        const failed = results.find( r=> r.status==='rejected')
        // every parser could read the file, none of them knows its content
        if (!failed)
            return new RouteImportError('Not a route file', 'UNSUPPORTED')

        const {reason} = failed
        const text:string = reason.message??reason?.toString()

        // the XML parser's wording for a file that does not even start like XML
        if (text?.includes('Non-whitespace before first tag'))
            return new RouteImportError('Not a valid route file', 'PARSE_FAILED')

        return new Error('Could not parse file: \n '+ text?.replace('Error:',''))
    }

    static async parse (info:FileInfo) : Promise<ParseResult<RouteApiDetail>> {

        fixIncorrectFileInfo(info)

        // macOS writes a hidden "._<name>" file next to a file on drives that cannot hold its metadata
        if (info.base?.startsWith('._'))
            throw new RouteImportError('macOS metadata file, not a route', 'UNSUPPORTED')

        const parsers = useParsers();
        
        const formatParsers = parsers.suppertsExtension(info.ext)
        const promises = []
        formatParsers.forEach ( p => {
            const check = async()=> {
                const data = await p.getData(info)
               
                if (p.supportsContent(data))
                    return { parser:p, data}
            }
            promises.push( check())
        })

        const res = await Promise.allSettled(promises) 
        const matching = res.map( promise => promise.status==='fulfilled' ? promise.value:undefined).find(p=>p!==undefined)

        if (matching) {
            const res = await matching.parser.import(info,matching.data)
            return res
        }
        
        throw RouteParser.buildError(res)
        
        
    }
    
}
