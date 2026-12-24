import type { OgeVerifyContext } from '../../kernel/part'
import type { OgeTx } from '../../store/oge-tx'
import { isOpenChat } from '../works/live-chat'
import { MAX_WORKING, SILENT_AFTER_MS, SLEEP_AFTER_MS } from './dispatch-limits'

const DAY_MS = 24 * 60 * 60_000
const SHOWN = 10

type LiveChat = { id: string; address: string | null; state: string; at: number }

export type WouldDo = {
  working: LiveChat[]
  /** Over the eight: these would have waited. */
  queue: LiveChat[]
  /** «Working» but silent: these would be looked at, not restarted. */
  check: LiveChat[]
  sleep: LiveChat[]
  /** Idle for over a day: the base does not tell whether a process is still there. */
  old: number
  /** Started by a chat that is itself a worker, and not as its own next chat. */
  tooDeep: LiveChat[]
  /** Leads that passed their work to a next chat within a day; they would have stayed. */
  leadHandoffs: number
}

/** What the rules would do with the owner's chats now. Only reads: there is no window here to act through. */
export function wouldDo(tx: OgeTx): WouldDo {
  const now = tx.now()
  const open = tx
    .all(
      `SELECT id, address, state, closed_at, last_activity_at AS at, opened_at FROM chat
       WHERE closed_at IS NULL ORDER BY opened_at, id`
    )
    .filter((row) => isOpenChat(tx, row))
    .map((row) => row as unknown as LiveChat)
  const isQuiet = (chat: LiveChat, forMs: number): boolean => now - chat.at >= forMs
  const working = open.filter((chat) => chat.state === 'working')
  const active = working.filter((chat) => !isQuiet(chat, SILENT_AFTER_MS))
  const idle = open.filter((chat) => chat.state === 'done' || chat.state === 'idle')
  const startedByWorker = new Set(
    tx
      .all(
        `SELECT l.to_id FROM link l JOIN chat p ON p.id = l.from_id
         WHERE l.rel = 'launched' AND p.role IN ('worker', 'review') AND NOT EXISTS (
           SELECT 1 FROM link c WHERE c.rel = 'continues' AND c.from_id = l.to_id)`
      )
      .map((row) => String(row.to_id))
  )
  return {
    working: active,
    queue: active.slice(MAX_WORKING),
    check: working.filter((chat) => isQuiet(chat, SILENT_AFTER_MS)),
    sleep: idle.filter((chat) => isQuiet(chat, SLEEP_AFTER_MS) && !isQuiet(chat, DAY_MS)),
    old: idle.filter((chat) => isQuiet(chat, DAY_MS)).length,
    tooDeep: open.filter((chat) => !isQuiet(chat, DAY_MS) && startedByWorker.has(chat.id)),
    leadHandoffs: tx.all(
      `SELECT DISTINCT l.from_id FROM link l JOIN chat c ON c.id = l.from_id
       WHERE l.rel = 'continues' AND l.at >= ? AND c.role IN ('lead', 'sublead')`,
      now - DAY_MS
    ).length
  }
}

export function verifyDispatch({ tx }: OgeVerifyContext): string[] {
  const would = wouldDo(tx)
  const named = (['queue', 'check', 'sleep', 'tooDeep'] as const).flatMap((what) =>
    would[what].slice(0, SHOWN).map((chat) => `  ${what} ${chat.address ?? chat.id}`)
  )
  return [
    `WOULD working=${would.working.length}/${MAX_WORKING} queue=${would.queue.length} check=${would.check.length} sleep=${would.sleep.length} old_idle=${would.old} too_deep=${would.tooDeep.length} lead_handoffs_24h=${would.leadHandoffs} acted=0`,
    ...named
  ]
}
