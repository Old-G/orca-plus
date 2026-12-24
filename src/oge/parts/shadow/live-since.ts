import type { OgeTx } from '../../store/oge-tx'

export const LIVE_SINCE = 'shadow:since'

/** From here on every answer was given with everything it stands on already read. */
export const liveSince = (tx: OgeTx): number | null => tx.state<number>(LIVE_SINCE)
