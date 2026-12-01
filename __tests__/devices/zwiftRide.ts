/**
 * A Zwift Ride on a fake BLE binding: two halves, which behave like the real ones as far as it has been measured.
 *
 * - each half sends a heartbeat while its buttons are subscribed
 * - each half answers the start command and the information request
 * - the right half passes its buttons on through the left half, until it is told to stop notifying them. That stays
 *   after a disconnect, and ends when they are subscribed again
 */
import { EventEmitter } from 'node:events'

export type Side = 'left'|'right'

const SERVICE = '0000fc82-0000-1000-8000-00805f9b34fb'
const BUTTONS = '00000002-19ca-4651-86e5-fa29dcdd09d1'
const COMMANDS = '00000003-19ca-4651-86e5-fa29dcdd09d1'
const REPLIES = '00000004-19ca-4651-86e5-fa29dcdd09d1'

const HEARTBEAT = '19'
const RELEASED = '2308ffffffff0f1a04080010001a04080110001a04080210001a0408031000'
// reply to the information request (serial numbers replaced), the last byte is the device type
const INFORMATION:Record<Side,string> = {
    left:  '3c080012310a2f0881041204000002011a0a5a776966742052696465320f30382d4141424243434444454546463a03422e3048015008',
    right: '3c080012310a2f0881041204000002011a0a5a776966742052696465320f30372d4141424243434444454546463a03422e3048015007',
}
const TYPES:Record<Side,number> = { left: 0x08, right: 0x07 }

/** every button: the key which is reported and the message which is sent while it is pressed */
export const BUTTON_MESSAGES:Record<Side,Record<string,string>> = {
    left: {
        'left':         '2308feffffff0f',
        'up':           '2308fdffffff0f',
        'right':        '2308fbffffff0f',
        'down':         '2308f7ffffff0f',
        'l-shift-up':   '2308fffdffff0f',
        'l-shift-down': '2308fffbffff0f',
    },
    right: {
        'a':            '2308efffffff0f',
        'b':            '2308dfffffff0f',
        'y':            '2308bfffffff0f',
        'z':            '2308fffeffff0f',
        'r-shift-up':   '2308ffdfffff0f',
        'r-shift-down': '2308ffbfffff0f',
    },
}

class FakeCharacteristic extends EventEmitter {
    _serviceUuid = SERVICE

    constructor(protected half:FakeHalf, public uuid:string, public properties:string[]) {
        super()
    }

    subscribe(callback:(err?:Error)=>void) {
        this.half.setSubscription(this.uuid, true)
        callback()
    }

    unsubscribe(callback:(err?:Error)=>void) {
        this.half.setSubscription(this.uuid, false)
        callback()
    }

    write(data:Buffer, _withoutResponse:boolean, callback?:(err?:Error)=>void) {
        this.half.onCommand(data)
        callback?.()
    }

    read(callback:(err:Error|undefined, data:Buffer)=>void) {
        callback(undefined, Buffer.from([]))
    }
}

export class FakeHalf extends EventEmitter {
    id:string
    powered = true
    connected = false
    protected subscriptions = new Set<string>()
    protected characteristics:FakeCharacteristic[]
    protected heartbeat:ReturnType<typeof setInterval>|undefined

    constructor(protected controller:FakeZwiftRide, public side:Side, public address:string) {
        super()
        this.id = address
        this.characteristics = [
            new FakeCharacteristic(this, BUTTONS, ['notify']),
            new FakeCharacteristic(this, COMMANDS, ['writeWithoutResponse']),
            new FakeCharacteristic(this, REPLIES, ['read','indicate']),
        ]
    }

    get advertisement() {
        const manufacturerData = this.controller.withManufacturerData ? Buffer.from([0x4a,0x09,TYPES[this.side]]) : undefined
        return { localName: 'Zwift Ride', serviceUuids: [SERVICE], manufacturerData }
    }

    async connectAsync() {
        if (!this.powered)
            throw new Error('not reachable')
        this.connected = true
    }

    async disconnectAsync() {
        this.close()
    }

    async discoverServicesAsync() {
        return [{ uuid: SERVICE }]
    }

    async discoverSomeServicesAndCharacteristicsAsync() {
        return { services: [{ uuid: SERVICE }], characteristics: this.characteristics }
    }

    /** the link gets lost, without the app asking for it */
    drop() {
        if (!this.connected)
            return
        this.close()
        this.emit('disconnect')
    }

    switchOff() {
        this.powered = false
        this.drop()
    }

    setSubscription(uuid:string, subscribed:boolean) {
        if (subscribed)
            this.subscriptions.add(uuid)
        else
            this.subscriptions.delete(uuid)

        if (uuid!==BUTTONS)
            return

        if (this.side==='right')
            this.controller.passingOn = subscribed

        clearInterval(this.heartbeat)
        if (subscribed)
            this.heartbeat = setInterval( ()=> { this.notify(BUTTONS, HEARTBEAT) }, 5000)
    }

    onCommand(data:Buffer) {
        if (data.subarray(0,6).toString()==='RideOn')
            this.reply(Buffer.from('RideOn').toString('hex'))
        else if (data.toString('hex')==='000800')
            this.reply(INFORMATION[this.side])
    }

    sendButtons(message:string) {
        this.notify(BUTTONS, message)
    }

    protected reply(message:string) {
        setTimeout( ()=> { this.notify(REPLIES, message) }, 10)
    }

    protected notify(uuid:string, message:string) {
        if (!this.connected || !this.subscriptions.has(uuid))
            return
        this.characteristics.find( c => c.uuid===uuid).emit('data', Buffer.from(message,'hex'), true)
    }

    protected close() {
        this.connected = false
        this.subscriptions.clear()
        clearInterval(this.heartbeat)
    }
}

export class FakeZwiftRide {
    passingOn = true
    withManufacturerData = false
    left:FakeHalf
    right:FakeHalf

    constructor(addresses:Record<Side,string>) {
        this.left = new FakeHalf(this, 'left', addresses.left)
        this.right = new FakeHalf(this, 'right', addresses.right)
    }

    get halves() {
        return [this.left, this.right]
    }

    /** presses and releases a button */
    press(side:Side, key:string) {
        const message = BUTTON_MESSAGES[side][key]
        const half = this[side]
        if (!half.powered)
            return

        half.sendButtons(message)
        half.sendButtons(RELEASED)
        if (side==='right' && this.passingOn) {
            setTimeout( ()=> {
                this.left.sendButtons(message)
                this.left.sendButtons(RELEASED)
            }, 100)
        }
    }
}

/** A BLE binding which finds the halves that are switched on and not connected */
export class FakeBleBinding extends EventEmitter {
    state = 'poweredOn'
    protected advertising:ReturnType<typeof setInterval>|undefined

    constructor(protected controller:FakeZwiftRide) {
        super()
    }

    startScanning(_services:string[], _allowDuplicates:boolean, callback?:(err?:Error)=>void) {
        callback?.()
        clearInterval(this.advertising)
        this.advertising = setInterval( ()=> {
            this.controller.halves
                .filter( half => half.powered && !half.connected)
                .forEach( half => this.emit('discover', half))
        }, 100)
    }

    stopScanning(callback?:()=>void) {
        clearInterval(this.advertising)
        callback?.()
    }

    pauseLogging() { /* nothing is logged */ }
    resumeLogging() { /* nothing is logged */ }
    setServerDebug() { /* nothing to debug */ }
}
