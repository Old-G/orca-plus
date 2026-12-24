import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { OgeVerifyContext } from '../kernel/part'
import { OgeTx } from '../store/oge-tx'

/** Orca+'s base and OGE's own as they were on one day. */
export type FrozenCopy = { pulseDb: string; tx: OgeTx; close: () => void }

/** What a replay of past days reads. Never the live base: Orca+ overwrites when a chat was closed. */
export function openFrozen({
  frozenDir,
  pulseDb: live
}: Pick<OgeVerifyContext, 'frozenDir' | 'pulseDb'>): FrozenCopy {
  if (!frozenDir) {
    throw new Error('oge: a replay needs frozenDir in config.json, the folder of a frozen copy')
  }
  const pulseDb = join(frozenDir, 'pulse.db')
  const ogeDb = join(frozenDir, 'oge.db')
  for (const path of [pulseDb, ogeDb]) {
    if (!existsSync(path)) {
      throw new Error(`oge: no frozen copy at ${path}`)
    }
  }
  if (existsSync(live) && realpathSync(pulseDb) === realpathSync(live)) {
    throw new Error(`oge: ${pulseDb} is the live base, not a copy`)
  }
  const db = new DatabaseSync(ogeDb, { readOnly: true })
  return { pulseDb, tx: new OgeTx(db, 'frozen'), close: () => db.close() }
}
