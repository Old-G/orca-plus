import type { OgeVerifyContext } from '../../kernel/part'
import { openFrozen } from '../../read-orca/frozen-copy'
import { openPulse } from '../../read-orca/pulse-source'
import { ledSince } from '../address/pulse-moment'
import { compareAll, reportSet, type Compared } from './compare'
import { readLabelledSets, type Labelled } from './labelled'
import { liveFlow, liveSince, reportLive, type LiveOne } from './live-flow'
import { replayFlow } from './orca-flow'

function readLive({ tx, pulseDb }: OgeVerifyContext): LiveOne[] {
  const pulse = openPulse(pulseDb)
  try {
    return liveFlow(tx, pulse)
  } finally {
    pulse.close()
  }
}

/** The labelled days stand still, so both the replay and its yardstick are the frozen copy. */
async function comparePast(
  context: OgeVerifyContext,
  labelled: readonly Labelled[]
): Promise<Compared[]> {
  const frozen = openFrozen(context)
  try {
    const { replayed, store } = await replayFlow(frozen.pulseDb, labelled, ledSince(frozen.tx))
    store.close()
    return compareAll(frozen.tx, replayed)
  } finally {
    frozen.close()
  }
}

/** `json` prints the rows themselves: real words of real people, only for the owner's own page. */
export async function verifyShadow(context: OgeVerifyContext): Promise<string[]> {
  const { tx, runsDir, args } = context
  const rows = await comparePast(context, readLabelledSets(runsDir))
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
