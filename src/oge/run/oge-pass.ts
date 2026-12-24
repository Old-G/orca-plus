import type { OgePart } from '../kernel/part'
import { CORE_SOURCES } from '../read-orca/pulse-core-sources'
import { readPlans } from '../read-orca/plan-files'
import { openPulse, readSource } from '../read-orca/pulse-source'
import type { OgeStore } from '../store/oge-store'

const EVENT_PAGE = 500

export type OgePassResult = {
  rows: number
  plans: number
  events: number
  /** What failed, by source or part; the rest of the pass went on without it. */
  errors: Record<string, string>
  /** The live base and the plans were read to the end; a part's own failure does not change it. */
  complete: boolean
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** One look: the live base, the plans, then each part over the events it has not had yet. */
export async function runPass(options: {
  store: OgeStore
  pulseDb: string
  runsDir: string
  parts: readonly OgePart[]
  pageRows?: number
}): Promise<OgePassResult> {
  const { store, parts } = options
  const result: OgePassResult = { rows: 0, plans: 0, events: 0, errors: {}, complete: false }
  try {
    const pulse = openPulse(options.pulseDb)
    try {
      for (const source of [...CORE_SOURCES, ...parts.flatMap((part) => part.sources ?? [])]) {
        try {
          result.rows += await readSource(pulse, store, source, { pageRows: options.pageRows })
        } catch (error) {
          result.errors[`read:${source.name}`] = reason(error)
        }
      }
    } finally {
      pulse.close()
    }
  } catch (error) {
    result.errors.pulse = reason(error)
  }
  try {
    result.plans = await readPlans(store, options.runsDir)
  } catch (error) {
    result.errors.plans = reason(error)
  }
  const required = ['pulse', 'plans', ...CORE_SOURCES.map((source) => `read:${source.name}`)]
  result.complete = required.every((name) => !(name in result.errors))
  for (const part of parts) {
    try {
      result.events += await feedPart(store, part)
      if (part.onPass) {
        store.transaction(part.name, part.onPass)
      }
    } catch (error) {
      result.errors[`part:${part.name}`] = reason(error)
    }
  }
  return result
}

/** The part's writes and its cursor land together: a crash repeats nothing and skips nothing. */
export async function feedPart(store: OgeStore, part: OgePart): Promise<number> {
  const onEvents = part.onEvents
  if (!onEvents) {
    return 0
  }
  const cursor = `part:${part.name}`
  // Why a fixed end: a part's own writes are events too; they wait for the next pass.
  const end = Number(store.db.prepare('SELECT MAX(seq) AS seq FROM event').get()?.seq ?? 0)
  let fed = 0
  for (;;) {
    const count = store.transaction(part.name, (tx) => {
      const events = tx
        .eventsAfter(tx.state<number>(cursor) ?? 0, EVENT_PAGE)
        .filter((event) => event.seq <= end)
      if (events.length > 0) {
        onEvents(events, tx)
        tx.setState(cursor, events.at(-1)!.seq)
      }
      return events.length
    })
    fed += count
    if (count < EVENT_PAGE) {
      return fed
    }
    await new Promise((resolve) => setImmediate(resolve))
  }
}
