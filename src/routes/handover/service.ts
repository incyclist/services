import { getBindings } from '../../api'
import { JsonRepository } from '../../api/repository/json'
import type { FileInfo } from '../../api/repository/types'
import { Injectable, Singleton } from '../../base/decorators'
import { TimeAwareService } from '../../clock/base'
import { useRideDisplay } from '../../ride/display/service'
import { isNetworkPath, isWindows } from '../../utils/fileurl'
import { JSONObject, parseXml } from '../../utils/xml'
import { getUtf8Data } from '../base/parsers/utils'
import { Route } from '../base/model/route'
import { RouteImportError } from '../library/errors'
import { useRouteLibraryScanner } from '../library/service'
import { useRoutesDbLoader } from '../list/loaders/db'
import { useRouteList } from '../list/service'
import type { HandoverAppInfo, HandoverErrorCode, HandoverReceipt, HandoverRequest } from './types'

const VERSION = 1
const FOLDER = 'video-studio'
const CHECK_INTERVAL = 5_000
/** a network path that is gone can block for many seconds */
const FOLDER_RETRY_INTERVAL = 60_000
/** a route must not open long after the user has asked for it */
const MAX_OPEN_AGE = 5 * 60_000
const MAX_RECEIPT_AGE = 30 * 24 * 3_600_000
const MAX_REQUEST_SIZE = 64 * 1024
const MAX_XML_SIZE = 20 * 1024 * 1024
const REQUEST_FILE = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.json$/i
/** the formats that Video Studio writes, `kwt`: a route without positions */
const ROUTE_FORMATS = new Set(['gpx-import', 'kwt'])

/** A request that cannot be processed, `waiting`: it is worth trying again */
class HandoverError extends Error {
    constructor(readonly code: HandoverErrorCode, message?: string, readonly waiting = false) {
        super(message ?? code)
    }
}

/**
 * Takes over routes from Incyclist Video Studio on the same computer.
 *
 * Video Studio puts small requests into a folder of the app directory ("import this route file", "show this route").
 * The route stays where it is, it is imported in the same way as if the user had chosen its file. The answer is written
 * to a second folder. As requests are files, they also work if Incyclist is started later.
 *
 * A request can do very little: it cannot delete, start a ride or open a URL, and it never replaces a route that does not
 * come from a local file.
 */
@Singleton
export class RouteHandoverService extends TimeAwareService {

    protected baseDir: string | undefined
    protected timer: ReturnType<typeof setInterval> | undefined
    protected current: Promise<void> | undefined
    /** requests that were answered with `waiting`, the answer is written once per reason */
    protected waiting = new Map<string, {reason: HandoverErrorCode, ts: number}>()
    /** final answers that could not be stored yet: the request must not be processed again */
    protected unsent = new Map<string, HandoverReceipt>()

    constructor() {
        super('RouteHandover')
    }

    /**
     * Announces to Video Studio that this version can take over routes, and starts to look for requests.
     * Has to be called after the routes were loaded. Does nothing if the app does not support it. Never throws.
     */
    async init(): Promise<void> {
        try {
            const appInfo = this.getBindings().appInfo
            if (this.timer || appInfo?.getChannel() !== 'desktop' || !appInfo.getAppDir())
                return

            // writing the list of routes while it is incomplete would remove the other routes
            if (!this.getRoutesDb().isListVerified()) {
                this.logEvent({message:'studio handover not started', reason:'route list not loaded'})
                return
            }

            const {fs, path} = this.getBindings()
            const baseDir = path.join(appInfo.getAppDir(), FOLDER)
            for (const dir of [baseDir, path.join(baseDir, 'requests'), path.join(baseDir, 'receipts')])
                await fs.ensureDir(dir) // NOSONAR - the parent has to exist first

            // older versions of the app cannot list a folder
            if (!Array.isArray(await fs.readdir?.(path.join(baseDir, 'requests'))))
                return

            this.baseDir = baseDir
            await this.removeOldReceipts()
            await this.writeJson(path.join(baseDir, 'app.json'), await this.buildAppInfo())

            this.timer = setInterval(() => { void this.check() }, CHECK_INTERVAL)
            await this.check({focus:true})
        }
        catch(err) {
            this.logError(err as Error, 'init')
        }
    }

    /** Stops looking for requests */
    stop(): void {
        clearInterval(this.timer)
        this.timer = undefined
    }

    /**
     * Processes the open requests. Never throws.
     *
     * @param props.focus the user has just opened Incyclist: folders that were not reachable are tried again
     */
    check(props?: {focus?: boolean}): Promise<void> {
        if (!this.baseDir)
            return Promise.resolve()

        this.current ??= this.processRequests(props?.focus ?? false)
            .catch(err => { this.logError(err, 'check') })
            .finally(() => { this.current = undefined })
        return this.current
    }

