import type { LoadButtonMode } from '../../workouts/ride/types'
import type { RideControlsHintContent, RideControlsHintItem, RideMenuAction, RidePageDisplayProps } from './types'

// English-only for now - no i18n system exists yet

const MENU_KEY: RideControlsHintItem = { symbol: 'OK', label: 'Menu', description: 'Press OK to open the ride menu' }
const UNDO_KEY: RideControlsHintItem = { symbol: 'Back', label: 'Undo', description: 'Press Back to undo a change, while UNDO is shown' }
const PAUSE_KEY: RideControlsHintItem = { symbol: 'Play/Pause', label: 'Pause / resume', description: 'Press Play/Pause to pause or resume the ride' }

const UP_DOWN = '▲ ▼'
const LEFT_RIGHT = '◀ ▶'
const RIDE_MESSAGE = 'Start pedalling to start your ride'
const ADJUST_INTRO = 'Use the arrow keys of your remote to adjust your resistance:'

export interface RemoteControlsHintProps {
    workoutAttached: boolean
    loadButtonMode: LoadButtonMode
    /** step of the up/down keys, as set by the rider: % in a workout, gears when shifting */
    loadIncrement: number
    /** step of the left/right keys, in gears */
    bigIncrement: number
    /** what the up/down and left/right keys change in a ride in ERG mode, in Watt */
    watts: { small: number, big: number }
}

/** What the keys of a TV remote do in the current ride */
export const getRemoteControlsHint = (props: RemoteControlsHintProps): RideControlsHintContent => {
    const { workoutAttached, loadButtonMode, loadIncrement, bigIncrement, watts } = props

    if (workoutAttached) {
        return {
            message: 'Start pedalling to start the workout',
            legendIntro: 'Use the arrow keys of your remote to control your workout:',
            legend: [
                { symbol: LEFT_RIGHT, label: 'Step back / forward', description: 'Press left or right to step back or forward through the workout' },
                { symbol: UP_DOWN, label: `Load ±${loadIncrement}%`, description: `Press up or down to raise or lower your target load by ${loadIncrement}%` },
                MENU_KEY, UNDO_KEY, PAUSE_KEY
            ]
        }
    }

    if (loadButtonMode === 'power') {
        return {
            message: RIDE_MESSAGE,
            legendIntro: ADJUST_INTRO,
            legend: [
                { symbol: UP_DOWN, label: `Power ±${watts.small}W`, description: `Press up or down to raise or lower your ERG power target by ${watts.small}W` },
                { symbol: LEFT_RIGHT, label: `Power ±${watts.big}W`, description: `Press left or right for a bigger adjustment: ±${watts.big}W` },
                MENU_KEY, UNDO_KEY, PAUSE_KEY
            ]
        }
    }

    if (loadButtonMode === 'gear') {
        return {
            message: RIDE_MESSAGE,
            legendIntro: ADJUST_INTRO,
            legend: [
                { symbol: UP_DOWN, label: `Gear ±${loadIncrement}`, description: `Press up or down to shift gear by ${loadIncrement}` },
                { symbol: LEFT_RIGHT, label: `Gear ±${bigIncrement}`, description: `Press left or right for a bigger adjustment: ±${bigIncrement} gears` },
                MENU_KEY, UNDO_KEY, PAUSE_KEY
            ]
        }
    }

    // the arrow keys can't change anything, so there is nothing to undo either
    return { message: RIDE_MESSAGE, legendIntro: 'Use the keys of your remote:', legend: [MENU_KEY, PAUSE_KEY] }
}

export interface RemoteMenuActionProps {
    cornerWidget?: RidePageDisplayProps['cornerWidget']
    prevRidesMode?: 'hidden' | 'condensed' | 'list'
    canStopWorkout: boolean
}

/**
 * What is a button of its own on the ride screen, as entries of the Ride Menu: while riding, the keys of a TV
 * remote adjust the ride, so they can't reach those buttons.
 */
export const getRemoteMenuActions = ({ cornerWidget, prevRidesMode, canStopWorkout }: RemoteMenuActionProps): RideMenuAction[] => {
    const actions: RideMenuAction[] = []

    if (cornerWidget)
        actions.push({ id: 'toggle-corner-widget', label: cornerWidget === 'workout' ? 'Show Elevation' : 'Show Steps' })
    if (prevRidesMode && prevRidesMode !== 'hidden')
        actions.push({ id: 'toggle-prev-rides', label: prevRidesMode === 'condensed' ? 'Show Previous Rides' : 'Hide Previous Rides' })
    if (canStopWorkout)
        actions.push({ id: 'stop-workout', label: 'Stop Workout', final: true })

    return actions
}
