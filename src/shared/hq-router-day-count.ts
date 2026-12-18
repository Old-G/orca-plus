// Router day count: of the cards the router decided in a day, how many did the owner change. Pure over
// router_log rows plus two facts the log lacks (when the chosen chat was opened, which chat the router
// last sent to without a refusal), so scripts/hq-router-day-count.ts and the test share one definition.
// «Changed» = the owner ended with a chat other than the router's decision: hand-sent elsewhere, «Wrong
// chat», a 👾 to another chat. Not changes: a chat refusing (not-mine*), the router's own no-chat start,
// the owner's «OK» on the chat the router moved the card to, and «new» vs a chat opened after the mark
// (the router offered a new chat and the owner opened one — the rule of goldChatOf in pulse-router-fix).

export type RouterDayRow = {
  key: string
  at: number
  how: string
  target: string
  chosen: string | null
  outcome: string | null
  reason: string | null
  /** sessions.opened_at of `chosen`, null when the chat is not a known session. */
  chosenOpenedAt: number | null
  /** The chat of the router's latest send for the key that no chat refused, if any. */
  lastSend: string | null
}

export type RouterDayClass =
  | 'agreed'
  | 'changed'
  | 'skipped'
  | 'cancelled'
  | 'gone'
  | 'chat_refused'
  | 'router_start'
  | 'open'

const isNew = (id: string): boolean => id.toLowerCase() === 'new'

export function classifyRouterRow(row: RouterDayRow): RouterDayClass {
  const reason = row.reason ?? ''
  if (row.outcome === 'gone') {
    return 'gone'
  }
  if (reason.startsWith('not-mine')) {
    return 'chat_refused'
  }
  // The owner's explicit «Wrong chat» is a disagreement with whatever chat held the card.
  if (reason === 'wrong-chat') {
    return 'changed'
  }
  if (reason.startsWith('no-chat-')) {
    return 'router_start'
  }
  if (row.outcome === 'cancelled') {
    return 'cancelled'
  }
  if (row.outcome === 'skipped' || (row.outcome && !row.chosen)) {
    return 'skipped'
  }
  if (!row.outcome) {
    return 'open'
  }
  const chosen = row.chosen ?? ''
  if (chosen === row.target) {
    return 'agreed'
  }
  if (isNew(row.target) && (isNew(chosen) || (row.chosenOpenedAt ?? 0) > row.at)) {
    return 'agreed'
  }
  // «OK» on the chat the router itself moved the card to after a refusal.
  if (reason === 'ok' && row.lastSend === chosen) {
    return 'agreed'
  }
  return 'changed'
}

export type RouterDayCount = Record<RouterDayClass, number> & {
  decisions: number
  changes: { row: RouterDayRow; why: string }[]
}

export function countRouterDay(rows: RouterDayRow[]): RouterDayCount {
  const count: RouterDayCount = {
    decisions: rows.length,
    agreed: 0,
    changed: 0,
    skipped: 0,
    cancelled: 0,
    gone: 0,
    chat_refused: 0,
    router_start: 0,
    open: 0,
    changes: []
  }
  for (const row of rows) {
    const kind = classifyRouterRow(row)
    count[kind] += 1
    if (kind === 'changed') {
      count.changes.push({ row, why: row.reason === 'wrong-chat' ? 'wrong chat' : 'other chat' })
    }
  }
  count.changes.sort((a, b) => a.row.at - b.row.at)
  return count
}

/** [start, end) of a calendar day in a time zone as epoch ms: consecutive local midnights, DST-safe. */
export function dayBounds(day: string, timeZone = 'Asia/Jerusalem'): [number, number] {
  return [midnight(day, timeZone), midnight(nextDay(day), timeZone)]
}

function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + 1)
  return date.toISOString().slice(0, 10)
}

function midnight(day: string, timeZone: string): number {
  const guess = Date.parse(`${day}T00:00:00Z`)
  const offsetAt = (ms: number): number => {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      })
        .formatToParts(new Date(ms))
        .map((p) => [p.type, p.value])
    )
    const local = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second)
    )
    return local - Math.floor(ms / 1000) * 1000
  }
  // Two passes: the offset at the guess, then at the corrected instant (it can differ across a DST switch).
  const first = guess - offsetAt(guess)
  return guess - offsetAt(first)
}
