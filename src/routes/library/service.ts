import { v4 as uuidv4 } from 'uuid'
import { getBindings } from '../../api'
import { isMobileApp } from '../../api/appInfo'
import { ReadDirResult } from '../../api/fs'
import { JsonRepository } from '../../api/repository/json'
import { FileInfo } from '../../api/repository/types'
import { Injectable, Singleton } from '../../base/decorators'
import { IncyclistService } from '../../base/service'
import { Observer } from '../../base/types'
import { IObserver } from '../../base/typedefs'
import { ParserFactory } from '../base/parsers/factory'
import { RouteParser, useParsers } from '../base/parsers'
import { useRouteList } from '../list/service'
import type { RouteListService } from '../list/service'
import { waitNextTick } from '../../utils'
import { FailedRoute, FolderInfo, ImportDisplayProps, ImportedLibrary, ParsedRoute, RouteDisplayItem, RouteImportFailure, ScanContext, ScanEntry, ScannedRoute  } from './types'
import { DuplicateRouteError, RouteImportError, mapErrorToImportCode, toRouteImportError } from './errors'
import { useRoutesDbLoader } from '../list/loaders/db'
import { Route } from '../base/model/route'
import { sleep } from '../../utils/sleep'
import { useUnitConverter } from '../../i18n'
import { findMp4Replacement, fixIncorrectFileInfo, safeDecode } from '../base/parsers/utils'
import { useExternalFileService } from '../../fileaccess/externalFiles'
import type { ExternalFileScope } from '../../fileaccess/types'
import { usePreviewStore } from '../previews/store'
import { useRouteShapeStore } from '../shapes/store'

/** A wait for the current route's companion files is considered "waiting for iCloud" once it
 *  has been running this long, per `ImportDisplayProps.parseProgress.waitingForICloud`. */
const WAITING_FOR_ICLOUD_THRESHOLD_MS = 2_000

/** Video files sit next to route control files; recognising them spares a directory probe. */
const VIDEO_EXTENSIONS = ['mp4', 'avi', 'mov', 'm4v', 'mkv', 'webm', 'mpg', 'mpeg', 'wmv']

/** Either separator: a recursive listing uses the platform's, which is `\` on Windows. */
const PATH_SEPARATOR = /[/\\]/

/** Error codes of a listing that failed on a folder, as opposed to "not a directory" (ENOTDIR). */
const UNREADABLE_FOLDER_ERRORS = /\b(EACCES|EPERM|EIO|EBUSY|EAGAIN|ETIMEDOUT|ESTALE|EMFILE|ENFILE|EHOSTDOWN|EHOSTUNREACH|ENETDOWN|ENETUNREACH|ECONNRESET|ECONNABORTED)\b/


/**
 * Core service for scanning folder trees to discover importable routes and ingesting
 * them into the route library.
 */
@Singleton
export class RouteLibraryScannerService extends IncyclistService {

    private isCancelled: boolean = false
    private importProps: ImportDisplayProps|undefined
    /** The external-file scope of the route currently being parsed - the basis for
     *  `parseProgress.waitingForICloud` and for classifying a failed read. */
    private currentScope: ExternalFileScope|undefined

    constructor() {
        super('RouteLibraryScanner')
    }

    prepare() {
        this.importProps= {
            phase:'landing',
            routes:[],
            hasICloudDownloadFailures: false
        }
    }

    done() {
        this.importProps = undefined
    }

    getDisplayProps():ImportDisplayProps {
        const importProps:ImportDisplayProps = this.importProps ?? { phase:'landing', routes:[], hasICloudDownloadFailures:false }

        const hasICloudDownloadFailures = importProps.routes.some(
            r => r.errorCode==='ICLOUD_OFFLINE' || r.errorCode==='ICLOUD_DOWNLOAD_FAILED'
        )

        const parseProgress = importProps.parseProgress
            ? { ...importProps.parseProgress, waitingForICloud: this.isWaitingForICloud() }
            : importProps.parseProgress

        return { ...importProps, hasICloudDownloadFailures, parseProgress }
    }

    /** Whether the current route's parse is actually waiting for a file to arrive from iCloud,
     *  and has been waiting long enough to be worth showing - the import dialog's
     *  `parseProgress` hint. A slow parse of a large local file never sets this. */
    private isWaitingForICloud():boolean {
        return this.currentScope?.isWaiting(WAITING_FOR_ICLOUD_THRESHOLD_MS) ?? false
    }


    /**
     * Imports one route file picked in the import dialog, and reports the outcome through the
     * dialog's display props: `phase: 'result'` with either `resultSuccess`, or `error` (the
     * reason) and `failure` (the same failure with its stable code).
     *
     * The file is imported by `importRouteFile()`, the one single-route import path.
     *
     * @param fileInfo the route file - any supported format, the format is detected from the file
     * @returns Observer that emits `'parsing'`, `'success'` (route) and `'error'` (reason, failure)
     */
    importSingle(fileInfo: FileInfo):IObserver {

        const observer = new Observer()
        this.isCancelled = false

        if (!this.importProps)
            this.prepare()

        // identity of this dialog session: done() (dialog closed) and cancel() (dialog reset)
        // both replace this.importProps, so a result arriving for an older session is dropped
        // instead of being written into the current one
        const session = this.importProps
        delete session.error
        delete session.failure
        delete session.resultSuccess

        this.importRoute(fileInfo, observer, session).catch(err => {
            this.logError(err, 'importSingle', { file: fileInfo?.filename })
            observer.emit('error', err.message)
        })

        observer.on('success',(route:Route)=> {
            // The scanner may already have been torn down (done()) if the dialog/page
            // unmounted before this async result arrived - nothing left to update in
            // that case.
            if (this.importProps !== session)
                return

            session.phase = 'result'
            session.resultSuccess= { routeName: route.title}

        })
        observer.on('error',(error:string, failure?:RouteImportFailure)=> {
            if (this.importProps !== session)
                return

            session.phase = 'result'
            session.error = error
            session.failure = failure

        })

        return observer
    }

