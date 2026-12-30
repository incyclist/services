import {Singleton} from '../../base/types'

import type { IAppInfo } from '../appInfo'
import type { IDownloadManager } from '../download'
import type { IFormPostBinding } from '../form/types'
import type { IFileSystem } from '../fs'
import type { ILogBinding } from '../logging/types'
import type { IMessageQueueBinding } from '../mq'
import type { IPathBinding } from '../path'
import type { IFileLoader, IJsonRepositoryBinding } from '../repository/types'
import type { INativeUI } from '../ui'
import type { IVideoProcessor } from '../video'
import type { ISecretBinding } from '../secret'
import type { ISerialBinding } from '../serial/types'
import type { ICryptoBinding } from '../crypto/types'
import type { IArchiveBinding } from '../archive/types'
import type { IFetchBinding } from '../fetch/types'
import type { IMapAvailabilityBinding } from '../mapAvailability/types'
import type { IFileAccessBinding } from '../fileAccess/types'
import type { ILocalLinkBinding } from '../localLink/types'
import type { ILoopbackPipeBinding } from '../loopbackPipe/types'
import type { ISecureStorageBinding } from '../secureStorage/types'


export interface IUserSettingsBinding {
    
    getAll(): Promise<any>
    set(key:string,value:any):Promise<boolean>
    save(settings:any,final?:boolean):Promise<boolean>
    canOverwrite(): boolean;
}

@Singleton
export class IncyclistBindings {
    public path?:IPathBinding
    public db:IJsonRepositoryBinding
    public loader?:IFileLoader
    public video?: IVideoProcessor
    public appInfo?: IAppInfo
    public fs?: IFileSystem
    public downloadManager?: IDownloadManager
    public form?:IFormPostBinding;
    public secret?:ISecretBinding
    public mapAvailability?:IMapAvailabilityBinding
    public mq: IMessageQueueBinding
    public ui: INativeUI
    public settings: IUserSettingsBinding
    public logging: ILogBinding
    public serial: ISerialBinding
    public crypto: ICryptoBinding
    public fetch?: IFetchBinding
    // Desktop only: unpacking of ZIP files. Absent elsewhere; features that need it stay inert.
    public archive?: IArchiveBinding
    // iOS only: access to files outside the app sandbox. Absent everywhere else, and every
    // feature built on it must stay inert when it is missing or reports isSupported()===false.
    public fileAccess?: IFileAccessBinding
    // Desktop only: the local-link transport. Absent on mobile and in the browser, and every
    // feature built on it must stay inert when it is missing or reports isSupported()===false.
    public localLink?: ILocalLinkBinding
    // Mobile only: the loopback byte pipe that carries media to the player on Android. Absent
    // elsewhere; media that needs it is reported unavailable when it is missing.
    public loopbackPipe?: ILoopbackPipeBinding
    // Mobile only: encrypted storage for the pairing secrets of the local-link. Absent elsewhere.
    public secureStorage?: ISecureStorageBinding
    public ant
    public ble
    public wifi
}

export const getBindings  = ()=> {
    return new IncyclistBindings() 
}

