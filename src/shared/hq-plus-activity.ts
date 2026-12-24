// Custom build (hq-feed-mechanical T1): the «Activity» block over the Board's dock — what the router and
// the owner's Approve did, newest first, built from the feed's lines with no model and no parsing:
// the router's own words («Ann: … → chat (project)» and its outcome) are shown as they were written.
import { HQ_JOURNAL_KIND } from './hq-journal'
import type { HqPlusLogItem } from './hq-plus-log'
import { createMarkdownFenceTracker } from './markdown/markdown-fence-scanner'
import { markdownPlainLine } from './markdown/markdown-plain-line'
import { splitOutgoingApprovalBody } from './outgoing-approval/outgoing-approval-bell'

export const HQ_PLUS_ACTIVITY_SHOWN = 60

export type HqPlusActivityRow = {
  id: string
  at: number
  mark: string
  text: string
  project: string | null
  /** The chat a click opens; null when the line names none. */
  sessionId: string | null
  /** Codex 02.12: the sent message's words to find in the chat; null — the line's own text is searched. */
  reveal: string | null
}

const MESSAGE_LINE_MIN = 8

/** An Approve card's message as sent: the draft's text (the bell's body holds place and head lines first). */
function sentText(item: Extract<HqPlusLogItem, { kind: 'card' }>): string | null {
  const text = item.entry?.body ?? (item.body ? splitOutgoingApprovalBody(item.body).text : '')
  // Why: the chat draws Markdown; its textContent has no marks, link syntax or code ticks.
  // Why no fences: a «```ts» opener is not drawn; the code under it is, and «```x```» is inline code.
  const fences = createMarkdownFenceTracker()
  const lines = (text ?? '')
    .split('\n')
    .filter((line) => {
      // Why the state: «~~~x» inside a ``` block is code the chat draws, not a delimiter.
      const inside = fences.insideFence
      return !fences.consume(line) || fences.insideFence === inside
    })
    .map((line) => markdownPlainLine(line))
  return lines.find((line) => line.length >= MESSAGE_LINE_MIN) ?? (clean(text ?? '') || null)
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
        sessionId: item.sessionId === 'new' ? null : item.sessionId,
        reveal: null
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
        sessionId: item.sessionId,
        reveal: sentText(item)
      })
    }
  }
  return rows
    .filter((row) => row.text)
    .sort((a, b) => b.at - a.at)
    .slice(0, limit)
}

/** The line's words, with its project when they do not name it. */
export function hqPlusActivityText(row: HqPlusActivityRow): string {
  const project = row.project?.trim()
  return project && !row.text.includes(`(${project})`) ? `${row.text} (${project})` : row.text
}