    /**
     * Imports several route files picked in the import dialog at once - which is also how many
     * GPX routes are added in one go, as a folder import only looks for video routes.
     *
     * Each file goes through `importRouteFile()`, one after the other, and the import reports
     * the way a folder import's last step does: `phase: 'ingesting'` with `ingestProgress`, then
     * `phase: 'complete'` with a `completionSummary` whose failed routes carry their codes.
     *
     * @param files the route files - any supported formats
     * @returns Observer that emits `'ingest-progress'`, `'ingest-error'` and `'ingest-complete'`
     */
    importFiles(files: FileInfo[]): IObserver {
        const observer = new Observer()
        this.isCancelled = false

        if (!this.importProps)
            this.prepare()
        // identity of this import session (see scan()); events for a replaced session are dropped
        const session = this.importProps
        session.phase = 'ingesting'

        // one list update at the end instead of one per route (which would re-render the page)
        const list = this.getRouteList()
        list.pauseListUpdates()

        this._importFiles(files ?? [], observer)
            .catch(err => {
                this.logError(err, 'importFiles')
                observer.emit('error', err.message)
            })
            .finally( ()=> {
                list.resumeListUpdates()
                list.emitLists('updated',{source:'system'})
            })

        observer.on('ingest-progress',( progress:{ current:number, total:number, currentName: string})=> {
            if (this.importProps !== session)
                return
            session.ingestProgress = progress
        })

        observer.on( 'ingest-complete',(status:{ imported:number, skipped:number, errors:number, failedRoutes:FailedRoute[] })=>{
            if (this.importProps !== session)
                return
            const {imported,skipped,errors,failedRoutes} = status
            session.phase = 'complete'
            session.completionSummary = {imported,skipped,errors,failedRoutes}
        })

        return observer
    }

    /**
     * Parses one route file and adds it to the route library - the single-route import path.
     *
     * It serves the import dialog (`importSingle()`, `importFiles()`) and files dropped onto the
     * route list (`RouteListService.import()`), so a file is read the same way, and a failure is
     * reported with the same code, however it arrived.
     *
     * A GPX file is parsed on its own. Any other route file is handled the way a folder import
     * handles it: its folder is listed to check that the files the route needs are present and
     * to find its video, and the read is bracketed by an external-file scope.
     *
     * Unlike the rest of this service it keeps no state of its own (no display props, no scan
     * result), so several files can be imported at the same time, and while an import dialog
     * is open.
     *
     * @param fileInfo the route file - any supported format, the format is detected from the file
     * @param props.list the route list the route is added to - the app's route list by default
     * @param props.isCancelled lets a pending external-file wait be abandoned
     * @returns the imported route
     * @throws RouteImportError - the failure, with its stable `RouteImportErrorCode`
     */
    async importRouteFile(fileInfo: FileInfo, props?: { list?: RouteListService, isCancelled?: () => boolean }): Promise<Route> {
        const name = fileInfo?.url??fileInfo?.filename??fileInfo?.name
        this.logEvent({message:'import single route file',file:name, type:fileInfo?.ext})

        try {
            const route = await this.parseRouteFile(fileInfo, props?.isCancelled)
            this.logEvent({message:'import single route file success',file:name})

            const list = props?.list ?? this.getRouteList()
            const existing = list.findCard(route) ?? null
            await this.ingestOne(route, existing, list, this.getRoutesDBLoader())
            return route
        }
        catch(err) {
            const error = toRouteImportError(err)
            this.logEvent({message:'import single route file failed', file:name, reason:error.message, code:error.code, stack:(err as Error)?.stack})
            throw error
        }
    }

    /**
     * Scans a folder tree for importable routes, streaming results as they are discovered.
     *
     * @param folderInfo Folder to scan (uri + displayName).
     * @returns Observer that emits `'discovered'`, `'scan-progress'`, and `'scan-complete'` events.
     */
    scan(folderInfo: FolderInfo): IObserver {
        
        if (!this.importProps)
            this.prepare()

        
        this.logEvent({message:'import route library',folder:folderInfo.displayName})

        // reset cancel flag
        this.isCancelled = false

        // identity of this dialog session (see importSingle): done() and cancel() replace
        // this.importProps, so events of a scan that finishes after that are dropped
        const session = this.importProps
        session.phase = 'scanning'
        session.scanProgress = {scannedFolders:0, failedFolders:0}

        const observer = new Observer()
        this._scan(folderInfo, observer).catch(err => {
            this.logError(err, 'scan', { folder: folderInfo.displayName })
            observer.emit('error', err.message)
        })

        observer
            .on('scan-progress',(progress:{scannedFolders:number, failedFolders:number})=>{
                if (this.importProps !== session)
                    return
                session.scanProgress = progress
            })
            .on('scan-complete',()=>{
                if (this.importProps !== session)
                    return
                const {scannedFolders: cntScanned, failedFolders: cntFailed} = session.scanProgress
                this.logEvent({message:'import route library: scan success',folder:folderInfo.displayName, cntScanned, cntFailed})
                session.phase= 'parsing'
            })

        return observer
    }

    /**
     * Parses a list of discovered routes sequentially, streaming results as they are parsed.
     *
     * @param folderInfo Folder to scan (uri + displayName).
     * @returns Observer that emits `'parse-result'`, `'parse-progress'`, `'parse-error'`, and `'parse-complete'` events.
     */
    parse(scannedRoutes: ScannedRoute[]): IObserver {
        const observer = new Observer()

        if (!this.importProps)
            this.prepare()

        // identity of this parse session (see scan()): a parse that outlives done()/cancel() must
        // not write into the session that replaced it
        const session = this.importProps

        this.logEvent({message:'import route library: parse start',folder:scannedRoutes?.[0]?.folderName})

        observer.on('parse-progress',(progress:{ parsed: number, total:number})=>{
            if (this.importProps !== session)
                return
            const {parsed, total} = progress
            session.parseProgress = {parsed, total}
        })

        observer.on('parse-result',(route:ParsedRoute)=>{
            if (this.importProps !== session)
                return
            const idx = session.routes.findIndex( r=> r.fileUri===route.controlFileUri)
            if (idx!==-1) {
                const observer = session.routes[idx].observer
                const displayProps = this.buildRouteDisplayItem(route,session,observer)
                session.routes[idx]= displayProps
                if (observer) {
                    observer.emit('updated',displayProps)
                }
            }

        })

        observer.on('parse-complete',()=>{
            if (this.importProps !== session)
                return
            const parseSumamry = {
                cntTotal: session.routes.length,
                cntSuccess: session.routes.filter( r=> !r.errorReason).length,
                cntError: session.routes.filter( r=> r.errorReason!=null).length,
                cntExisting: session.routes.filter( r=> r.alreadyImported).length,
            }
            this.logEvent({message:'import route library: parse completed',folder:scannedRoutes?.[0]?.folderName, parseSumamry})
            session.phase= 'selecting'
        })

        // started last: an empty list completes synchronously, and its parse-complete must reach the listeners above
        this._parse(scannedRoutes, observer, session).catch(err => {
            this.logError(err, 'parse')
            observer.emit('error', err.message)
        })

        return observer
    }


