import axios, { AxiosInstance, AxiosProgressEvent } from 'axios'
import { Injectable } from '../base/decorators'
import { TimeAwareService } from '../clock/base'
import { scrubTokens } from '../utils/scrub'
import { ConnectionMeasurement } from './types'

const MAX_BYTES = 5_000_000
const MAX_DURATION = 3000       // ms
const MIN_SPAN = 500            // ms - with less time between the first and the last report, the time to connect is included

type Sample = { ts: number, bytes: number }
type Download = { tsStart: number, samples: Sample[], status?: number, fileSize?: number }

/**
 * Measures how fast the connection to a video server is, by downloading the first part of the video.
 *
 * This has to be done before the player starts to load the video: both would share the connection. While the video
 * plays the speed can't be measured, as a player with a full buffer only downloads as much as it plays.
 *
 * @class
 * @noInheritDoc
 */
export class ConnectionSpeedMeter extends TimeAwareService {

    protected controller: AbortController | undefined

    constructor() {
        super('ConnectionSpeed')
    }

    /**
     * Downloads the first part of a video. Takes 3s at most and never rejects.
     *
     * @param url address of the video
     * @returns the measured speed and what the server told about the file
     */
    async measure(url: string): Promise<ConnectionMeasurement> {
        const controller = new AbortController()
        this.controller = controller

        const download: Download = { tsStart: this.now(), samples: [] }
        const timeout = setTimeout(() => controller.abort(), MAX_DURATION)
        let error: string | undefined

        try {
            const res = await this.getApi().get(url, {
                // no-cache: a part that was loaded for an earlier ride must not be taken from the cache
                headers: { Range: `bytes=0-${MAX_BYTES - 1}`, 'Cache-Control': 'no-cache' },
                responseType: 'arraybuffer',
                signal: controller.signal,
                onDownloadProgress: (event) => this.onProgress(download, event, controller)
            })
            this.addSample(download, res.data?.byteLength)
            this.addServerInfo(download, res.status, res.headers?.['content-range'] as string, res.headers?.['content-length'] as string)
        }
        catch (err) {
            // the download is stopped on purpose, once there is enough data or time is up
            if (!controller.signal.aborted)
                error = scrubTokens(err.message)
        }
        finally {
            clearTimeout(timeout)
        }

        return this.getResult(download, error)
    }

    /**
     * Asks the server for the size of a video, without downloading any of it. Never rejects.
     *
     * @param url address of the video
     * @returns size in bytes, undefined if the server does not tell
     */
    async getFileSize(url: string): Promise<number | undefined> {
        try {
            const res = await this.getApi().head(url, { timeout: MAX_DURATION })
            const size = Number(res.headers?.['content-length'])
            return size > 0 ? size : undefined
        }
        catch (err) {
            this.logEvent({ message: 'could not get size of video', error: scrubTokens(err.message) })
        }
    }

    /** Stops a measurement that is still running */
    stop(): void {
        this.controller?.abort()
        delete this.controller
    }

    protected onProgress(download: Download, event: AxiosProgressEvent, controller: AbortController): void {
        this.addSample(download, event.loaded)

        // a slow download gets stopped, i.e. there will be no response to read this from
        const request = event.event?.target
        if (download.fileSize === undefined && typeof request?.getResponseHeader === 'function')
            this.addServerInfo(download, request.status, request.getResponseHeader('content-range'), request.getResponseHeader('content-length'))

        // the server ignored the requested range and sends the complete file
        if (event.loaded > MAX_BYTES)
            controller.abort()
    }

    protected addSample(download: Download, bytes: number | undefined): void {
        if (bytes > (download.samples.at(-1)?.bytes ?? 0))
            download.samples.push({ ts: this.now(), bytes })
    }

    protected addServerInfo(download: Download, status: number, contentRange?: string, contentLength?: string): void {
        download.status = status

        const size = Number(status === 206 ? contentRange?.split('/').at(-1) : contentLength)
        if (size > 0)
            download.fileSize = size
    }

    protected getResult({ tsStart, samples, status, fileSize }: Download, error?: string): ConnectionMeasurement {
        const last = samples.at(-1)
        if (!last)
            return { bytes: 0, status, fileSize, error: error ?? 'no data received' }

        const first = last.ts - samples[0].ts >= MIN_SPAN ? samples[0] : { ts: tsStart, bytes: 0 }
        const ms = last.ts - first.ts
        const speed = ms > 0 ? (last.bytes - first.bytes) * 8 / ms / 1000 : undefined
        return { speed, bytes: last.bytes, durationMs: Math.round(last.ts - tsStart), status, fileSize, error }
    }

    /* istanbul ignore next */
    @Injectable
    protected getApi(): AxiosInstance {
        // not the client of the Incyclist apis: the video might be on any server, which must not get the uuid or api key
        return axios
    }
}
