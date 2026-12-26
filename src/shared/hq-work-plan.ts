// Custom build (hx-work-card, T2 10.12): a Lead's plan (HQ/runs/<plan>.md) read as one piece of work —
// its title, the Lead line, the owner's go quote, the rows and the `## Decisions` lines. The work card in
// pulse (pulse-works.ts) is built from this and the pulse records; nothing here touches the database.
import { hqPlanHasOpenRow, hqPlanRows, type HqPlanRow } from './hq-plan-rows'

export type HqWorkPlan = {
  /** The plan file name without `.md` — the work's key. */
  key: string
  title: string
  leadAddress: string | null
  /** The session id (or its 8-character prefix) in the Lead line's parentheses. */
  leadSessionRef: string | null
  /** `Lead chat: нет` — the plan has no Lead right now. */
  leadPaused: boolean
  /** The «…» after `<Name>'s go:` in the Lead line: often the Lead's retelling, not the owner's words. */
  goQuote: string | null
  /** A `Статус: ЗАКРЫТ` / `Status: closed` line or «ПЛАН ЗАКРЫТ» anywhere. */
  closed: boolean
  rows: HqPlanRow[]
  /** Some row still waits for work, also one `rows` leaves out («1», «T1 (DEV-1)»). */
  hasOpenRow: boolean
  /** The bullet lines of `## Decisions`, without the leading `- `. */
  decisions: string[]
}

const LEAD_LINE = /^Lead chat:[ \t]*(.*)$/m
// Why any name: the format names the owner ("<Name>'s go"), and the owner is a setting, not code.
const GO_QUOTE = /\p{L}+['\u2019]s go:\s*\u00ab([^\u00bb]+)\u00bb/u
const CLOSED =
  /^(?:\*\*)?(?:\u0421\u0442\u0430\u0442\u0443\u0441|Status)(?:\*\*)?:\s*(?:\u0417\u0410\u041a\u0420\u042b\u0422|CLOSED|DONE)|\u041f\u041b\u0410\u041d \u0417\u0410\u041a\u0420\u042b\u0422(?![\p{L}\p{N}])/imu
const SESSION_REF = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\b/g
const ADDRESS = /(?<![\w./-])[\w.-]+\/[\w.-]+/g

/** The session ids (full or 8-character prefixes) and thread addresses a plan cell names. */
export function hqChatRefs(cell: string): { sessionRefs: string[]; addresses: string[] } {
  const sessionRefs = [...new Set(cell.match(SESSION_REF) ?? [])]
  const addresses = [...new Set(cell.match(ADDRESS) ?? [])].filter(
    (address) => !sessionRefs.includes(address)
  )
  return { sessionRefs, addresses }
}

function titleOf(text: string, key: string): string {
  const heading = /^#[ \t]+(.+)$/m.exec(text)?.[1]?.trim()
  if (!heading) {
    return key
  }
  return heading.replace(/^LEAD[ \t]*\u00b7[ \t]*/i, '').trim() || key
}

function decisionsOf(text: string): string[] {
  const lines = text.split('\n')
  const start = lines.findIndex((line) =>
    /^##[ \t]+(?:Decisions|\u0420\u0435\u0448\u0435\u043d\u0438\u044f)(?![\p{L}\p{N}])/iu.test(line)
  )
  if (start === -1) {
    return []
  }
  const out: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (/^##?[ \t]/.test(line)) {
      break
    }
    const bullet = /^[-*][ \t]+(.+)$/.exec(line.trim())
    if (bullet) {
      out.push(bullet[1].trim())
    }
  }
  return out
}

/** The plan as a work; null when the file has no `Lead chat:` line (not a Lead's plan). */
export function parseHqWorkPlan(key: string, text: string): HqWorkPlan | null {
  const lead = LEAD_LINE.exec(text)
  if (!lead) {
    return null
  }
  const leadValue = lead[1].trim()
  const leadPaused = /^(?:\u043d\u0435\u0442|none|\u2014|-)(?![\p{L}\p{N}])/iu.test(leadValue)
  const refs = leadPaused ? { sessionRefs: [], addresses: [] } : hqChatRefs(leadValue)
  return {
    key,
    title: titleOf(text, key),
    leadAddress: refs.addresses[0] ?? null,
    leadSessionRef: refs.sessionRefs[0] ?? null,
    leadPaused,
    goQuote: GO_QUOTE.exec(leadValue)?.[1]?.trim() || null,
    closed: CLOSED.test(text),
    rows: hqPlanRows(text),
    hasOpenRow: hqPlanHasOpenRow(text),
    decisions: decisionsOf(text)
  }
}

/** `stateWhy` of a plan with open rows and no movement for a week: it stands, it is not finished. */
export const HQ_WORK_STANDS = '7 дней без движения'

export type PulseWorkState = 'going' | 'waiting' | 'done'

/** A plan row for the Progress screen. Unlike `rows` it has every row of the plan, the moved ones too. */
export type PulseWorkTask = {
  id: string
  task: string
  /** The plan's Project cell as written; hq-progress-project.ts reads a project out of it. */
  project: string | null
  /** The project of the row's chat. */
  chatProject?: string | null
  /** The chat that took the row last; null when the plan and the launches name none. */
  sessionId: string | null
  status: string
  done: boolean
  /** It was on the Progress screen (hq-work-done.ts): only the owner's Done takes it off. */
  kept?: true
}

/** One work as the pulse card shows it (works.card). Read-only: built, never acted on. */
export type PulseWorkCard = {
  key: string
  title: string
  planPath: string
  /** source `owner`: found verbatim in the owner's sent messages; `lead`: the plan's own words. */
  goal: { text: string; source: 'owner' | 'lead'; link: string | null }
  state: PulseWorkState
  stateWhy: string
  /** Session ids of the Lead, its handoffs, the row chats and the chats they launched. */
  chats: string[]
  rows: { id: string; status: string; done: boolean }[]
  waitingOn: { waitingId: string; person: string | null; title: string; since: number }[]
  decided: string[]
  saidTo: { to: string; text: string; at: number; link: string | null }[]
  ownerDid: { what: string; at: number | null }[]
  tasks: PulseWorkTask[]
}