    /**
     * Ingests a list of discovered routes into the route library sequentially.
     *
     * @param routes List of discovered routes to ingest.
     * @returns Observer that emits `'ingest-progress'`, `'ingest-error'`, and `'ingest-complete'` events.
     */
    ingest(routes: ParsedRoute[]): IObserver {
        const observer = new Observer()

        if (!this.importProps)
            this.prepare()

        // identity of this import session (see scan()); events for a replaced session are dropped
        const session = this.importProps

        // don't emit route list update after every individual route import (which would trigger page re-render)
        const list = this.getRouteList()
        list.pauseListUpdates()

        session.phase = 'ingesting'
        
        this._ingest(routes,  observer)
            .catch(err => {
                this.logError(err, 'ingest')
                observer.emit('error', err.message)
            })
            .finally( ()=> {
                list.resumeListUpdates()
                // emit one final route list update 
                list.emitLists('updated',{source:'system'})
            })

            observer.on('ingest-progress',( progress:{ current:number, total:number, currentName: string})=> {
                if (this.importProps !== session)
                    return
                const {current,total,currentName} = progress
                session.ingestProgress = {current,total,currentName}
            })

            observer.on( 'ingest-complete',(status:{ imported:number, skipped:number, errors:number, failedRoutes:FailedRoute[],importedRoutes:Route[] })=>{
                if (this.importProps !== session)
                    return
                session.phase = 'complete'
                const {imported,skipped,errors,failedRoutes} = status
                session.completionSummary = {imported,skipped,errors,failedRoutes}
            })

        return observer
    }

    

    cancel() {
        this.isCancelled = true
        this.done()
        this.prepare()
    }

    private async importRoute  (fileInfo: FileInfo, observer:IObserver, session:ImportDisplayProps) {

        await sleep(0)

        // The scanner may already have been torn down (done()) or reset (cancel()) if the
        // dialog/page unmounted while this promise chain was suspended - bail out, there's
        // nothing left to update.
        const isStale = () => this.importProps !== session
        if (isStale())
            return

        // the phase must be set before the event goes out: listeners read the display props
        session.phase = 'parsing'
        observer.emit('parsing')

        const isCancelled = () => this.isCancelled || isStale()
        try {
            const route = await this.importRouteFile(fileInfo, { isCancelled })
            if (!isCancelled())
                observer.emit('success',route)
        }
        catch(err) {
            const error = toRouteImportError(err)
            if (!isCancelled())
                observer.emit('error', error.message, error.toFailure())
        }
    }

    private async _importFiles(files: FileInfo[], observer: IObserver): Promise<void> {
        await waitNextTick()

        const targets = files.filter(f => !!f)
        const total = targets.length
        const failedRoutes: FailedRoute[] = []
        const importedRoutes: Route[] = []
        const isCancelled = () => this.isCancelled

        for (let i = 0; i < total; i++) {
            if (isCancelled())
                continue

            const file = targets[i]
            const name = file.name ?? file.base ?? file.filename ?? file.url
            observer.emit('ingest-progress', { current: i + 1, total, currentName: name })

            try {
                importedRoutes.push(await this.importRouteFile(file, { isCancelled }))
            }
            catch(err) {
                const error = toRouteImportError(err)
                failedRoutes.push({ name, reason: error.message, code: error.code, missingExt: error.missingExt })
                observer.emit('ingest-error', { name, reason: error.message })
            }
        }

        observer.emit('ingest-complete', { imported: importedRoutes.length, skipped: 0, errors: failedRoutes.length, failedRoutes, importedRoutes })
    }

    /** Parses one route file - on its own for GPX, the way a folder import would otherwise. */
    private async parseRouteFile(fileInfo: FileInfo, isCancelled?: () => boolean): Promise<Route> {
        const ext = (fileInfo?.ext ?? '').replace(/^\./, '').toLowerCase()

        // without a folder there is nothing to list - the parser reads the file on its own
        if (ext==='gpx' || !fileInfo?.dir) {
            const {data,details} = await RouteParser.parse(fileInfo)
            return new Route(data,details)
        }

        const parsers = this.getParsers()
        if (!parsers.isPrimaryExtension(ext))
            throw new RouteImportError('not a route control file', 'UNSUPPORTED')

        const target = await this.locateRouteFile(fileInfo, ext, parsers)
        return this.parseLocatedRoute(target, isCancelled)
    }

    /**
     * Finds a route control file in its folder's listing and checks that the files the route
     * needs are next to it - what a folder import's scan does for every route it finds.
     */
    private async locateRouteFile(fileInfo: FileInfo, ext: string, parsers: ParserFactory): Promise<ScannedRoute> {
        const {dir} = fileInfo
        const delimiter = fileInfo.delimiter ?? '/'
        const folderUri = dir.endsWith(delimiter) ? dir.slice(0, -delimiter.length) : dir

        let listing: ScanEntry[]|null = null
        let accessFailed: boolean
        try {
            listing = await this.listEntries(folderUri)
            accessFailed = !listing
        }
        catch(err) {
            accessFailed = this.isUnreadableFolderError(err)
            this.logError(err as Error, 'locateRouteFile', { code: (err as {code?: string})?.code })
        }

        // a names-only listing is not probed: only the file names are needed here
        const files = (listing ?? [])
            .filter(e => !e.isDirectory)
            .map(e => e.unknownType ? { name: e.name, uri: e.uri, isDirectory: false } : e) as ReadDirResult[]

        const base = fileInfo.base ?? fileInfo.name
        const controlFile = base ? (files.find(f => f.name===base) ?? files.find(f => f.uri?.includes(base))) : undefined
        if (!controlFile) {
            if (accessFailed && base)
                throw new RouteImportError(`Could not access ${base}`, 'READ_FAILED')
            throw new RouteImportError('no file found', 'READ_FAILED')
        }

        const baseName = this.getBaseName(controlFile.name)
        const missingExt = this.findMissingCompanion(parsers, ext, baseName, files)
        if (missingExt)
            throw new RouteImportError(`Missing companion file (.${missingExt})`, 'MISSING_COMPANION', { missingExt })

        return {
            folderUri,
            folderName: folderUri,
            files,
            controlFileUri: controlFile.uri,
            format: this.getExtension(controlFile.name)
        }
    }

