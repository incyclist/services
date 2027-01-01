import axios, { AxiosInstance } from 'axios'
import { Injectable } from '../base/decorators'
import { IncyclistService } from '../base/service'
import { scrubTokens } from '../utils/scrub'

const TIMEOUT = 3000        // ms

/**
 * Provides information about a file on a video server
 *
 * @class
 * @noInheritDoc
 */
export class RemoteFileInfo extends IncyclistService {

    constructor() {
        super('RemoteFileInfo')
    }

    /**
     * Asks the server for the size of a file, without downloading any of it. Never rejects.
     *
     * @param url address of the file
     * @returns size in bytes, undefined if the server does not tell
     */
    async getSize(url: string): Promise<number | undefined> {
        try {
            const res = await this.getApi().head(url, { timeout: TIMEOUT })
            const size = Number(res.headers?.['content-length'])
            return size > 0 ? size : undefined
        }
        catch (err) {
            this.logEvent({ message: 'could not get size of video', error: scrubTokens(err.message) })
        }
    }

    /* istanbul ignore next */
    @Injectable
    protected getApi(): AxiosInstance {
        // not the client of the Incyclist apis: the video might be on any server, which must not get the uuid or api key
        return axios
    }
}