    protected async buildAppInfo(): Promise<HandoverAppInfo> {
        const {appInfo, fs, path} = this.getBindings()
        const launch = appInfo.getLaunchPath?.()

        return {
            versions: [VERSION],
            appVersion: appInfo.getAppVersion(),
            uiVersion: appInfo.getUIVersion(),
            startedAt: new Date().toISOString(),
            routes: path.join(this.getRoutesRepo().getPath(), 'db.json'),
            networkPaths: true,
            ...(launch && await fs.existsFile(launch) ? {launch} : {})
        }
    }

    protected async processRequests(focus: boolean): Promise<void> {
        const ids = await this.listRequests()

        for (const id of this.waiting.keys()) {
            if (!ids.includes(id))
                this.waiting.delete(id)
        }

        const requests: HandoverRequest[] = []
        for (const id of ids) {
            const receipt = this.unsent.get(id)
            if (receipt) {
                await this.finish(receipt)
                continue
            }
            const request = await this.readRequest(id)
            if (request)
                requests.push(request)
        }

        // routes are imported first: one of them may be the one to be shown
        const order = (r: HandoverRequest) => `${r.type === 'install' ? 0 : 1}${r.createdAt}`
        requests.sort((a, b) => order(a).localeCompare(order(b)))
        for (const request of requests) {
            if (this.isDue(request, focus))
                await this.processRequest(request) // NOSONAR - one after the other on purpose
        }
    }

    protected async listRequests(): Promise<string[]> {
        const {fs, path} = this.getBindings()
        const names: unknown = await fs.readdir?.(path.join(this.baseDir, 'requests'))
        return (Array.isArray(names) ? names as string[] : []).map(name => REQUEST_FILE.exec(name)?.[1]).filter(Boolean)
    }

    /** @returns the request, undefined if it was withdrawn in the meantime or is not valid */
    protected async readRequest(id: string): Promise<HandoverRequest | undefined> {
        const {fs} = this.getBindings()
        const file = this.getRequestFile(id)

        let content: string
        try {
            const size = (await fs.stat?.(file))?.size ?? 0
            content = size > MAX_REQUEST_SIZE ? '' : String(await fs.readFile(file, {encoding:'utf8'}))
        }
        catch {
            return undefined
        }

        const request = this.parseRequest(content)
        const failure = this.getFormatError(request, id)
        if (failure) {
            await this.onFailed({...request, requestId:id}, new HandoverError(failure, 'invalid request'))
            return undefined
        }
        return request
    }

    protected parseRequest(content: string): HandoverRequest | undefined {
        try {
            return content.length > MAX_REQUEST_SIZE ? undefined : JSON.parse(content)
        }
        catch {
            return undefined
        }
    }

    protected getFormatError(request: HandoverRequest | undefined, id: string): HandoverErrorCode | undefined {
        if (!request || typeof request !== 'object' || request.requestId !== id)
            return 'UNKNOWN'
        if (request.version !== VERSION)
            return 'UNSUPPORTED_VERSION'
        const valid = ['install', 'open'].includes(request.type) && typeof request.routeId === 'string' && request.routeId.length > 0
            && !Number.isNaN(Date.parse(request.createdAt))
        return valid ? undefined : 'UNKNOWN'
    }

    protected isDue(request: HandoverRequest, focus: boolean): boolean {
        const waiting = this.waiting.get(request.requestId)
        if (waiting?.reason !== 'FOLDER_NOT_REACHABLE')
            return true
        return focus && this.msSince(waiting.ts) >= FOLDER_RETRY_INTERVAL
    }

    protected async processRequest(request: HandoverRequest): Promise<void> {
        try {
            if (request.type === 'open')
                await this.open(request)
            else
                await this.install(request)
        }
        catch(err) {
            const error = err instanceof HandoverError ? err : new HandoverError('UNKNOWN', (err as Error)?.message)
            if (error.waiting)
                await this.onWaiting(request, error.code)
            else
                await this.onFailed(request, error)
        }
    }

    protected async open(request: HandoverRequest): Promise<void> {
        const {requestId, routeId, createdAt} = request
        if (Date.now() - Date.parse(createdAt) > MAX_OPEN_AGE) {
            await this.removeFile(this.getRequestFile(requestId))
            return
        }
        if (this.isRideActive())
            throw new HandoverError('RIDE')
        if (!this.getRouteList().getRoute(routeId))
            throw new HandoverError('ROUTE_NOT_FOUND')

        this.getBindings().ui?.openPage('/routes', {autoOpenDetailsId:routeId})
        this.logEvent({message:'studio route opened', requestId})
        await this.finish(this.buildReceipt(requestId, 'done'))
    }

