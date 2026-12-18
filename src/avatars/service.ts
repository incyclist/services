import { IncyclistService } from "../base/service";
import { Singleton } from "../base/types";
import { Avatar, AvatarOption, Color } from "./types";

// The current rider wears a gold helmet (leader's jersey). Gold is not part of the pool, so no other rider gets it
export const CURRENT_RIDER_AVATAR:Avatar = { helmet:'#F2B705', shirt:'#1565C0' }

// Ordered by how well the colors can be told apart: the first riders to join get the most distinct shirts.
// Names that are hard to see on the map (yellow, lime, olive) or too close to another color (hotpink) are not used
export const AVATAR_COLORS:Array<Color> = [ '#1565C0', 'red', '#2E7D32', '#D81B60', 'black', '#6A1B9A', '#00897B', 'brown', 'orange', 'grey', 'white', '#1A237E', '#8E0000', 'violet', 'cyan', 'skyblue']

@Singleton
export class AvatarService extends IncyclistService {

    protected options: Array<AvatarOption>  =[]
    protected registered: Record<string,Avatar> = {}
    protected currentBucket:number = 0

    constructor() {
        super('Avatars')
        this.buildOptions()
    }

    setCurrentRiderAvatar(avatar: Avatar):void {
        this.cleanup('current',true)

        let currentOption = this.find(avatar) 
        if (!currentOption) {
            currentOption = {avatar,usageCnt:0}
            this.options.push(currentOption)
        }
        currentOption.usageCnt++
        this.registered.current = currentOption.avatar
    }

    get( id:string):Avatar {
        if (!this.registered[id])
            this.registered[id] = id==='current' ? this.getCurrentRiderAvatar() : this.getNextAvailable()
        return this.registered[id]
    }

    delete(id:string):void {
        this.cleanup(id)
    }

    deleteAll() {
        const currentAvatar = this.registered.current

        this.options.forEach( o=> {
            if (o)
                o.usageCnt=0
        }) 
        this.currentBucket = 0
        const currentOption = currentAvatar ? this.find(currentAvatar) : undefined
        if (currentOption)
            currentOption.usageCnt=1

        this.registered= currentAvatar ? {current:currentAvatar} : {}
    }


    protected buildOptions() {
        if (this.options?.length>0)
            return;

        this.options = []

        AVATAR_COLORS.forEach( helmet => {
            AVATAR_COLORS.forEach( shirt => {
                this.options.push({ avatar:{helmet,shirt},usageCnt:0})
            })
        })

    }

    protected getCurrentRiderAvatar():Avatar {
        let option = this.find(CURRENT_RIDER_AVATAR)
        if (!option) {
            option = {avatar:CURRENT_RIDER_AVATAR,usageCnt:0}
            this.options.push(option)
        }
        option.usageCnt++
        return option.avatar
    }

    protected getNextAvailable():Avatar {

        let available = this.options.find( a=>a?.usageCnt===this.currentBucket)
        if (!available) {
            this.currentBucket++

            // block current rider avatar
            const currentOption = this.find('current')
            if (currentOption)
                currentOption.usageCnt++
    
            available = this.options.find( a=>a?.usageCnt===this.currentBucket)
        }

        if (available)
            available.usageCnt++;

        return available?.avatar;
    }

    protected cleanup(id:string, isCurrent:boolean=false):void {
        if (this.registered[id]) {
            
            const prev = this.find(this.registered[id])
            if (prev) {
                if (isCurrent)
                    prev.usageCnt = 0
                else 
                    prev.usageCnt--
            }
            delete this.registered[id]
        }

        const currentAvatar = this.registered.current
        const inUse = this.options.filter(a=>!currentAvatar || (a.avatar.helmet!==currentAvatar.helmet && a.avatar.shirt!==currentAvatar.shirt )).sort( (a,b)=>b?.usageCnt-a?.usageCnt)
        this.currentBucket = inUse[0]?.usageCnt
    }

    protected find(avatar):AvatarOption {
        return this.options.find( a=>a.avatar.helmet === avatar.helmet && a.avatar.shirt===avatar.shirt)
    }


}


export const useAvatars = ()=>new AvatarService()
