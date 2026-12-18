// Offline comparison. node --experimental-strip-types scripts/hq-router-replay-1218.ts
// <copy.db> [day] [--before ISO] [--zone Europe/Minsk] [--snapshots file.jsonl] [--legacy-rows file]
// No model, inferred roster, message bodies or archive writes.
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { tsImport } from 'tsx/esm/api'
import type * as WindowInput from './hq-router-replay-window'
import type * as Measurements from './hq-router-measure'

// Only recount the original biased run. Its saved labels can never become candidates or current scores.
function archivedOnly(path: string) {
  const [header, ...lines] = readFileSync(path, 'utf8').split(/\r?\n/)
  const index = header.split('\t').indexOf('ok')
  const outcomes = lines.map((line) => line.split('\t')[index])
  const ok = outcomes.filter((value) => value === 'ok').length
  const total = ok + outcomes.filter((value) => value === 'MISS').length
  return total ? { router_match: ok, router_total: total } : null
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      zone: { type: 'string' },
      before: { type: 'string' },
      snapshots: { type: 'string', multiple: true },
      'legacy-rows': { type: 'string' },
      'no-model': { type: 'boolean' }
    }
  })
  const [path, day = '2026-12-18'] = positionals
  if (!path) {
    throw new Error('Expected <copy.db> [day] [--before ISO] [--snapshots file.jsonl]')
  }
  const origin = pathToFileURL(process.argv[1]).href
  const { replayWindow } = (await tsImport(
    './hq-router-replay-window.ts',
    origin
  )) as typeof WindowInput
  const { measuredDay, measureChoices, compareSnapshots } = (await tsImport(
    './hq-router-measure.ts',
    origin
  )) as typeof Measurements
  const window = replayWindow(day, values.zone, values.before)
  const db = new DatabaseSync(path, { readOnly: true })
  db.exec('BEGIN')
  const { rows, ...dayCounts } = measuredDay(db, window)
  db.close()
  const key = process.env.ORCA_HQ_ROUTER_SHADOW_KEY
  if (values.snapshots && (!key || key.length < 32)) {
    throw new Error('Missing observation key')
  }
  const comparison =
    values.snapshots && key
      ? compareSnapshots(
          rows,
          values.snapshots.map((file) => readFileSync(file, 'utf8')).join('\n'),
          key,
          window
        )
      : null
  const historical = measureChoices(rows)
  const biasedArchiveOnly = values['legacy-rows'] ? archivedOnly(values['legacy-rows']) : undefined
  console.log(
    JSON.stringify({
      ...window,
      mode: 'historical-approximation',
      ...dayCounts,
      historical,
      comparison,
      biasedArchiveOnly,
      replaySends: 0
    })
  )
  if (!historical.proposed.exactFirst || (comparison && !comparison.proposedFirst)) {
    process.exitCode = 2
  }
}
void main()