    protected async install(request: HandoverRequest): Promise<void> {
        const {requestId, routeId, xml, studioVersion, createdAt} = request

        // the import changes the route object that is used while riding
        if (this.isRideActive())
            throw new HandoverError('RIDE', undefined, true)

        const list = this.getRouteList()
        const existing = list.getAllRoutes().find(r => r.description?.id === routeId)
        if (existing && !this.isLocalRoute(existing))
            throw new HandoverError('NOT_LOCAL')

        const file = await this.checkRouteFile(xml, routeId)
        // reading the file can take a while
        if (this.isRideActive())
            throw new HandoverError('RIDE', undefined, true)

        const route = await this.importRoute(file)
        if (!await this.getRoutesDb().saveConfirmed(list.getRoute(routeId) ?? route))
            throw new HandoverError('NOT_SAVED')

        const wasUpdate = existing !== undefined
        const waitSeconds = Math.max(0, Math.round((Date.now() - Date.parse(createdAt)) / 1000))
        this.logEvent({message:'studio route installed', requestId, wasUpdate, isQuickPreview:/_quick\.xml$/i.test(xml), studioVersion, waitSeconds})
        await this.finish({...this.buildReceipt(requestId, 'done'), wasUpdate})
    }

    protected isLocalRoute(route: Route): boolean {
        const {isLocal, source, apiServer, linkShared} = route.description
        return !!isLocal && !source && !apiServer && !linkShared
    }

    protected async importRoute(file: FileInfo): Promise<Route> {
        try {
            return await this.getRouteLibraryScanner().importRouteFile(file)
        }
        catch(err) {
            const code = (err as RouteImportError)?.code
            const message = (err as Error)?.message
            if (code === 'READ_FAILED')
                throw new HandoverError('FOLDER_NOT_REACHABLE', message, true)
            throw new HandoverError(code === 'NO_VIDEO' ? 'VIDEO_NOT_FOUND' : 'INVALID_ROUTE', message)
        }
    }

    /**
     * Checks that the request points to a route file with the expected id, and that everything it refers to is in the same
     * folder: the parsers would also accept URLs and other folders.
     */
    protected async checkRouteFile(xml: string | undefined, routeId: string): Promise<FileInfo> {
        const {fs, path} = this.getBindings()
        if (!this.isRouteFilePath(xml))
            throw new HandoverError('INVALID_ROUTE', 'invalid path')

        const {dir, base, name} = path.parse(xml)
        const files = await this.listFolder(dir)
        if (!this.contains(files, base))
            throw new HandoverError('INVALID_ROUTE', 'route file not found')

        const tooBig = new HandoverError('INVALID_ROUTE', 'route file too big')
        if (((await fs.stat?.(xml))?.size ?? 0) > MAX_XML_SIZE)
            throw tooBig
        const content = await fs.readFile(xml) as Buffer | string
        if (content.length > MAX_XML_SIZE)
            throw tooBig

        const data = await this.parseRouteFile(content)
        if (String(data['id']) !== routeId)
            throw new HandoverError('INVALID_ROUTE', 'other route id')

        const video = data['video-file-path']
        const references = [video, data['gpx-file-path'], data['preview']].filter(r => r !== undefined)
        if (!video || references.some(r => !this.isPlainFileName(r)))
            throw new HandoverError('INVALID_ROUTE', 'files outside of the folder')
        if (!this.contains(files, video))
            throw new HandoverError('VIDEO_NOT_FOUND')

        return {type:'file', url:xml, filename:xml, base, name, dir, ext:'xml', delimiter:'/'}
    }

    protected async parseRouteFile(content: Buffer | string): Promise<JSONObject> {
        try {
            const xml = await parseXml(getUtf8Data(typeof content === 'string' ? content : Buffer.from(content)))
            if (!ROUTE_FORMATS.has(xml.detectScheme()))
                throw new Error('unknown format')
            return xml.json
        }
        catch(err) {
            throw new HandoverError('INVALID_ROUTE', (err as Error).message)
        }
    }

    /** an absolute path to an XML file: no URL, no relative parts, no device path */
    protected isRouteFilePath(file: unknown): file is string {
        if (typeof file !== 'string' || !/\.xml$/i.test(file) || file.split(/[\\/]/).includes('..'))
            return false
        return isWindows() ? /^[A-Za-z]:[\\/]/.test(file) || isNetworkPath(file) : file.startsWith('/')
    }

    protected isPlainFileName(name: unknown): boolean {
        return typeof name === 'string' && name.length > 0 && !/[\\/:]/.test(name) && name !== '..' && name !== '.'
    }

    /** macOS can list a name with another encoding of its umlauts than it was written with */
    protected contains(files: string[], name: string): boolean {
        return files.some(f => f.normalize() === name.normalize())
    }

