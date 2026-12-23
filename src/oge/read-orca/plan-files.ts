import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { parseHqWorkPlan } from '../../shared/hq-work-plan'
import type { OgeStore } from '../store/oge-store'

const CURSOR = 'plans'

/** Lead plans (`<runs>/<key>.md`) that changed since the last look; returns how many were read. */
export async function readPlans(store: OgeStore, runsDir: string): Promise<number> {
  const seen = store.as('reader').state<Record<string, number>>(CURSOR) ?? {}
  const unread: string[] = []
  let read = 0
  for (const name of (await readdir(runsDir)).filter((file) => file.endsWith('.md')).sort()) {
    const path = join(runsDir, name)
    const key = name.slice(0, -3)
    let text: string
    let mtime: number
    try {
      mtime = (await stat(path)).mtimeMs
      if (seen[key] === mtime) {
        continue
      }
      text = await readFile(path, 'utf8')
    } catch (error) {
      // Why: a plan removed mid-scan is simply gone; any other failure means plans are missing here.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        unread.push(name)
      }
      continue
    }
    const plan = parseHqWorkPlan(key, text)
    seen[key] = mtime
    store.transaction('reader', (tx) => {
      tx.setState(CURSOR, seen)
      if (!plan) {
        return
      }
      let work = tx.all('SELECT id FROM work WHERE key = ?', key)[0]?.id
      if (!work) {
        work = `plan:${key}`
        tx.put('work', work, {
          key,
          title: plan.title,
          goal: plan.goQuote ?? plan.title,
          goal_source: 'lead',
          state: plan.closed ? 'done' : 'going',
          plan_path: path,
          created_at: Math.round(mtime)
        })
      }
      tx.event(
        'plan.changed',
        'work',
        String(work),
        { path, rows: plan.rows.length },
        `plan:${key}:${mtime}`
      )
    })
    read++
  }
  if (unread.length > 0) {
    throw new Error(`cannot read ${unread.length} plans, first ${unread[0]}`)
  }
  return read
}
