import { Singleton } from "../base/types";
import { AxiosInstance } from "axios";
import { IncyclistRestApiClient } from "../api";
import { useUserSettings } from "../settings";
import { IncyclistService } from "../base/service";
import { Injectable } from "../base/decorators";
import type { OSInfo } from "../api/appInfo";

const UPDATE_SERVER_URL = 'UPDATE_SERVER_URL'
const DEFAULT_DOMAIN = 'incyclist.com'

// update-check requests should fail fast rather than rely on an incidental
// OS/network/proxy timeout - see FIXES_BACKLOG item #29
const UPDATE_CHECK_TIMEOUT_MS = 5000

type VersionInfo = {
    version: string,
    path: string,
    url?:string    
    downloadUrl?:string
}

@Singleton
export class IncyclistUpdatesApi extends IncyclistService{ 

    protected api: AxiosInstance

    constructor() {
        super('UpdatesApi')        
    }

    async getLatestAppVersion(platform:string, os?:Partial<OSInfo>):Promise<VersionInfo> {
        this.logEvent( {message:'getLatestAppVersion'})
        try {
            if (platform==='darwin') {
                return await this.getLatestMacAppVersion(os)
            }
            if (platform==='linux') {
                return await this.getLatestLinuxAppVersion()
            }
            if (platform.startsWith('win')) {
                return await this.getLatestWindowsAppVersion()
            }            
            this.logEvent({message:'error',fn:'getLatestAppVersion',error:'unknown platform',platform})
            
        }
        catch(err) {
            this.logError(err,'getLatestAppVersion',{platform})
            
        }
    }

    protected getApi():AxiosInstance {
        if (!this.api) {
            this.api = IncyclistRestApiClient.getClient(true)
            return this.api
        }
        return this.api
    }


    protected getBaseUrl():string {
        const domain = this.getSetting('DOMAIN',DEFAULT_DOMAIN)
        const defaultUrl = `https://updates.${domain}`
        const base:string = this.getSetting(UPDATE_SERVER_URL ,defaultUrl )
        return base;
    }

    protected async _get(url:string, config:Record<string,any> = {}) {
        const api = this.getApi()
        const baseUrl = this.getBaseUrl()

        return await api.get( baseUrl+url, { timeout: UPDATE_CHECK_TIMEOUT_MS, ...config } )
    }

    /**
     * Identifies errors that are an expected, already-handled outcome of an update
     * check (no connectivity, or the request timing out) rather than a real error
     * worth logging as such.
     */
    protected isExpectedError(err:Error):boolean {
        if (!err)
            return false
        if (err.message==='Network Error')
            return true
        if (/timeout/i.test(err.message ?? ''))
            return true
        return false
    }


    // macOS 11 (Darwin 20) cannot run the current app and has its own builds, per architecture
    protected getMacDownloadDir(os?:Partial<OSInfo>):string {
        if (os?.release?.startsWith('20.')) {
            const arch = os.arch==='arm64' ? 'arm64' : 'x64'
            return `/download/app/macos11/darwin/${arch}`
        }
        return '/download/app/latest/mac'
    }

    protected async getLatestMacAppVersion(os?:Partial<OSInfo>):Promise<VersionInfo>{
        try {
            const dir = this.getMacDownloadDir(os)
            const res = await this._get(`${dir}/latest-mac` )
            const domain = this.getSetting('DOMAIN',DEFAULT_DOMAIN)

            // istanbul ignore next
            if (!res)
                return;

            const version = res.data?.version
            const path = res.data?.path
            const downloadUrl = `${this.getBaseUrl()}${dir}/${path}`
            const url = `https://${domain}`

            return {version,path,url,downloadUrl}
        }
        catch (err) {
            if (!this.isExpectedError(err)) {
                this.logError(err,'getLatestMacAppVersion')
            }
        }

    }

    protected getSetting(key:string, def:any) {
        try {
            return this.getUserSettings().get(key, def)
        }
        catch {
            return def
        }
    }


    protected async getLatestLinuxAppVersion():Promise<VersionInfo>{
        try {
        
            const domain = this.getSetting('DOMAIN',DEFAULT_DOMAIN)
            const res = await this._get('/download/app/latest/linux/x64/latest-linux.yml' ) 
            // istanbul ignore next
            if (!res)
                return;

            const versionMatch = /version: (.*)/.exec(res.data)
            const version = versionMatch?.length===2 ? versionMatch[1] : undefined

            const pathMatch = /path: (.*)/.exec(res.data)
            const path = pathMatch?.length===2 ? pathMatch[1] : undefined
            const downloadUrl = `${this.getBaseUrl()}/download/app/latest/linux/x64/${path}`
            const url = `https://${domain}`

            return {version,path,url,downloadUrl}
        }
        catch (err) {
            if (!this.isExpectedError(err)) {
                this.logError(err,'getLatestLinuxAppVersion')
            }
        }


    }
    protected async getLatestWindowsAppVersion():Promise<VersionInfo>{
        try {
            const res = await this._get('/download/app/latest/win64/RELEASE' ) 
            const domain = this.getSetting('DOMAIN',DEFAULT_DOMAIN)
            // istanbul ignore next
            if (!res)
                return;

        
            const lines = res.data.split('\n')
            if (!lines?.length)
                return;
            
            const final = lines[lines.length-1]
            const versionMatch = / incyclist-([^\s]+)-full\.nupkg/.exec(final)
            const version = versionMatch?.length===2 ? versionMatch[1] : undefined

            const path = `incyclist-${version}-setup.exe`
            const downloadUrl = `${this.getBaseUrl()}/download/app/latest/win64/${path}`
            const url = `https://${domain}`

            return {version,path,url,downloadUrl}
        }
        catch (err) {
            if (!this.isExpectedError(err)) {
                this.logError(err,'getLatestWindowsAppVersion')
            }
        }
    }

    @Injectable
    getUserSettings() {
        return useUserSettings()
    }


}

