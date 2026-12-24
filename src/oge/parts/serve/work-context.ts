import type { OgeHealth } from '../../run/oge-loop'
import type { OgeRow, OgeTx } from '../../store/oge-tx'
import { liveChatOfWork } from '../works/live-chat'
import { replacedBy } from '../works/work-decisions'
import { isOwnWork } from '../works/work-of-chat'
import { readWorkPlan } from './work-plan'
import { EVERY_ROOM, findWork, viewWork, type WorkView } from './work-room'

const SHOWN = 5
const SHOWN_WAITS = 10

export type ContextRow = { id: string; task: string; status: string; chat: string }
export type ContextWait = {
  /** `them`: we wait for a person; `us`: a person waits for us; `owner`: a card waits for the owner's yes. */
  side: 'them' | 'us' | 'owner'
  who: string | null
  what: string
  since: number | null
  due: number | null
  link: string | null
}
export type ContextClaim = {
  claim: string
  by: string | null
  at: number | null
  link: string | null
}

/** All there is to know about one work, in one answer. */
export type WorkContext = {
  work: string
  key: string | null
  title: string | null
  state: string | null
  why: string | null
  goal: string | null
  /** `plan`: its goal line; `owner`: the owner's own words; `lead`: those words as the lead wrote them down. */
  goalSource: string | null
  /** What the owner said to start it, when `goal` is the plan's line. */
  asked: string | null
  /** Null when no plan stands behind this work or its file cannot be read. */
  step: { done: number; total: number; open: ContextRow[] } | null
  waits: ContextWait[]
  decisions: { at: number | null; text: string }[]
  proof: {
    /** A check was run and seen. */
    checked: ContextClaim[]
    failed: ContextClaim[]
    /** Only told: by a chat's report or by the plan's own DONE. */
    said: ContextClaim[]
  }
  lead: { chat: string; address: string | null } | null
  links: { what: string; url: string }[]
  /** How much there is besides what is shown; `hidden` belongs to other rooms. */
  more: { rows: number; waits: number; decisions: number; claims: number; hidden: number }
  /** When Orca+'s base was last read to the end. */
  asOf: number | null
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null
const number = (value: unknown): number | null => (typeof value === 'number' ? value : null)

/** One line, no longer than `max`. */
export function clip(value: unknown, max: number): string {
  const line = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  // Why by code points: half of an emoji is a broken character.
  const points = [...line]
  return points.length > max ? `${points.slice(0, max - 1).join('')}…` : line
}

class Hidden {
  count = 0
  /** Keeps what the room may see and counts the rest. */
  keep(rows: readonly OgeRow[], view: WorkView): OgeRow[] {
    const seen = rows.filter((row) => view.sees(text(row.chat_id)))
    this.count += rows.length - seen.length
    return seen
  }
}

function waitsOf(tx: OgeTx, view: WorkView, hidden: Hidden): ContextWait[] {
  const waits = tx.all(
    `SELECT w.*, p.name FROM wait w LEFT JOIN person p ON p.id = w.person_id
     WHERE w.work_id = ? AND w.status = 'open' ORDER BY w.created_at, w.id`,
    view.work
  )
  const cards = tx.all(
    `SELECT a.*, p.name FROM approval a LEFT JOIN person p ON p.id = a.person_id
     WHERE a.work_id = ? AND a.status = 'pending' ORDER BY a.created_at, a.id`,
    view.work
  )
  return [
    ...hidden.keep(cards, view).map((row) => ({
      side: 'owner' as const,
      who: null,
      what: clip([row.channel, row.operation, row.name, row.body].filter(Boolean).join(' · '), 240),
      since: number(row.created_at),
      due: null,
      link: null
    })),
    ...hidden.keep(waits, view).map((row) => ({
      side: row.direction === 'on-me' ? ('us' as const) : ('them' as const),
      who: text(row.name),
      what: clip(row.title ?? row.detail, 240),
      since: number(row.created_at),
      due: number(row.due_at),
      link: /^https?:/.test(String(row.source_url)) ? String(row.source_url) : null
    }))
  ]
}

function claimsOf(tx: OgeTx, view: WorkView, hidden: Hidden): Record<string, ContextClaim[]> {
  const claims: Record<string, ContextClaim[]> = { verified: [], failed: [], reported: [] }
  const rows = tx.all('SELECT * FROM evidence WHERE work_id = ? ORDER BY at DESC, id', view.work)
  for (const row of hidden.keep(rows, view)) {
    claims[String(row.kind)]?.push({
      claim: clip([row.claim, row.outcome].filter(Boolean).join(' → '), 240),
      by: text(row.verified_by),
      at: number(row.at),
      link: text(row.url)
    })
  }
  return claims
}

function threadsOf(tx: OgeTx, view: WorkView): { what: string; url: string }[] {
  const threads = tx
    .all(
      'SELECT thread, chat, at FROM works_trace WHERE work_id = ? ORDER BY at DESC, record',
      view.work
    )
    .filter((row) => view.sees(text(row.chat)))
    .map((row) => String(row.thread))
  const links: { what: string; url: string }[] = []
  for (const thread of new Set(threads)) {
    const url = tx.all(
      'SELECT url FROM message WHERE conversation_key = ? AND url IS NOT NULL ORDER BY at, id LIMIT 1',
      thread
    )[0]?.url
    if (url) {
      links.push({ what: thread, url: String(url) })
    }
    if (links.length === SHOWN) {
      break
    }
  }
  return links
}

/** Were holders and rooms read after this moment? If not, a row may have passed to another room since. */
function holdersReadAfter(tx: OgeTx, moment: number): boolean {
  const health = tx.state<OgeHealth>('health')
  const errors = health?.last?.errors ?? {}
  return (
    !!health?.goodAt &&
    health.goodAt - health.passMs > moment &&
    !('read:works_lock' in errors || 'read:works_origin' in errors)
  )
}

function describe(tx: OgeTx, view: WorkView, room: string): WorkContext {
  const hidden = new Hidden()
  const row = tx.get('work', view.work)
  const plan = readWorkPlan(text(row?.plan_path), text(row?.key))
  // In a plan shared with a third room only the rows this room's chats hold now are its own, and none while the
  // file is newer than what we know of the holders.
  const mine = new Set(
    view.mixed && plan && holdersReadAfter(tx, plan.changedAt)
      ? tx
          .all(
            `SELECT line, chat FROM works_lock l WHERE work_id = ?1 AND at =
               (SELECT MAX(at) FROM works_lock WHERE work_id = ?1 AND line = l.line)`,
            view.work
          )
          .filter((lock) => view.sees(text(lock.chat)))
          .map((lock) => String(lock.line))
      : []
  )
  const own = (line: { id: string }): boolean => !view.mixed || mine.has(line.id)
  const open = plan?.open.filter(own) ?? []
  const done = plan?.done.filter(own) ?? []
  hidden.count += (plan ? plan.open.length + plan.done.length : 0) - open.length - done.length

  const waits = waitsOf(tx, view, hidden)
  const noted = hidden
    .keep(tx.all("SELECT * FROM approval WHERE work_id = ? AND kind = 'decision'", view.work), view)
    .filter((decision) => !replacedBy(tx, String(decision.id)))
    .map((decision) => ({ at: number(decision.decided_at), text: String(decision.body ?? '') }))
  const planned = plan?.decisions ?? []
  hidden.count += view.mixed ? planned.length : 0
  const decisions = [...noted, ...(view.mixed ? [] : planned)].sort(
    (a, b) => (b.at ?? 0) - (a.at ?? 0)
  )

  const claims = claimsOf(tx, view, hidden)
  const judged = Object.values(claims).some((list) => list.length > 0)
  const said = judged
    ? claims.reported!
    : done.map((line) => ({
        claim: clip(`${line.id} ${line.task}: ${line.status}`, 240),
        by: 'plan',
        at: null,
        link: null
      }))
  const live = liveChatOfWork(tx, view.work)
  const leadRoom =
    live && tx.all('SELECT room FROM works_origin WHERE chat = ?', live.chat)[0]?.room
  // Why also from the room above: whoever carries a row must know whom to report to.
  const leadSeen = room === EVERY_ROOM || leadRoom === room || leadRoom === EVERY_ROOM
  const aim = view.mixed ? null : (plan?.goal ?? null)
  const words = text(row?.goal)
  const firstChat = view.work.startsWith('chat:') ? tx.get('chat', view.work.slice(5)) : undefined
  const past = (list: readonly unknown[], max = SHOWN): number => Math.max(0, list.length - max)

  return {
    work: view.work,
    key: text(row?.key),
    title: clip(row?.title ?? firstChat?.address, 200) || null,
    state: text(row?.state),
    why: view.mixed ? null : text(row?.state_why) && clip(row!.state_why, 200),
    goal: (aim ?? words) && clip(aim ?? words, 800),
    goalSource: aim ? 'plan' : text(row?.goal_source),
    asked: aim && words && clip(words, 400),
    step: plan && {
      done: done.length,
      total: open.length + done.length,
      open: open.slice(0, SHOWN).map((line) => ({
        id: line.id,
        task: clip(line.task, 200),
        status: clip(line.status, 200),
        chat: clip(line.chat, 80)
      }))
    },
    waits: waits.slice(0, SHOWN_WAITS),
    decisions: decisions
      .slice(0, SHOWN)
      .map((decision) => ({ at: decision.at, text: clip(decision.text, 400) })),
    proof: {
      checked: claims.verified!.slice(0, SHOWN),
      failed: claims.failed!.slice(0, SHOWN),
      said: said.slice(0, SHOWN)
    },
    lead:
      live && leadSeen
        ? { chat: live.chat, address: text(tx.get('chat', live.chat)?.address) }
        : null,
    links: [
      ...(row?.plan_path && !view.mixed ? [{ what: 'plan', url: String(row.plan_path) }] : []),
      ...threadsOf(tx, view)
    ],
    more: {
      rows: past(open),
      waits: past(waits, SHOWN_WAITS),
      decisions: past(decisions),
      claims: past(claims.verified!) + past(claims.failed!) + past(said),
      hidden: hidden.count
    },
    asOf: tx.state<{ goodAt: number | null }>('health')?.goodAt ?? null
  }
}

/** The one answer behind both the command and MCP. Null: no such work, or it is another room's. */
export function workContext(tx: OgeTx, ref: string, room: string): WorkContext | null {
  // Why one snapshot: OGE writes on while this reads.
  tx.db.exec('BEGIN')
  try {
    const view = findWork(tx, ref, room)
    return view && describe(tx, view, room)
  } finally {
    tx.db.exec('COMMIT')
  }
}

/** The works of plans this room may see. */
export const planWorks = (tx: OgeTx, room: string): string[] =>
  tx
    .all('SELECT id FROM work ORDER BY id')
    .map((row) => String(row.id))
    .filter((id) => !isOwnWork(id) && viewWork(tx, id, room))
