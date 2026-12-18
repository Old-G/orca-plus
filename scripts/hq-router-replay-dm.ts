// Offline, aggregate-only. Run with tsx scripts/hq-router-replay-dm.ts <cards.tsv> [day]
// [--zone Europe/Minsk] [--before ISO] [--db copy.db] [--step 30]. Never writes to the archive.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { archiveMessages, archiveReplies } from './hq-router-dm-archive'
import { playDm } from './hq-router-dm-playback'
import { replayWindow } from './hq-router-replay-window'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    zone: { type: 'string' },
    before: { type: 'string' },
    db: { type: 'string' },
    step: { type: 'string' }
  }
})
const [path, day = '2026-12-18'] = positionals
const window = replayWindow(day, values.zone, values.before)
const step = Number(values.step ?? 0)
if (!path || !Number.isInteger(step) || (step !== 0 && (step < 10 || step > 3600))) {
  throw new Error('Expected <cards.tsv> [day] [--step 10..3600]')
}
const db = values.db ? new DatabaseSync(values.db, { readOnly: true }) : undefined
db?.exec('BEGIN')
const { messages, ...excluded } = archiveMessages(readFileSync(path, 'utf8'), window, db)
db?.close()
const file = join(dirname(path), 'owner_dm_ts.tsv')
const owner = existsSync(file) ? archiveReplies(readFileSync(file, 'utf8'), window) : []
void playDm(messages, owner, window, step * 1000).then((result) => {
  console.log(
    JSON.stringify({
      ...window,
      source: db ? 'matched-direct' : 'truncated-archive',
      ownerFile: existsSync(file),
      excluded,
      ...result
    })
  )
  if (!result.incoming || !result.polls || !result.visibleMessages) {
    process.exitCode = 2
  }
})
