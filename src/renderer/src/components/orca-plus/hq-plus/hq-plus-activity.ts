// Custom build (hq-feed-mechanical T1): the «Activity» block over the Board's dock — what the router and
// the owner's Approve did, newest first, built from the feed's lines with no model and no parsing:
// the router's own words («Ann: … → chat (project)» and its outcome) are shown as they were written.
import { HQ_JOURNAL_KIND } from '../../../../../shared/hq-journal'
import type { HqPlusLogItem } from '../../../../../shared/hq-plus-log'

export const HQ_PLUS_ACTIVITY_SHOWN = 60

export type HqPlusActivityRow = {
  id: string
  at: number
  mark: string
  text: string
  project: string | null
  /** The chat a click opens; null when the line names none. */
  sessionId: string | null
}

// A rejected Approve sent nothing, so it is no action here.
const APPROVE_MARK: Record<string, string> = { approve: '✅', edit: '✏️' }

function clean(text: string): string {
  return text.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()
}

/** Router lines and Approve sends, newest first. Anything else in the feed is not an action. */
export function hqPlusActivityRows(
  items: readonly HqPlusLogItem[],
  limit = HQ_PLUS_ACTIVITY_SHOWN
): HqPlusActivityRow[] {
  const rows: HqPlusActivityRow[] = []
  for (const item of items) {
    if (item.kind === 'line' && item.journalKind === HQ_JOURNAL_KIND.routerOutcome) {
      rows.push({
        id: item.id,
        at: item.at,
        mark: '👾',
        text: clean(item.title),
        project: item.project,
        sessionId: item.sessionId === 'new' ? null : item.sessionId
      })
    } else if (
      item.kind === 'card' &&
      item.type === 'approve' &&
      item.done?.by === 'action' &&
      item.done.action &&
      APPROVE_MARK[item.done.action]
    ) {
      rows.push({
        id: item.id,
        at: item.done.at ?? item.at,
        mark: APPROVE_MARK[item.done.action],
        text: clean(item.title),
        project: item.project,
        sessionId: item.sessionId
      })
    }
  }
  return rows
    .filter((row) => row.text)
    .sort((a, b) => b.at - a.at)
    .slice(0, limit)
}
