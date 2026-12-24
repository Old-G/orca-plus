import type { OgeEvent } from './contract'
import type { OgeTx } from '../store/oge-tx'
import type { PulseSource } from '../read-orca/pulse-source'

export type OgeMigration = { version: number; sql: string }

export type OgeVerifyContext = {
  tx: OgeTx
  pulseDb: string
  runsDir: string
  args: readonly string[]
  home?: string
  /** Folder of the frozen copy (`pulse.db`, `oge.db`); replays read it through `openFrozen`. */
  frozenDir?: string
}

export type OgeHostContext = { home: string; port?: number }

/** `problem`: why it does not work right now, for `oge health`; null when it does. */
export type OgeService = {
  stop: () => void
  problem: () => string | null
  /** Right after each look; `goodAt`: the last one that read everything, null until there is one. */
  looked?: (goodAt: number | null) => void
}

/** One row of the plan. Everything it owns lives in its folder under `src/oge/parts`. */
export type OgePart = {
  row: `${'g' | 'l'}${number}`
  name: string
  /** Its own tables, named `<name>_…`; versions count from 1 inside the part. */
  migrations?: readonly OgeMigration[]
  /** Extra reads of the live base. */
  sources?: readonly PulseSource[]
  /** Every event once, in order, from the first one on; the cursor moves in the same transaction. */
  onEvents?: (events: readonly OgeEvent[], tx: OgeTx) => void
  /** Once in every pass, after the events and also without any: for what changes with no event. */
  onPass?: (tx: OgeTx) => void
  /** `oge <name> …` for chats and the owner; returns the exit code. It opens the base itself, to read. */
  commands?: Record<string, (context: OgeHostContext, args: readonly string[]) => number>
  /** Lives beside the looks in the running process; its failure stops nothing else. `off`: why nothing runs. */
  start?: (context: OgeHostContext) => OgeService | { off: string }
  /** Lines printed by `oge verify <row>`. */
  verify?: (context: OgeVerifyContext) => readonly string[] | Promise<readonly string[]>
}
