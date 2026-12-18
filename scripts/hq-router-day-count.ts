// Read-only, aggregate-only. tsx scripts/hq-router-day-count.ts [day] [db path] [--zone IANA] [--before ISO]
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { measuredDay, measureChoices } from './hq-router-measure'
import { replayWindow } from './hq-router-replay-window'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { zone: { type: 'string', default: 'Europe/Minsk' }, before: { type: 'string' } }
})
const [
  day = new Intl.DateTimeFormat('en-CA', { timeZone: values.zone }).format(new Date()),
  path = join(homedir(), 'Library/Application Support/orca-plus/orca-plus-pulse.db')
] = positionals
const window = replayWindow(day, values.zone, values.before)
const db = new DatabaseSync(path, { readOnly: true })
db.exec('BEGIN')
const report = measuredDay(db, window)
db.close()
const count = report.counters
const quality = measureChoices(report.rows)
console.log(
  `day=${day} zone=${window.zone} window=${new Date(window.from).toISOString()}..${new Date(window.to).toISOString()}`
)
console.log(`router_decisions=${count.decisions}`)
console.log(`owner_changed=${count.changed}`)
console.log(`skipped=${count.skipped}`)
console.log(`gone=${count.gone}`)
console.log(`chat_refused=${count.chat_refused}`)
console.log(`agreed=${count.agreed}`)
console.log(`cancelled=${count.cancelled}`)
console.log(`router_started=${count.router_start}`)
console.log(`open=${count.open}`)
console.log(`route_fix_events=${report.fixes}`)
console.log(`route_fix_not_counted=${report.fixesNotCounted}`)
console.log(`owner_choices=${quality.ownerChoices}`)
console.log(`chats_opened_after_decision=${report.openedAfterDecision}`)
console.log(`router_sends=${report.routerSends}`)
console.log(`quality=${JSON.stringify(quality)}`)
if (!quality.ownerChoices) {
  process.exitCode = 2
}
