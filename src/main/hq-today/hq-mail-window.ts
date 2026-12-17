import type { HqMailLedgerDeps, HqMailLedgerState, HqMailRef } from './hq-mail-ledger-reader'

const PAGE = 200
export function hqMailLedgerQuery(box: 'inbox' | 'sent', since: number): string {
  const after = `after:${Math.floor(since / 1000)}`
  return box === 'inbox' ? `in:inbox category:primary ${after}` : `in:sent ${after}`
}

type Window = { inbox: HqMailRef[]; sent: HqMailRef[]; until: number }

/** Gmail returns newest first. A full page cannot advance past unseen older letters. */
export async function mailWindow(
  deps: Pick<HqMailLedgerDeps, 'listRefs'>,
  current: () => boolean,
  since: number,
  now: number
): Promise<Window | null> {
  let until = now
  for (let pass = 0; pass < 12; pass++) {
    const end = until === now ? '' : ` before:${Math.ceil(until / 1000)}`
    if (!current()) {
      return null
    }
    const inbox = await deps.listRefs(hqMailLedgerQuery('inbox', since) + end, PAGE)
    if (!current()) {
      return null
    }
    const sent = await deps.listRefs(hqMailLedgerQuery('sent', since) + end, PAGE)
    if (inbox.length < PAGE && sent.length < PAGE) {
      return { inbox, sent, until }
    }
    if (until - since <= 2000) {
      break
    }
    until = Math.floor((since + until) / 2000) * 1000
  }
  throw new Error('Gmail search incomplete. The mailbox cursor was retained.')
}

export function advanceMailWindow({
  state,
  since,
  until,
  now,
  left,
  seen
}: {
  state: HqMailLedgerState
  since: number
  until: number
  now: number
  left: boolean
  seen: Set<string>
}): HqMailLedgerState {
  const next: HqMailLedgerState = {
    cursor: left ? state.cursor : until,
    seen: [...seen].slice(-2000)
  }
  if (left && (!state.cursor || state.firstSince !== undefined)) {
    next.firstSince = since
  } else if (!left && until < now) {
    next.firstSince = until - 1000
  }
  return next
}