    /**
     * Parses a located route control file: the same read, the same external-file scope and the
     * same video lookup as a folder import's parse, without its selection-list bookkeeping.
     */
    private async parseLocatedRoute(target: ScannedRoute, isCancelled?: () => boolean): Promise<Route> {
        const file = this.buildFileInfo(target.controlFileUri, target.format)
        const scope = useExternalFileService().beginScope({ isCancelled })

        try {
            let result: Awaited<ReturnType<typeof RouteParser.parse>>
            try {
                result = await RouteParser.parse(file)
            }
            finally {
                scope.end()
            }

            if (scope.lastFailure)
                throw new Error(this.getReadFailureMessage(scope))

            const route = new Route(result.data, result.details)
            if (result.data.hasVideo)
                this.validateVideoUrl(route, target.folderUri, target.files)
            return route
        }
        catch(err) {
            throw toRouteImportError(err, scope, scope.lastFailure ? this.getReadFailureMessage(scope) : undefined)
        }
    }



    private async _scan(folderInfo: FolderInfo, observer: Observer): Promise<void> {
        await waitNextTick()
        const ctx = this.createScanContext(observer, this.getParsers(), true)

        await this.scanFolder(folderInfo.uri, folderInfo.displayName, ctx)
        await this.upsertImportHistory(folderInfo, ctx.discoveredCount.value)

        const { scannedFolders, failedFolders } = ctx.progress
        this.logEvent({message:'video scan result', scannedFolders, failedFolders, files:ctx.results.length})
        observer.emit('scan-complete',ctx.results)
    }

    private createScanContext(observer: IObserver, parsers: ParserFactory, recursive: boolean): ScanContext {
        return {
            observer,
            parsers,
            recursive,
            progress: { scannedFolders: 0, failedFolders: 0 },
            discoveredCount: { value: 0 },
            results: []
        }
    }

    /**
     * Reads one folder and (when `recursive`) descends into its sub-folders, streaming
     * discovered routes via `scan-result` events.
     *
     * A folder that cannot be listed (permission error, a NAS gone offline mid-scan, …) is
     * counted rather than crashing the scan - `progress.failedFolders` is surfaced through
     * `ImportDisplayProps.scanProgress` so the UI can report an incomplete scan instead of
     * showing a silently short result.
     *
     * A names-only listing (desktop) is first offered to the one-call recursive listing; when
     * that is unavailable, sub-folders are found by probing each entry (see `resolveNamesOnly`).
     */
    private async scanFolder(uri: string, folderName: string, ctx: ScanContext): Promise<void> {
        const listing = await this.readFolder(uri, folderName, ctx)
        if (!listing)
            return

        let entries = listing
        if (ctx.recursive && this.isNamesOnly(listing))
            entries = await this.listRecursively(uri) ?? listing

        await this.scanListing(uri, folderName, entries, ctx)
    }

    /** Announces the routes of one already-listed folder, then descends into its sub-folders. */
    private async scanListing(uri: string, folderName: string, entries: ScanEntry[], ctx: ScanContext): Promise<void> {
        this.logICloudPlaceholders(uri, entries)

        ctx.progress.scannedFolders++
        this.emitScanProgress(ctx)

        const { files, dirs } = await this.splitEntries(entries, ctx)

        await this.announceRoutes(files, uri, folderName, ctx)

        for (const dir of dirs) {
            if (this.isCancelled || !ctx.recursive)
                continue

            if (dir.listing)
                await this.scanListing(dir.uri, dir.name, dir.listing, ctx)
            else
                await this.scanFolder(dir.uri, dir.name, ctx)
        }
    }

    private async announceRoutes(files: ReadDirResult[], uri: string, folderName: string, ctx: ScanContext): Promise<void> {
        const primaryFiles = files.filter(f => {
            const ext = this.getExtension(f.name)
            return ext && ext!=='gpx' && ctx.parsers.isPrimaryExtension(ext)
        })

        for (const file of primaryFiles) {
            if (!this.isCancelled) {
                const routeAnnouncement = await this.buildDiscoveredRoute(file, files, uri, folderName, ctx.parsers)
                ctx.discoveredCount.value++
                ctx.observer.emit('scan-result', routeAnnouncement)
                ctx.results.push(routeAnnouncement)
            }
        }
    }

    /**
     * Diagnostic: detect iCloud placeholder files (e.g., ".photo.icloud", ".gpx.icloud").
     * These indicate files that are stored in iCloud but not yet downloaded locally.
     * The scanner processes them normally — bindings are responsible for resolving them.
     */
    private logICloudPlaceholders(uri: string, entries: ScanEntry[]): void {
        const iCloudPlaceholders = entries.filter(e => /^\.(.+)\.icloud$/.test(e.name))
        if (iCloudPlaceholders.length > 0) {
            this.logEvent({
                message: 'iCloud placeholder files detected in folder',
                uri,
                count: iCloudPlaceholders.length,
                firstPlaceholder: iCloudPlaceholders[0].name
            })
        }
    }

    /**
     * Lists one folder. A folder that cannot be listed - the listing rejects, or the platform
     * returns no listing at all - is counted as failed and yields `undefined`.
     */
    private async readFolder(uri: string, folderName: string, ctx: ScanContext): Promise<ScanEntry[]|undefined> {
        try {
            const entries = await this.listEntries(uri)
            if (entries)
                return entries
            this.countFailedFolder(ctx, new Error('folder listing not available'), folderName)
        } catch (err) {
            this.countFailedFolder(ctx, err, folderName)
        }
        return undefined
    }

    private countFailedFolder(ctx: ScanContext, err: any, folderName: string): void {
        ctx.progress.failedFolders++
        this.logEvent({message: 'scanFolder failed',  folderName, reason:err.message })
        this.emitScanProgress(ctx)
    }

    private emitScanProgress(ctx: ScanContext): void {
        const { scannedFolders, failedFolders } = ctx.progress
        ctx.observer.emit('scan-progress', { scannedFolders, failedFolders })
    }

