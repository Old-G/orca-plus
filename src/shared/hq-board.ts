// Custom build (hq-organism, B1 29.11): `orca hq board` — the Lead's plan in up to 10 lines:
// going · waiting for the owner · waiting for people · waiting for the Lead · lost.
import { hqPlanRowDone, type HqPlanRow } from './hq-plan-rows'
import type { HqLiveSession } from './hq-sessions'

export type HqBoardItem = { id: string; text: string }

export type HqBoard = {
  plan: string
  /** Rows of the plan table, and how many of them are not DONE. */
  rows: number
  open: number
  /** Open rows that wait for another row or have no chat yet. */
  queued: number
  going: HqBoardItem[]
  owner: HqBoardItem[]
  people: HqBoardItem[]
  lead: HqBoardItem[]
  lost: HqBoardItem[]
}

export type HqBoardWaiting = {
  direction: 'on-me' | 'on-them'
  title: string
  person: string | null
}

export type HqBoardInput = {
  plan: string
  rows: HqPlanRow[]
  sessions: HqLiveSession[]
  waitings: HqBoardWaiting[]
  /** Addresses the sweep found work handed to with no chat on them. */
  lost: string[]
  /** Names the plan's status cells use for the owner (the host's `ORCA_HQ_OWNER_NAMES`), beside «owner». */
  ownerNames?: string[]
}

const OWNER = /(владел|owner)/i
const WAITING = /^[^\p{L}]*(ждёт|ждет|ждут|waiting)/iu
const HEX8 = /\b[0-9a-f]{8}\b/gi

/** The live chat a row's «Chat» cell names: by address, or by the first 8 characters of its session id. */
export function hqBoardSessionOf(chat: string, sessions: HqLiveSession[]): HqLiveSession | null {
  const cell = chat.toLowerCase()
  const ids = new Set((cell.match(HEX8) ?? []).map((id) => id.toLowerCase()))
  const found = sessions.filter(
    (session) =>
      (session.address !== null && cell.includes(session.address.toLowerCase())) ||
      ids.has(session.sessionId.slice(0, 8).toLowerCase())
  )
  // Why open first: a thread's closed older chats stay in the list; the one with a tab is the worker.
  return found.find((session) => session.tabOpen) ?? found[0] ?? null
}

export function buildHqBoard(input: HqBoardInput): HqBoard {
  const names = (input.ownerNames ?? []).map((name) => name.trim().toLowerCase()).filter(Boolean)
  const ownerWaits = (status: string) =>
    OWNER.test(status) || names.some((name) => status.toLowerCase().includes(name))
  const board: HqBoard = {
    plan: input.plan,
    rows: input.rows.length,
    open: 0,
    queued: 0,
    going: [],
    owner: [],
    people: [],
    lead: [],
    lost: input.lost.map((address) => ({ id: address, text: address }))
  }
  for (const row of input.rows) {
    if (hqPlanRowDone(row.status)) {
      continue
    }
    board.open++
    const item = { id: row.id, text: row.task }
    const session = hqBoardSessionOf(row.chat, input.sessions)
    if (WAITING.test(row.status)) {
      if (ownerWaits(row.status)) {
        board.owner.push(item)
      } else if (session?.tabOpen) {
        // A row that says «waits» while its chat is open: the chat is the one waiting, say whom.
        board.people.push({ id: row.id, text: row.status })
      } else {
        board.queued++
      }
      continue
    }
    if (!session || !session.tabOpen) {
      board.queued++
    } else if (session.state === 'waiting') {
      board.owner.push(item)
    } else if (!session.midTurn && session.state === 'done') {
      board.lead.push(item)
    } else {
      board.going.push(item)
    }
  }
  for (const waiting of input.waitings) {
    const item = { id: waiting.person ?? 'wait', text: waiting.title }
    if (waiting.direction === 'on-me') {
      board.owner.push(item)
    } else {
      board.people.push(item)
    }
  }
  return board
}

const LINE_MAX = 110

function line(label: string, items: HqBoardItem[], show: (item: HqBoardItem) => string): string {
  if (items.length === 0) {
    return `${label} (0)`
  }
  const text = items.map(show).join(' · ')
  const clipped = text.length > LINE_MAX ? `${text.slice(0, LINE_MAX - 1)}…` : text
  return `${label} (${items.length}): ${clipped}`
}

/** At most 10 lines: a header and the five groups, plus a tail for what is not on any of them. */
export function formatHqBoard(board: HqBoard): string {
  const ids = (item: HqBoardItem) => item.id
  return [
    `${board.plan}: ${board.rows} rows, ${board.open} not DONE${board.queued > 0 ? `, ${board.queued} queued` : ''}`,
    line('идёт', board.going, ids),
    line('ждёт Глеба', board.owner, (item) => `${item.id} ${item.text}`.trim()),
    line('ждёт людей', board.people, (item) => `${item.id} ${item.text}`.trim()),
    line('ждут лида', board.lead, ids),
    line('lost', board.lost, ids)
  ].join('\n')
}
