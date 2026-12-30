/** what the plan asks the view to do */
export type PlanCommand =
    { type: 'load', id: string, url: string, offset: [number, number, number], kind: 'near' | 'far', ranges?: Array<[number, number]> } |
    { type: 'free', id: string }

/** state of one chunk. `loading`: files are being fetched (limited), `fetched`: files are here, the view prepares the chunk */
export type PlanState = { status: 'loading' | 'fetched' | 'loaded' | 'retry', attempts: number, retryAt?: number }