    /**
     * Lists one folder, normalised to entry objects.
     *
     * The branch is on the runtime shape of the listing, not on a platform or capability:
     * an object listing (mobile) is returned as-is; a names-only listing (desktop) is mapped to
     * `{name, uri}` entries whose directory-ness is still unknown.
     *
     * @returns the entries, or `null` when the platform returned no listing at all
     * @throws when the listing itself fails (e.g. the uri is not a directory)
     */
    private async listEntries(uri: string): Promise<ScanEntry[]|null> {
        const result: unknown = await this.getBindings().fs.readdir?.(uri, { recursive:false, extended:true })
        if (!Array.isArray(result))
            return null

        if (result.length===0 || typeof result[0]!=='string')
            return result as ScanEntry[]

        const path = this.getBindings().path
        return (result as string[]).map(name => ({ name, uri: path.join(uri, name), unknownType: true }))
    }

    private isNamesOnly(entries: ScanEntry[]): boolean {
        return entries.some(e => e.unknownType)
    }

    /**
     * Splits a listing into files and sub-folders. An object listing is split on the
     * `isDirectory` it reports, exactly as before; a names-only listing is resolved by probing.
     */
    private async splitEntries(entries: ScanEntry[], ctx: ScanContext): Promise<{ files: ReadDirResult[], dirs: ScanEntry[] }> {
        if (!this.isNamesOnly(entries)) {
            return {
                files: entries.filter(e => !e.isDirectory) as ReadDirResult[],
                dirs: entries.filter(e => e.isDirectory)
            }
        }
        return this.resolveNamesOnly(entries, ctx)
    }

    /**
     * Resolves a names-only listing by attempting to list each entry: the attempt is both the
     * directory test and, for a directory, its listing - so nothing is read twice.
     *
     * Entries already recognisable as a route, companion or video file are not probed, and
     * nothing is probed when the scan is not recursive (only the file names are needed then).
     */
    private async resolveNamesOnly(entries: ScanEntry[], ctx: ScanContext): Promise<{ files: ReadDirResult[], dirs: ScanEntry[] }> {
        const files: ReadDirResult[] = []
        const dirs: ScanEntry[] = []
        const knownFileExts = this.getKnownFileExtensions(entries, ctx.parsers)

        for (const entry of entries) {
            const needsProbe = ctx.recursive && !this.isCancelled && !knownFileExts.has(this.getExtension(entry.name))
            const listing = needsProbe ? await this.probeEntry(entry, ctx) : undefined

            if (listing)
                dirs.push({ name: entry.name, uri: entry.uri, isDirectory: true, listing })
            else if (listing===undefined)
                files.push({ name: entry.name, uri: entry.uri, isDirectory: false })
            // null: a folder that could not be read - already counted, neither file nor folder
        }

        return { files, dirs }
    }

    /**
     * Probes one names-only entry by listing it.
     *
     * @returns the entry's listing when it is a directory (an empty folder lists as `[]`);
     *  `undefined` when it is not a directory (the listing rejected as such, or the platform
     *  returned no listing); `null` when it is a directory that could not be read, which is
     *  counted towards the failed folders rather than being mistaken for a file
     */
    private async probeEntry(entry: ScanEntry, ctx: ScanContext): Promise<ScanEntry[]|null|undefined> {
        try {
            return (await this.listEntries(entry.uri)) ?? undefined
        }
        catch (err) {
            if (!this.isUnreadableFolderError(err))
                return undefined

            this.countFailedFolder(ctx, err, entry.name)
            return null
        }
    }

    /**
     * Whether a failed listing says the entry is a folder that could not be read (permissions,
     * a NAS gone away, ...) rather than "not a directory". The error code may not survive the
     * IPC boundary, so the message - which Node prefixes with the code - is checked as well.
     */
    private isUnreadableFolderError(err: unknown): boolean {
        const { code, message } = (err ?? {}) as { code?: unknown, message?: unknown }
        const text = [code, message].filter(v => typeof v==='string').join(' ')
        return UNREADABLE_FOLDER_ERRORS.test(text)
    }

    /** Extensions that identify an entry as a file without probing it: routes, their companions, videos. */
    private getKnownFileExtensions(entries: ScanEntry[], parsers: ParserFactory): Set<string> {
        const known = new Set<string>(VIDEO_EXTENSIONS)
        for (const entry of entries) {
            const ext = this.getExtension(entry.name)
            if (!ext || !parsers.isPrimaryExtension(ext))
                continue

            known.add(ext)
            for (const companion of this.getCompanionExts(parsers, ext))
                known.add(companion.toLowerCase())
        }
        return known
    }

    /**
     * Fast path: lists the whole tree in one call. Only trusted when the result demonstrably
     * recursed - at least one entry is a nested path, and every nested path's parent folder is
     * itself part of the listing. Platforms that ignore `recursive` return a flat listing, which
     * is indistinguishable from a folder without sub-folders, so `undefined` is returned and the
     * caller falls back to probing.
     *
     * @returns the folder's listing with every sub-folder's listing attached, or `undefined`
     */
    private async listRecursively(uri: string): Promise<ScanEntry[]|undefined> {
        let result: unknown
        try {
            result = await this.getBindings().fs.readdir?.(uri, { recursive:true })
        }
        catch {
            return undefined
        }

        if (!Array.isArray(result) || !result.every(p => typeof p==='string'))
            return undefined

        const paths = result as string[]
        if (!paths.some(p => PATH_SEPARATOR.test(p)))
            return undefined

        return this.buildListingTree(uri, paths)
    }

    /** Groups the relative paths of a recursive listing by parent folder into nested listings. */
    private buildListingTree(rootUri: string, paths: string[]): ScanEntry[]|undefined {
        const normalised = paths.map(p => p.split(PATH_SEPARATOR).join('/'))
        const listed = new Set(normalised)
        const children = new Map<string, string[]>()

        for (const relPath of normalised) {
            const cut = relPath.lastIndexOf('/')
            const parent = cut<0 ? '' : relPath.slice(0, cut)
            if (parent && !listed.has(parent))
                return undefined

            const siblings = children.get(parent) ?? []
            siblings.push(relPath.slice(cut+1))
            children.set(parent, siblings)
        }

        const path = this.getBindings().path
        const toListing = (relDir: string, dirUri: string): ScanEntry[] => (children.get(relDir) ?? []).map(name => {
            const relPath = relDir ? `${relDir}/${name}` : name
            const entryUri = path.join(dirUri, name)
            return children.has(relPath)
                ? { name, uri: entryUri, isDirectory: true, listing: toListing(relPath, entryUri) }
                : { name, uri: entryUri, isDirectory: false }
        })

        return toListing('', rootUri)
    }

