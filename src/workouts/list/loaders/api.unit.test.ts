import {IncyclistWorkoutsApi} from '../../base/api'
import { Plan, Workout } from '../../base/model/Workout'
import {WorkoutsApiLoader} from './api'


const testData = [
    { id:'1',type:'workout', name:'1', steps:[ ], repeat:1},
    { id:'2',type:'workout', name:'2', steps:[ ], repeat:1},
    { id:'3',type:'plan', name:'plan', workouts:[ 
        {week:1, day:1, workout:'1'},
        {week:2, day:1, workout:'1'}
    ]},
]

describe('WorkoutsApiLoader',()=>{

    describe('load',()=>{


        test('e2e test - should only be executed manually',async ()=>{

            const api = new IncyclistWorkoutsApi()
            api.getWorkouts = jest.fn().mockResolvedValue(testData)
           
            
            const loader = new WorkoutsApiLoader()
            const observer = loader.load()
            const workouts:Array<Workout|Plan> = []

            const load = () => new Promise (  (done)=> {
                observer.on( 'workout.added', workout=>{
                    workouts.push(workout)                
                })
                observer.on( 'workout.updated', workout=>{
                    console.log('updated ',workout.id, workout.name, workout.hash)
                })

                observer.on( 'done', done)
            })

            await load()
            expect(workouts.length).toBe(3)
            
        },6000)

        test('failed request: emits done and releases the observer so a later load retries',async ()=>{
            const api = new IncyclistWorkoutsApi()
            api.getWorkouts = jest.fn().mockResolvedValue(undefined)

            const loader = new WorkoutsApiLoader()
            const observer = loader.load()
            const added = jest.fn()
            observer.on('workout.added', added)
            await new Promise( done=> observer.on('done', done))

            expect(added).not.toHaveBeenCalled()
            await new Promise( done=> setTimeout(done,10))

            api.getWorkouts = jest.fn().mockResolvedValue(testData)
            const second = loader.load()
            expect(second).not.toBe(observer)
            await new Promise( done=> second.on('done', done))
        })

        test('rejected request: emits done',async ()=>{
            const api = new IncyclistWorkoutsApi()
            api.getWorkouts = jest.fn().mockRejectedValue(new Error('offline'))

            const loader = new WorkoutsApiLoader()
            const observer = loader.load()
            await new Promise( done=> observer.on('done', done))
        })
    })

})