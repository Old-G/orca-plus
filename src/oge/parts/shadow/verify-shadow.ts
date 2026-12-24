import type { OgeVerifyContext } from '../../kernel/part'
import { openPulse } from '../../read-orca/pulse-source'
import type { OgeTx } from '../../store/oge-tx'
import type { LedSince } from '../address/pulse-moment'
import { compareAll, reportSet } from './compare'
import { readLabelledSets } from './labelled'
import { liveFlow, liveSince, reportLive, type LiveOne } from './live-flow'
import { replayFlow } from './orca-flow'

/** When each chat began to lead each work, by the dated records of the running OGE. */
const ledSince = (tx: OgeTx): LedSince[] =>
  tx
    .all(
      `SELECT l.work_id, l.chat, MAX(COALESCE(l.since, 0), COALESCE(c.opened_at, 0)) AS since
       FROM works_lead l JOIN chat c ON c.id = l.chat`
    )
    .map((row) => ({ work: String(row.work_id), chat: String(row.chat), since: Number(row.since) }))

function readLive({ tx, pulseDb }: OgeVerifyContext): LiveOne[] {
  const pulse = openPulse(pulseDb)
  try {
    return liveFlow(tx, pulse)
  } finally {
    pulse.close()
  }
}

/** `json` prints the rows themselves: real words of real people, only for the owner's own page. */
export async function verifyShadow(context: OgeVerifyContext): Promise<string[]> {
  const { tx, pulseDb, runsDir, args } = context
  const { replayed, store } = await replayFlow(pulseDb, readLabelledSets(runsDir), ledSince(tx))
  store.close()
  const rows = compareAll(tx, replayed)
  const live = readLive(context)
  const since = liveSince(tx)
  if (args[0] === 'json') {
    // Why: a row that starts its series is its own head, and JSON cannot hold that.
    const flat = rows.map((one) => ({ ...one, row: { ...one.row, head: one.row.head.name } }))
    return [JSON.stringify({ rows: flat, live, since })]
  }
  const base = rows.filter(({ row }) => row.set === 'base')
  const unseen = rows.filter(({ row }) => row.set === 'unseen')
  const from = since === null ? '-' : new Date(since).toISOString()
  return [
    `COMPARE base=${base.length} unseen=${unseen.length} live=${live.length} since=${from}`,
    ...reportSet('BASE (the rules were fitted on these days)', base),
    ...reportSet(
      'UNSEEN seen=yes (18.12, earlier replays saw it)',
      unseen.filter(({ row }) => row.seen)
    ),
    ...reportSet(
      'UNSEEN seen=no (too few for a share)',
      unseen.filter(({ row }) => !row.seen)
    ),
    ...reportLive(live)
  ]
}