    private async buildDiscoveredRoute(
        controlFile: ReadDirResult,
        folderFiles: ReadDirResult[],
        folderUri: string,
        folderName: string,
        parsers: ParserFactory
    ): Promise<ScannedRoute> {
        const ext = this.getExtension(controlFile.name)
        const baseName = this.getBaseName(controlFile.name)

        const missingExt = this.findMissingCompanion(parsers, ext, baseName, folderFiles)
        const skipReason = missingExt ? `Missing companion file (.${missingExt})` : undefined

        return {
            folderUri,
            folderName,
            files:folderFiles,
            controlFileUri: controlFile.uri,
            format: ext,
            scanError: skipReason
        }
    }


    private async _parse(scannedRoutes: ScannedRoute[], observer: IObserver, session: ImportDisplayProps):Promise<void> {
        const service = this.getRouteList()
        const targets = scannedRoutes.filter( r=>!r.scanError )
        const total = targets.length


        targets.forEach( target=> {
            const file = this.buildFileInfo(target.controlFileUri, target.format)            
            session.routes.push( {
                format: target.format,
                parseState: 'waiting',
                importable: false,
                label: file.base,
                folder: target.folderName,
                id: target.controlFileUri,
                fileUri: target.controlFileUri,
                alreadyImported:false,
                observer:new Observer()
            })
        })

        observer.emit('parse-start')

        // one route after the other: the duplicate check of a route depends on the routes parsed before it
        await targets.reduce( async (previous, target, i) => {
            await previous

            // a replaced session (done()/cancel()) has nothing left to fill in
            if (this.isCancelled || this.importProps !== session)
                return

            const parsed = i+1
            observer.emit('parse-progress', { current: parsed, parsed, total, currentFolder: target.folderName})
            let fileName = target.controlFileUri
            try {
                const info = this.getBindings().path.parse(fileName)
                fixIncorrectFileInfo(info)
                fileName = info.base
            } catch { /*ignore*/ }
            await this._parseTarget(target, service, observer, session )
            this.logEvent({message:'parsing route done', fileName})
        }, Promise.resolve())

        observer.emit('parse-complete')
    }


    private async _parseTarget(target: ScannedRoute, service: ReturnType<typeof this.getRouteList>, observer: IObserver, session: ImportDisplayProps):Promise<void> {

        let result: Awaited<ReturnType<typeof RouteParser.parse>> | undefined
        const file = this.buildFileInfo(target.controlFileUri, target.format)
        const importProps = session.routes.find( r => r.fileUri===target.controlFileUri)??({} as RouteDisplayItem)

        // Brackets everything this route's parse reads, so a file that could not be made
        // available locally can be reported even though the parsers report read failures the
        // ordinary way (and some of them recover from one and return a route anyway).
        const scope = useExternalFileService().beginScope({ isCancelled: () => this.isCancelled })
        this.currentScope = scope

        try {


            importProps.parseState = 'parsing'
            observer.emit('updated',importProps)

            try {
                result = await RouteParser.parse(file)
            }
            finally {
                scope.end()
                this.currentScope = undefined
            }

            if (scope.lastFailure) {
                result = undefined
                throw new Error(this.getReadFailureMessage(scope))
            }

            importProps.parseState = 'parsed'

            const route= new Route(result.data, result.details)
            
            // is the same route already in the list (duplicate file in different folder, or two files pointing to the same route)
            const existing = session.routes.find( ri=> ri.id===route.description.id)
            if (existing) {
                result  = undefined
                throw new DuplicateRouteError(existing.label)
            }

            if (result.data.hasVideo) {
                this.validateVideoUrl(route, target.folderUri, target.files)
            }

            const parsed:ParsedRoute = {
                alreadyImported: false,
                route,
                folderUri: target.folderUri,
                folderName: target.folderName,
                controlFileUri: target.controlFileUri,
                format: target.format
            }

            if (service.getRoute(route.description.id)) {
                parsed.alreadyImported = true;
            }
            
            observer.emit('parse-result', parsed)
        }
        catch(err) {
            importProps.parseState = 'parsed'

            const parsed = this.buildParseFailure(target, err, scope, result)
            this.logParseFailure(file.base, err, parsed.parseErrorCode)
            observer.emit('parse-result', parsed)
        }
    }

    /** The row for a route that could not be parsed - a duplicate of another route is not a failure of its file */
    private buildParseFailure(target: ScannedRoute, err: any, scope: ExternalFileScope, result?: Awaited<ReturnType<typeof RouteParser.parse>>): ParsedRoute {
        const duplicateOf = err instanceof DuplicateRouteError ? err.duplicateOf : undefined
        return {
            alreadyImported: false,
            route: result ? new Route(result.data, result.details) : undefined,
            folderUri: target.folderUri,
            folderName: target.folderName,
            controlFileUri: target.controlFileUri,
            format: target.format,
            parseError: scope.lastFailure ? this.getReadFailureMessage(scope) : (err?.message ?? String(err)),
            parseErrorCode: duplicateOf ? undefined : mapErrorToImportCode(err, scope),
            duplicateOf
        }
    }

    private logParseFailure(fileName: string, err: any, errorCode?: string): void {
        if (err instanceof DuplicateRouteError)
            this.logEvent({message:'route is a duplicate in this import', file:fileName, duplicateOf:err.duplicateOf})
        else
            // errorCode, not code: other events log a numeric `code`, and the log index has one type per field
            this.logEvent({message:'could not parse route file', file:fileName, errorCode, reason:err?.message, stack:err?.stack})
    }

    /**
     * The text shown (and logged) for a route whose file could not be made available locally.
     * Built here from what the scope recorded, so the reason survives even when the parser
     * absorbed the read failure and reported its own generic message.
     */
    private getReadFailureMessage(scope:ExternalFileScope):string {
        const name = this.getFileName(scope.failedFile)

        switch (scope.lastFailure?.reason) {
            case 'offline':
                return `Could not download '${name}' from iCloud: no internet connection`
            case 'timeout':
            case 'download-failed':
                return `Could not download '${name}' from iCloud`
            case 'cancelled':
                return `Could not open file: ${name} (import cancelled)`
            default:
                return `Could not open file: ${name}`
        }
    }