    protected async listFolder(dir: string): Promise<string[]> {
        try {
            const names: unknown = await this.getBindings().fs.readdir?.(dir)
            if (Array.isArray(names))
                return names as string[]
        }
        catch(err) {
            const {code, message} = err as {code?: string, message?: string}
            if (/\b(EACCES|EPERM)\b/.test(`${code} ${message}`))
                throw new HandoverError('NO_PERMISSION')
        }
        throw new HandoverError('FOLDER_NOT_REACHABLE', undefined, true)
    }

    protected isRideActive(): boolean {
        // 'Closing': the start was cancelled, the state then stays until the next ride
        return !['Idle', 'Finished', 'Closing'].includes(this.getRideDisplay().getState())
    }

    protected async onWaiting(request: HandoverRequest, reason: HandoverErrorCode): Promise<void> {
        const {requestId, type} = request
        const isNew = this.waiting.get(requestId)?.reason !== reason
        this.waiting.set(requestId, {reason, ts:this.now()})
        if (!isNew)
            return

        this.logEvent({message:'studio request waiting', requestId, requestType:type, errorCode:reason})
        await this.writeReceipt({...this.buildReceipt(requestId, 'waiting'), reason})
    }

    protected async onFailed(request: Partial<HandoverRequest>, error: HandoverError): Promise<void> {
        const {requestId, type, studioVersion} = request
        this.logEvent({message:'studio request failed', requestId, requestType:String(type), studioVersion, errorCode:error.code, error:this.withoutPaths(error.message)})
        await this.finish({...this.buildReceipt(requestId, 'failed'), reason:error.code})
    }

    protected withoutPaths(text: string): string {
        const start = text.search(/[A-Za-z]:|\\\\|\//)
        return start<0 ? text : `${text.slice(0, start)}<path>`
    }

    protected buildReceipt(requestId: string, status: HandoverReceipt['status']): HandoverReceipt {
        return {version:VERSION, requestId, status, updatedAt:new Date().toISOString()}
    }

    /** Stores a final answer and removes the request */
    protected async finish(receipt: HandoverReceipt): Promise<void> {
        const {requestId} = receipt
        this.waiting.delete(requestId)
        this.unsent.set(requestId, receipt)
        if (!await this.writeReceipt(receipt))
            return
        if (await this.removeFile(this.getRequestFile(requestId)))
            this.unsent.delete(requestId)
    }

    protected async writeReceipt(receipt: HandoverReceipt): Promise<boolean> {
        try {
            await this.writeJson(this.getBindings().path.join(this.baseDir, 'receipts', `${receipt.requestId}.json`), receipt)
            return true
        }
        catch(err) {
            this.logError(err as Error, 'writeReceipt')
            return false
        }
    }

    protected getRequestFile(id: string): string {
        return this.getBindings().path.join(this.baseDir, 'requests', `${id}.json`)
    }

    protected async removeOldReceipts(): Promise<void> {
        const {fs, path} = this.getBindings()
        const dir = path.join(this.baseDir, 'receipts')
        const names: unknown = await fs.readdir?.(dir)
        for (const name of (Array.isArray(names) ? names as string[] : []).filter(n => REQUEST_FILE.test(n))) {
            const file = path.join(dir, name)
            try {
                const {updatedAt} = JSON.parse(String(await fs.readFile(file, {encoding:'utf8'})))
                if (Date.now() - Date.parse(updatedAt) > MAX_RECEIPT_AGE)
                    await this.removeFile(file)
            }
            catch { /* not readable: it does no harm */ }
        }
    }

    /** @returns true if the file does not exist any more */
    protected async removeFile(file: string): Promise<boolean> {
        const {fs} = this.getBindings()
        try {
            await fs.unlink(file)
            return true
        }
        catch {
            return !await fs.existsFile(file)
        }
    }

    /** in one step if the app can rename files, otherwise Video Studio might see a part of it and has to read again */
    protected async writeJson(file: string, data: object): Promise<void> {
        const {fs} = this.getBindings()
        const content = JSON.stringify(data)
        if (!fs.canRename?.()) {
            await fs.writeFile(file, content, {encoding:'utf8'})
            return
        }
        await fs.writeFile(`${file}.tmp`, content, {encoding:'utf8'})
        await fs.rename(`${file}.tmp`, file)
    }

    @Injectable
    protected getBindings() {
        return getBindings()
    }

    @Injectable
    protected getRouteList() {
        return useRouteList()
    }

    @Injectable
    protected getRoutesDb() {
        return useRoutesDbLoader()
    }

    @Injectable
    protected getRouteLibraryScanner() {
        return useRouteLibraryScanner()
    }

    @Injectable
    protected getRideDisplay() {
        return useRideDisplay()
    }

    @Injectable
    protected getRoutesRepo() {
        return JsonRepository.create('routes')
    }
}

/** @returns the service that takes over routes from Incyclist Video Studio */
export const useRouteHandover = () => new RouteHandoverService()
