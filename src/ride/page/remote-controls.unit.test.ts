import { getRemoteControlsHint, getRemoteMenuActions } from './remote-controls'

const base = { workoutAttached: false, loadButtonMode: 'hidden' as const, loadIncrement: 1, bigIncrement: 5, watts: { small: 5, big: 50 } }
const labels = (hint: { legend: Array<{ label: string }> }) => hint.legend.map(item => item.label)

describe('getRemoteControlsHint', () => {
    test('workout: steps and load', () => {
        const hint = getRemoteControlsHint({ ...base, workoutAttached: true, loadButtonMode: 'power', loadIncrement: 2 })
        expect(labels(hint)).toEqual(['Step back / forward', 'Load ±2%', 'Menu', 'Undo', 'Pause / resume'])
        expect(hint.message).toBe('Start pedalling to start the workout')
    })

    test('workout with virtual shifting: up/down shift gears', () => {
        const hint = getRemoteControlsHint({ ...base, workoutAttached: true, loadButtonMode: 'gear' })
        expect(labels(hint)).toEqual(['Step back / forward', 'Gear ±1', 'Menu', 'Undo', 'Pause / resume'])
    })

    test('workout without load control: up/down are not mentioned', () => {
        const hint = getRemoteControlsHint({ ...base, workoutAttached: true, loadButtonMode: 'hidden' })
        expect(labels(hint)).toEqual(['Step back / forward', 'Menu', 'Undo', 'Pause / resume'])
    })

    test('ERG mode: left/right are only called bigger if they are', () => {
        const description = (small: number) =>
            getRemoteControlsHint({ ...base, loadButtonMode: 'power', watts: { small, big: 50 } }).legend[1].description
        expect(description(5)).toMatch(/bigger/)
        expect(description(50)).not.toMatch(/bigger/)
    })

    test('ERG mode without a workout: power', () => {
        expect(labels(getRemoteControlsHint({ ...base, loadButtonMode: 'power' }))).toEqual(['Power ±5W', 'Power ±50W', 'Menu', 'Undo', 'Pause / resume'])
    })

    test('virtual shifting: gears', () => {
        expect(labels(getRemoteControlsHint({ ...base, loadButtonMode: 'gear' }))).toEqual(['Gear ±1', 'Gear ±5', 'Menu', 'Undo', 'Pause / resume'])
    })

    test('arrow keys without effect: only menu and pause', () => {
        expect(labels(getRemoteControlsHint(base))).toEqual(['Menu', 'Pause / resume'])
    })

    test.each(['power', 'gear', 'hidden'] as const)('never mentions swipes (%s)', (loadButtonMode) => {
        expect(JSON.stringify(getRemoteControlsHint({ ...base, loadButtonMode }))).not.toMatch(/swipe/i)
    })
})

describe('getRemoteMenuActions', () => {
    test('nothing to show', () => {
        expect(getRemoteMenuActions({ prevRidesMode: 'hidden', canStopWorkout: false })).toEqual([])
    })

    test('Stop Workout is last and marked as final', () => {
        expect(getRemoteMenuActions({ cornerWidget: 'workout', prevRidesMode: 'list', canStopWorkout: true })).toEqual([
            { id: 'toggle-corner-widget', label: 'Show Elevation' },
            { id: 'toggle-prev-rides', label: 'Hide Previous Rides' },
            { id: 'stop-workout', label: 'Stop Workout', final: true }
        ])
    })

    test('labels tell what comes next', () => {
        const actions = getRemoteMenuActions({ cornerWidget: 'elevation', prevRidesMode: 'condensed', canStopWorkout: false })
        expect(actions.map(a => a.label)).toEqual(['Show Steps', 'Show Previous Rides'])
    })
})