    private getFileName(path?:string):string {
        if (!path)
            return ''

        try {
            return this.getBindings().path.parse(path).base ?? path
        }
        catch {
            return path
        }
    }

    private validateVideoUrl(route:Route,folderUri:string, folderFiles:ReadDirResult[]) {

        const {video}= route?.details??{}
        const {file,url,format} = video??{}

        // Basenames and a count only - never the folder listing or an absolute path (a desktop
        // NAS scan can carry thousands of entries with paths that embed usernames/share names).
        this.logEvent({message:'validateVideoUrl', file:this.getFileName(file), url:this.getFileName(url), format, folderFileCount:folderFiles.length})

        const routeDetail = route.details
        if (format==='avi') {
            const replaced = this.useMatchingMp4(route, folderUri, folderFiles)

            // mobile cannot play AVI at all, all other platforms convert it while it is played
            if (this.isMobile()) {
                if (!replaced)
                    this.rejectAviVideo(url ?? file)
                return
            }
        }
        if (routeDetail.video.file) {
            routeDetail.video.file = this.resolveVideoUri(routeDetail.video.file,folderUri,folderFiles)

        }
    }

    /** Lets the route play an MP4 of the same name instead of its AVI video, if the folder has one */
    private useMatchingMp4(route:Route, folderUri:string, folderFiles:ReadDirResult[]):boolean {
        const {video} = route.details
        const url = this.findMatchingMp4(video.url, folderUri, folderFiles)
        const file = this.findMatchingMp4(video.file, folderUri, folderFiles)
        const mp4Url = url ?? file
        if (!mp4Url)
            return false

        if (url)
            video.url = url
        if (file)
            video.file = file
        video.format = 'mp4'
        route.description.videoFormat = 'mp4'
        route.description.videoUrl = mp4Url

        this.logEvent({message:'using mp4 instead of avi', file:this.getFileName(mp4Url)})
        return true
    }

    private rejectAviVideo(videoRef?:string):never {
        this.logEvent({message:'video check failed', url:videoRef})
        throw new Error(videoRef ? 'AVI video not supported' : 'no video found')
    }

    /** @returns the reference to the MP4 that has the same name as the referenced AVI, if there is one */
    private findMatchingMp4(videoRef:string|undefined, folderUri:string, folderFiles:ReadDirResult[]):string|undefined {
        // the listing is the one of the route file's folder: it says nothing about a video stored
        // elsewhere. Mobile routes cannot reference videos outside of that folder.
        if (!videoRef || (!this.isMobile() && !this.isInFolder(videoRef, folderUri)))
            return

        return findMp4Replacement(videoRef, folderFiles.map( f => f.name))
    }

    /** Checks if a video reference (path or local URL) points into the folder - a bare file name always does */
    private isInFolder(videoRef:string, folderUri:string):boolean {
        const segments = (ref:string) => safeDecode(ref)
            .replace(/^(file|video|incyclist):/i, '')
            .split(/[/\\]/)
            .filter(s => s!=='')
            .map(s => s.toLowerCase())

        const videoDir = segments(videoRef).slice(0, -1)
        return videoDir.length===0 || videoDir.join('/')===segments(folderUri).join('/')
    }

    private async _ingest(routes:ParsedRoute[], observer: Observer): Promise<void> {

        await waitNextTick()

        const service = this.getRouteList()
        const db = this.getRoutesDBLoader()

        const target = routes.filter( r=> !r.parseError)

        const total = target.length
        let errors = 0
        const failedRoutes: FailedRoute[] = []
        const importedRoutes: Route[] = []

        for (let i = 0; i < target.length; i++) {
            if (this.isCancelled)
                continue

            const {route} = target[i]??{};
            const existing = target[i].alreadyImported ? service.findCard(route) : null

            try {
                observer.emit('ingest-progress', { current: i + 1, total, currentName: route.title})
                await this.ingestOne(route, existing, service, db)
                importedRoutes.push(route)
            }
            catch(err:any) {
                const reason = err?.message ?? String(err)
                errors++
                failedRoutes.push({ name: route.title, reason, code: mapErrorToImportCode(err) })
                observer.emit('ingest-error', { name: route.title, reason })

            }
        }
        const skipped = routes.length - target.length
        this.logEvent({message:'import route library: ingest completed', folder:routes[0]?.folderName,
            ingestSummary: { cntImported:importedRoutes.length, cntSkipped:skipped, cntError:errors } })
        observer.emit('ingest-complete', { imported:importedRoutes.length, skipped, errors, failedRoutes,importedRoutes })
    }

    /** Saves one parsed route to the library and refreshes its card in place if it already existed. */
    private async ingestOne(
        route: Route,
        existing: ReturnType<ReturnType<typeof this.getRouteList>['findCard']> | null,
        service: ReturnType<typeof this.getRouteList>,
        db: ReturnType<typeof this.getRoutesDBLoader>
    ): Promise<void> {
        if (existing) {
            this.logEvent({message:'route updated (library import)',route:route.title})
        }

        route.description.tsImported = Date.now()

        try {
            await this.getPreviewStore().adoptOnImport(route)
        }
        catch (err) {
            // a preview is optional - a route is never rejected over one, and the
            // copy is retried later
            this.logError(err as Error, 'adoptPreview', { title: route?.title })
        }

        // never rejects - a missing shape is backfilled on the first details load
        await this.getRouteShapeStore().saveOnImport(route)

        await db.save(route,true)
        service.addRoute(route,existing? 'import': 'user')

        try{
            const cardInfo =  service.findCard(route)
            cardInfo?.card?.verify()
        } catch {
            // ignore
        }
        if (existing ) {
            // route item was replaced in-place, force UI to refresh
            existing.card.emitUpdate()
        }
    }



    private resolveVideoUri(videoRef: string, folderUri: string, folderFiles: ReadDirResult[]): string {
        if (videoRef.startsWith('http://') || videoRef.startsWith('https://')) {
            return videoRef
        }
        if (videoRef.startsWith('content://')) {
            return videoRef
        }
        // a video the parser has already resolved to a URL (e.g. the `video://` URL of an RLV
        // route) - there is nothing left to look up in the listing
        if (!this.isMobile() && /^[a-z][a-z0-9+.-]*:\/\//i.test(videoRef)) {
            return videoRef
        }
        if (videoRef.startsWith('/') || /^[A-Za-z]:[/\\]/.test(videoRef)) {
            if (this.isMobile())
                throw new Error('Absolute video path references are not supported')
            return videoRef
        }
        // Relative reference — look up the file URI from the folder listing
        const match = folderFiles.find(f => f.name.toLowerCase() === videoRef.toLowerCase())
        if (!match)
            throw new Error(`Video file not found in folder: ${videoRef}`)
        return match.uri
    }    



