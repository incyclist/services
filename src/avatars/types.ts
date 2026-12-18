
export type NamedColor = 'yellow' |'red' |'blue' | 'green' | 'purple'| 'orange'| 'hotpink'| 'brown'| 'grey'| 'black'| 'white' | 'violet' | 'lime' | 'olive' | 'cyan' | 'skyblue'
export type HexColor = `#${string}`

export type Color = NamedColor | HexColor

export type Avatar  = {
    helmet: Color,
    shirt:Color,
    type?: string
}

export type AvatarOption = {
    avatar: Avatar,
    usageCnt: number
}

