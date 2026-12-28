import { Interface } from 'readline';
import { DeviceAccessService } from './service';
import { AntInterface, InterfaceFactory } from 'incyclist-devices';
import { removeAllListeners } from 'cluster';

const OC = expect.objectContaining

describe('DeviceAccessService', () => {
    
  describe('enableInterface', () => {
    let service: DeviceAccessService;
    let ifaceName: string;
    let binding: any;
    let props: any;
    let mocks

    const logSpy = jest.fn()
    const eventSpy = jest.fn()

    const setupMocks =(props={}) => {
        service.logEvent = logSpy    
        service.on('interface-changed', eventSpy)

        mocks =  {
            InterfaceFactory: { create: jest.fn() },
            interface: {
                setBinding:jest.fn(),
                isConnected:jest.fn(),
                removeAllListeners:jest.fn(),
                on:jest.fn()
            }  
    
        }

        service.inject('InterfaceFactory', mocks.InterfaceFactory)
    }

    const cleanupMocks =() => {
        logSpy.mockClear()
        eventSpy.mockClear()
        service.removeAllListeners()
    }

    beforeEach(() => {
      service = new DeviceAccessService();
      ifaceName = 'test-iface';
      binding = { foo: 'bar' };
      props = { baz: 'qux' };

      setupMocks()
    });



    afterEach(() => {
        cleanupMocks()
        service.reset()
    });

    test('normal flow - disconnected interface', async () => {
        mocks.InterfaceFactory.create.mockReturnValue(mocks.interface)
        mocks.interface.isConnected.mockReturnValue(false)
        service.initInterface(ifaceName, binding, props);
        eventSpy.mockClear()

        await service.enableInterface(ifaceName);
        expect(eventSpy).toHaveBeenCalledWith('test-iface',{isScanning:false, name:'test-iface',state:'disconnected', enabled:true, interface:mocks.interface, properties:props})
        expect(logSpy).not.toHaveBeenCalled()
    });

    test('normal flow - disconnected interface with autoconnect', async () => {
        service.connect = jest.fn().mockResolvedValue(true)        
        mocks.InterfaceFactory.create.mockReturnValue(mocks.interface)
        mocks.interface.isConnected.mockReturnValue(false)

        service.initInterface(ifaceName, binding, props);
        eventSpy.mockClear()

        await service.enableInterface(ifaceName,null,{autoConnect:true});
        expect(eventSpy).toHaveBeenCalledWith('test-iface',OC({name:'test-iface',state:'disconnected'}))
        expect(eventSpy).toHaveBeenCalledWith('test-iface',OC({name:'test-iface',state:'connecting'}))
        expect(eventSpy).toHaveBeenCalledWith('test-iface',OC({name:'test-iface',state:'connected'}))
        expect(logSpy).not.toHaveBeenCalled()
    });

    test('normal flow - connected interface', async () => {
        mocks.InterfaceFactory.create.mockReturnValue(mocks.interface)
        mocks.interface.isConnected.mockReturnValue(true)
        service.initInterface(ifaceName, binding, props);
        eventSpy.mockClear()

        await service.enableInterface(ifaceName);
        expect(eventSpy).toHaveBeenCalledWith('test-iface',OC({name:'test-iface',state:'connected'}))               

        // 2nd call to enable an already enabled and connected interface, should not emit a state change
        eventSpy.mockClear()
        await service.enableInterface(ifaceName);
        expect(eventSpy).not.toHaveBeenCalled()

        // enable interface that was already enabled but lost connection
        mocks.interface.isConnected.mockReturnValue(false)
        eventSpy.mockClear()
        await service.enableInterface(ifaceName);
        expect(eventSpy).toHaveBeenCalledWith('test-iface',OC({name:'test-iface',state:'disconnected'}))               
        
    });

    test('normal flow - interface is scanning', async () => {
        mocks.InterfaceFactory.create.mockReturnValue(mocks.interface)
        mocks.interface.isConnected.mockReturnValue(true)
        service.isScanning = jest.fn().mockReturnValue(true)
        service.initInterface(ifaceName, binding, props);
        eventSpy.mockClear()

        await service.enableInterface(ifaceName);
        expect(eventSpy).not.toHaveBeenCalled()
        expect(logSpy).toHaveBeenCalledWith({message:'Illegal State, enable Interface cannot be called during an ongoing scan', interface:'test-iface'})
    
        
    });

    test('normal flow - unknown interface state', async () => {
        mocks.InterfaceFactory.create.mockReturnValue(mocks.interface)
        
        service.initInterface(ifaceName, binding, props);
        eventSpy.mockClear()

        await service.enableInterface(ifaceName);
        expect(eventSpy).toHaveBeenCalledWith('test-iface',OC({name:'test-iface',state:'disconnected'}))        
    });

    test('initial call with  no binding', async () => {
      await service.enableInterface(ifaceName);
      expect(eventSpy).toHaveBeenCalledWith('test-iface',{isScanning:false, name:'test-iface',state:'unavailable'})
      expect(logSpy).toHaveBeenCalledWith({message:'Interface has not been initialized with binding', interface:'test-iface'})
    });

    test('initial call with binding - connected interface', async () => {
        mocks.InterfaceFactory.create.mockReturnValue(mocks.interface)
        mocks.interface.isConnected.mockReturnValue(true)

        await service.enableInterface(ifaceName,binding);
        expect(eventSpy).toHaveBeenCalledWith('test-iface',OC({name:'test-iface',state:'connected'}))                      
        expect(logSpy).not.toHaveBeenCalled()
    });
  })


  describe('pauseBackgroundActivity/resumeBackgroundActivity with a reason', () => {
    let service: DeviceAccessService

    const setupInterfaces = (impls: Record<string, any>) => {
      (service as any).interfaces = Object.fromEntries(
        Object.entries(impls).map(([name, interfaceImpl]) => [name, { interface: interfaceImpl }])
      )
    }

    beforeEach(() => {
      service = new DeviceAccessService()
    })

    test('forwards the reason to the interfaces', async () => {
      const ble = { pauseBackgroundActivity: jest.fn().mockResolvedValue(undefined), resumeBackgroundActivity: jest.fn().mockResolvedValue(undefined) }
      setupInterfaces({ ble })

      await service.pauseBackgroundActivity('ride')
      await service.resumeBackgroundActivity('ride')

      expect(ble.pauseBackgroundActivity).toHaveBeenCalledWith('ride')
      expect(ble.resumeBackgroundActivity).toHaveBeenCalledWith('ride')
    })

    test('without a reason, the interfaces are called without one (app going to the background)', async () => {
      const ble = { pauseBackgroundActivity: jest.fn().mockResolvedValue(undefined) }
      setupInterfaces({ ble })

      await service.pauseBackgroundActivity()

      expect(ble.pauseBackgroundActivity).toHaveBeenCalledWith(undefined)
    })

    test('can be restricted to some interfaces', async () => {
      const ble = { pauseBackgroundActivity: jest.fn().mockResolvedValue(undefined) }
      const dc = { pauseBackgroundActivity: jest.fn().mockResolvedValue(undefined) }
      setupInterfaces({ ble, dc })

      await service.pauseBackgroundActivity('ride', ['ble'])

      expect(ble.pauseBackgroundActivity).toHaveBeenCalledWith('ride')
      expect(dc.pauseBackgroundActivity).not.toHaveBeenCalled()
    })

    test('an interface that does not implement it is skipped', async () => {
      setupInterfaces({ ant: {} })

      await expect(service.pauseBackgroundActivity('ride')).resolves.toBeUndefined()
    })
  })

  describe('enrichWithAccessState', () => {
    let service: DeviceAccessService;

    beforeEach(() => {
      service = new DeviceAccessService();
      service.logEvent = jest.fn()
      const iface = { setBinding: jest.fn(), isConnected: jest.fn(), removeAllListeners: jest.fn(), on: jest.fn() }
      service.inject('InterfaceFactory', { create: jest.fn().mockReturnValue(iface) })
    });

    afterEach(() => {
      service.reset()
    });

    test('marks an interface whose binding is unauthorized as permission denied', () => {
      service.initInterface('ble', { state: 'unauthorized' })

      const [ble] = service.enrichWithAccessState([{ name: 'ble', enabled: true } as any])

      expect(ble.permissionDenied).toBe(true)
    })

    test('leaves the flag out for any other binding state', () => {
      const binding = { state: 'poweredOff' }
      service.initInterface('ble', binding)

      const [off] = service.enrichWithAccessState([{ name: 'ble', enabled: true } as any])
      binding.state = 'poweredOn'
      const [on] = service.enrichWithAccessState([{ name: 'ble', enabled: true } as any])

      expect(off.permissionDenied).toBeUndefined()
      expect(on.permissionDenied).toBeUndefined()
    })

    test('follows the binding when the permission is granted later', () => {
      const binding = { state: 'unauthorized' }
      service.initInterface('ble', binding)
      expect(service.enrichWithAccessState([{ name: 'ble', enabled: true } as any])[0].permissionDenied).toBe(true)

      binding.state = 'poweredOn'
      expect(service.enrichWithAccessState([{ name: 'ble', enabled: true } as any])[0].permissionDenied).toBeUndefined()
    })

    test('clears the flag when already enriched interfaces are enriched again', () => {
      const binding = { state: 'unauthorized' }
      service.initInterface('ble', binding)
      const denied = service.enrichWithAccessState([{ name: 'ble', enabled: true } as any])
      expect(denied[0].permissionDenied).toBe(true)

      // the permission was granted, but Bluetooth is switched off
      binding.state = 'poweredOff'
      const granted = service.enrichWithAccessState(denied)

      expect(granted[0]).not.toHaveProperty('permissionDenied')
    })

    test('passes on what the Bluetooth binding knows about the access, as long as it says so', () => {
      const binding: { state: string, accessInfo?: { locationOff: boolean } } = { state: 'poweredOn', accessInfo: { locationOff: true } }
      service.initInterface('ble', binding)
      const before = service.enrichWithAccessState([{ name: 'ble', enabled: true } as any])
      expect(before[0].bluetooth).toEqual({ locationOff: true })

      delete binding.accessInfo
      expect(service.enrichWithAccessState(before)[0]).not.toHaveProperty('bluetooth')
    })
  })

  /*
  describe('pauseBackgroundActivity/resumeBackgroundActivity', () => {
    let service: DeviceAccessService

    const setupInterfaces = (impls: Record<string, any>) => {
      (service as any).interfaces = Object.fromEntries(
        Object.entries(impls).map(([name, interfaceImpl]) => [name, { interface: interfaceImpl }])
      )
    }

    beforeEach(() => {
      service = new DeviceAccessService()
    })

    test('calls pauseBackgroundActivity on every interface that implements it', async () => {
      const ble = { pauseBackgroundActivity: jest.fn().mockResolvedValue(undefined) }
      const ant = {} // no pauseBackgroundActivity - e.g. AntInterface today
      setupInterfaces({ ble, ant })

      await service.pauseBackgroundActivity()

      expect(ble.pauseBackgroundActivity).toHaveBeenCalled()
    })

    test('calls resumeBackgroundActivity on every interface that implements it', async () => {
      const ble = { resumeBackgroundActivity: jest.fn().mockResolvedValue(undefined) }
      setupInterfaces({ ble })

      await service.resumeBackgroundActivity()

      expect(ble.resumeBackgroundActivity).toHaveBeenCalled()
    })

    test('one interface rejecting does not stop the others from being paused', async () => {
      const ble = { pauseBackgroundActivity: jest.fn().mockRejectedValue(new Error('X')) }
      const dc = { pauseBackgroundActivity: jest.fn().mockResolvedValue(undefined) }
      setupInterfaces({ ble, dc })

      await expect(service.pauseBackgroundActivity()).resolves.toBeUndefined()

      expect(dc.pauseBackgroundActivity).toHaveBeenCalled()
    })

    test('does nothing when no interfaces are registered', async () => {
      setupInterfaces({})

      await expect(service.pauseBackgroundActivity()).resolves.toBeUndefined()
      await expect(service.resumeBackgroundActivity()).resolves.toBeUndefined()
    })
  })

  describe('initInterface', () => {})
  describe('disableInterface', () => {})
  describe('setInterfaceProperties', () => {})
  describe('connect', () => {})
  describe('disconnect', () => {})
  describe('scan', () => {})
  describe('scanForNew', () => {})
  describe('stopScan', () => {})
  describe('getProtocols', () => {})
  */
    
});