    private async upsertImportHistory(folderInfo: FolderInfo, routeCount: number): Promise<void> {
        try {
            const treeUri = this.normaliseTreeUri(folderInfo.uri)
            const repo = JsonRepository.create('importedLibraries')
            const names = (await repo.list()) ?? []
            const all = await Promise.all(names.map(n => repo.read(n)))

            // records written before normalisation may spell the same folder differently -
            // the first one is kept, any further ones are removed
            const matching = names.filter((_, i) => {
                const lib = all[i] as unknown as ImportedLibrary | undefined
                return typeof lib?.treeUri==='string' && this.normaliseTreeUri(lib.treeUri)===treeUri
            })
            const [kept, ...duplicates] = matching
            const existing = (kept===undefined ? undefined : all[names.indexOf(kept)]) as unknown as ImportedLibrary | undefined
            for (const duplicate of duplicates)
                await repo.delete(duplicate)

            const id = existing?.id ?? uuidv4()
            await repo.write(id, {
                id,
                treeUri,
                displayName: folderInfo.displayName,
                lastScanned: new Date().toISOString(),
                routeCount
            })
        } catch (err) {
            this.logError(err, 'upsertImportHistory', { folder: folderInfo.displayName })
        }
    }

    /**
     * One spelling per folder for the import history: a plain filesystem path loses trailing
     * separators (never reducing a root to nothing) and gets an upper-case Windows drive letter.
     * A uri with a scheme (`content://`, `file://`, ...) is platform-issued and kept verbatim.
     */
    private normaliseTreeUri(uri: string): string {
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(uri))
            return uri

        let end = uri.length
        while (end > 0 && (uri[end-1]==='/' || uri[end-1]==='\\'))
            end--
        const trimmed = uri.slice(0, end)
        const withDrive = trimmed.replace(/^([a-z]):/, (_, drive: string) => `${drive.toUpperCase()}:`)

        if (withDrive==='')
            return uri.slice(0, 1)          // the filesystem root, '/' or '\'
        if (/^[A-Z]:$/.test(withDrive))
            return withDrive + uri.charAt(2)  // a drive root keeps its separator: 'C:\'
        return withDrive
    }

    private buildFileInfo(uri: string, ext: string): FileInfo {
        const { dir, base, name } = this.getBindings().path.parse(uri)
        
        return {
            type: 'file',
            url: uri,
            filename: uri,
            base,
            name,
            dir,
            ext,
            delimiter: uri?.startsWith('content://') ? '%2F' : '/'
        }
    }

    private getImportProps(parsed:ParsedRoute, session:ImportDisplayProps) {
        return session.routes.find( r=> r.fileUri === parsed.controlFileUri)
    }


    private buildRouteDisplayItem(parsed:ParsedRoute, session:ImportDisplayProps, observer?:IObserver):RouteDisplayItem {
        const {route,alreadyImported,parseError,format,controlFileUri,folderName} = parsed
        const descr = route?.description??{}

        const [C,U] = this.getUnitConversionShortcuts()
        const distance = descr.distance===undefined ? undefined : {
                value: C( descr.distance,'distance',{digits:1}),
                unit: U('distance')
            }


        const path = this.getBindings().path
        const info = path.parse(controlFileUri)
        const importProps = this.getImportProps(parsed, session)

        return {
            id:route?.description?.id??info?.base,
            fileUri: controlFileUri,
            duplicateOf: parsed.duplicateOf,
            distance,
            label: route?.title??info?.base,
            folder: folderName,
            alreadyImported,
            parseState: importProps?.parseState??'waiting',
            importable: parseError==null,
            format,
            errorReason:parseError,
            errorCode: parsed.parseErrorCode,
            observer: observer??new Observer()
        }

    }

    private getCompanionExts(parsers: ParserFactory, primaryExt: string): string[] {
        try {
            const matching = parsers.suppertsExtension(primaryExt)
            const parser = matching.find(p => p.getPrimaryExtension() === primaryExt)
            return parser?.getCompanionExtensions() ?? []
        } catch {
            return []
        }
    }

    /**
     * The first file the route needs that is not next to it in its folder.
     *
     * @returns the missing file's extension, or `undefined` when everything is there
     */
    private findMissingCompanion(parsers: ParserFactory, primaryExt: string, baseName: string, folderFiles: ReadDirResult[]): string|undefined {
        return this.getCompanionExts(parsers, primaryExt).find(compExt => !folderFiles.some(
            f =>
                this.getExtension(f.name).toLowerCase() === compExt.toLowerCase() &&
                f.name.toLowerCase().startsWith(baseName.toLowerCase())
        ))
    }

    private getBaseName(filename: string): string {
        const ext = this.getExtension(filename)
        return filename.slice(0, filename.length - ext.length - 1)
    }

    private getExtension(filename: string): string {
        const dot = filename.lastIndexOf('.')
        return dot >= 0 ? filename.slice(dot + 1).toLowerCase() : ''
    }

    private isMobile():boolean {
        return isMobileApp(this.getBindings()?.appInfo?.getChannel())
    }

    @Injectable
    protected getRouteList() {
        return useRouteList()
    }

    @Injectable
    protected getBindings() {
        return getBindings()
    }

    @Injectable 
    protected getRoutesDBLoader() {
        return useRoutesDbLoader() 
    }

    @Injectable
    protected getPreviewStore() {
        return usePreviewStore()
    }

    @Injectable
    protected getRouteShapeStore() {
        return useRouteShapeStore()
    }

    @Injectable
    protected getParsers() {
        return useParsers()
    }

    protected getUnitConversionShortcuts() {
        return this.getUnitConverter().getUnitConversionShortcuts()
    }

    @Injectable
    protected getUnitConverter() {
        return useUnitConverter()
    }

}

/** Returns the singleton RouteLibraryScannerService instance. */
export const useRouteLibraryScanner = (): RouteLibraryScannerService => new RouteLibraryScannerService()
