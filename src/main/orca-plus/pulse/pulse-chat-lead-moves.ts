// Custom build (hq-lead-reassign, owner 16.11): a chat moved to another Lead by `orca hq reassign`.
// One row per Lead it had before; all its rows name its Lead now. A chat and a Lead are named by their
// thread address (a handoff keeps it), else by session id. Its own table, outside the schema steps:
// no version bump, so the build before this one still opens the file.
import { HQ_REASSIGN_NO_LEAD, type HqChatLink } from '../../../shared/hq-chat-links'
import { leadHandoverChatEvent, leadMoveChatEvents } from './pulse-chat-events-writers'
import { liveChainOf } from './pulse-chat-chain'
import type { PulseCore } from './pulse-core'

export const CHAT_LEAD_MOVES_TABLE = `
CREATE TABLE IF NOT EXISTS chat_lead_moves (
  chat TEXT NOT NULL,
  from_lead TEXT NOT NULL,
  to_lead TEXT NOT NULL,
  session_id TEXT NOT NULL,
  to_session_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (chat, from_lead)
);
CREATE TABLE IF NOT EXISTS lead_handovers (
  from_lead TEXT PRIMARY KEY,
  to_lead TEXT NOT NULL,
  to_session_id TEXT NOT NULL,
  at INTEGER NOT NULL
);
`

/** Custom build (hq-lead-reassign): a moved chat hangs under its Lead now, not the chat that started it;
 *  a chat moved to no Lead (T13) hangs under none, whatever links it has. */
export function withLeadMoves(
  core: PulseCore,
  links: HqChatLink[],
  /** Filled with every chat a move speaks for. */
  moved = new Set<string>()
): HqChatLink[] {
  const moves = core.db
    .prepare(
      // Why by time: a thread can have rows under its session id and its address (taken before it had
      // one, or under an older one); the latest move is the one that holds.
      'SELECT chat, session_id, to_lead, to_session_id, MAX(at) AS at FROM chat_lead_moves ' +
        'GROUP BY chat ORDER BY at'
    )
    .all()
  if (moves.length === 0) {
    return links
  }
  // Why one read and one pass: thousands of moves, each asking for its thread, held the host 0.3 s.
  const threads = new Map<string, string[]>()
  const addressOf = new Map<string, string>()
  for (const row of core.db
    .prepare("SELECT session_id, address FROM sessions WHERE address IS NOT NULL AND address <> ''")
    .all()) {
    const [id, address] = [String(row.session_id), String(row.address)]
    addressOf.set(id, address)
    threads.set(address, [...(threads.get(address) ?? []), id])
  }
  const out: (HqChatLink | null)[] = []
  const placesOf = new Map<string, number[]>()
  const add = (link: HqChatLink): void => {
    placesOf.set(link.sessionId, [...(placesOf.get(link.sessionId) ?? []), out.length])
    out.push(link)
  }
  links.forEach(add)
  for (const move of moves) {
    const chat = String(move.chat)
    const sessionId = String(move.session_id)
    const address = chat.includes('/') ? chat : addressOf.get(sessionId)
    // Why: every chat of the moved thread (a handoff's too) leaves the old parent.
    const ids = new Set([chat, sessionId, ...((address && threads.get(address)) || [])])
    let launched = false
    for (const id of ids) {
      moved.add(id)
      for (const place of placesOf.get(id) ?? []) {
        launched ||= out[place]?.via === 'launch'
        out[place] = null
      }
      placesOf.delete(id)
    }
    if (String(move.to_lead) === HQ_REASSIGN_NO_LEAD) {
      continue
    }
    add({
      sessionId,
      parentSessionId: String(move.to_session_id),
      via: launched ? 'launch' : 'send',
      at: Number(move.at)
    })
  }
  return out.filter((link) => link !== null)
}

export type HqLeadMoveInput = {
  /** The moved chat: its thread address, else its session id. */
  chat: string
  sessionId: string
  /** Its Lead until now, by thread address or session id; `none` for a chat that had no Lead (T13). */
  fromLead: string
  /** `none`: the chat has no Lead now — one row that hides its links and forwards nothing (T13). */
  toLead: string
  toSessionId: string
  at: number
  /** Codex 02.12: the old Lead's whole team moved — it handed over, so mail to the old Lead itself goes
   *  to `toLead` too. A partial move (`--chats`) leaves the old Lead in charge of the chats that stayed. */
  whole?: boolean
}

export type HqLeadHandoverInput = Pick<
  HqLeadMoveInput,
  'fromLead' | 'toLead' | 'toSessionId' | 'at'
>

/** Every name a Lead's rows can have: its address, its session id, and each id or address tied to them. */
const leadNames = (col: string): string =>
  `(?, ?) OR ${col} IN (SELECT session_id FROM sessions WHERE address = ?) OR ${col} IN ` +
  '(SELECT address FROM sessions WHERE session_id = ? AND address IS NOT NULL)'

function dropHandoversOf(core: PulseCore, lead: string, sessionId: string): void {
  core.db
    .prepare(`DELETE FROM lead_handovers WHERE from_lead IN ${leadNames('from_lead')}`)
    .run(lead, sessionId, lead, sessionId)
}

function insertHandover(core: PulseCore, input: HqLeadHandoverInput): void {
  core.db
    .prepare(
      'INSERT INTO lead_handovers (from_lead, to_lead, to_session_id, at) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(from_lead) DO UPDATE SET to_lead = excluded.to_lead, ' +
        'to_session_id = excluded.to_session_id, at = excluded.at'
    )
    .run(input.fromLead, input.toLead, input.toSessionId, input.at)
}

/** Custom build (22.12): a Lead with no open chat left hands over too. A repeat changes nothing: the
 *  new Lead may have handed over further since, and that must hold. */
export function recordLeadHandover(core: PulseCore, input: HqLeadHandoverInput): void {
  const { fromLead, toLead, toSessionId } = input
  // Why every name: a row written before a Lead had a thread address keeps its session id, and only the
  // newest of them holds.
  const last = core.db
    .prepare(
      `SELECT to_lead, to_session_id FROM lead_handovers WHERE from_lead IN ${leadNames('from_lead')} ` +
        'ORDER BY at DESC LIMIT 1'
    )
    .get(fromLead, fromLead, fromLead, fromLead)
  const repeat =
    !!last &&
    (String(last.to_lead) === toLead ||
      liveChainOf(core, String(last.to_session_id)).includes(toSessionId))
  if (repeat || fromLead === toLead) {
    return
  }
  core.transaction(() => {
    dropHandoversOf(core, input.toLead, input.toSessionId)
    dropHandoversOf(core, fromLead, fromLead)
    insertHandover(core, input)
  })
  leadHandoverChatEvent(core, input)
}

/** Custom build (hq-lead-reassign): `chat` has `toLead` for its Lead now; every Lead it had before
 *  forwards its messages there, and `toLead` is no longer one it had before. */
export function moveChatLead(core: PulseCore, input: HqLeadMoveInput): void {
  const { chat, fromLead, toLead } = input
  if (!chat || !fromLead || !toLead || fromLead === toLead || chat === toLead) {
    return
  }
  const insert = core.db.prepare(
    'INSERT INTO chat_lead_moves (chat, from_lead, to_lead, session_id, to_session_id, at) ' +
      'VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(chat, from_lead) DO UPDATE SET ' +
      'to_lead = excluded.to_lead, session_id = excluded.session_id, ' +
      'to_session_id = excluded.to_session_id, at = excluded.at'
  )
  core.transaction(() => {
    // Why: a Lead that gets a chat of its handed-over team back, or a whole team, leads again; its earlier
    // handover no longer holds — under any of its names (Codex 02.12: one made before it had a thread
    // address is keyed by its session id). A single chat that was never its own (`--from none`, another
    // Lead's) leaves the handover alone, or mail to it would stop at a Lead whose team still reports
    // elsewhere. A whole team always clears it: the new handover must not close a cycle (A → B, B → A).
    const returns = core.db
      .prepare(
        `SELECT 1 FROM chat_lead_moves WHERE (chat IN (?, ?) OR session_id = ? OR chat IN ` +
          `(SELECT session_id FROM sessions WHERE address = ?)) AND (from_lead IN ` +
          `${leadNames('from_lead')}) LIMIT 1`
      )
      .get(
        chat,
        input.sessionId,
        input.sessionId,
        chat,
        toLead,
        input.toSessionId,
        toLead,
        input.toSessionId
      )
    if (returns || input.whole) {
      dropHandoversOf(core, toLead, input.toSessionId)
    }
    if (input.whole && fromLead !== HQ_REASSIGN_NO_LEAD && toLead !== HQ_REASSIGN_NO_LEAD) {
      insertHandover(core, input)
    }
    if (toLead === HQ_REASSIGN_NO_LEAD) {
      // Why not just drop its rows: a link written while it had a Lead (the Lead sent it work) would
      // put it back under that Lead. Its rows stay, pointing at no Lead: they still say which Leads it
      // had, so a Lead that takes it back is seen returning to its own chat (Codex 02.12).
      core.db
        .prepare(
          "UPDATE chat_lead_moves SET to_lead = ?, to_session_id = '', at = ? WHERE chat = ?"
        )
        .run(HQ_REASSIGN_NO_LEAD, input.at, chat)
      insert.run(chat, HQ_REASSIGN_NO_LEAD, HQ_REASSIGN_NO_LEAD, input.sessionId, '', input.at)
      return
    }
    if (fromLead === HQ_REASSIGN_NO_LEAD) {
      // Why (Codex 02.12): rows kept through a detach only tell a returning Lead its own chat; a Lead
      // taking an unassigned chat must not turn them back into forwarding for the Leads it had before.
      core.db.prepare('DELETE FROM chat_lead_moves WHERE chat = ?').run(chat)
    }
    core.db
      .prepare(
        'UPDATE chat_lead_moves SET to_lead = ?, session_id = ?, to_session_id = ?, at = ? WHERE chat = ?'
      )
      .run(toLead, input.sessionId, input.toSessionId, input.at, chat)
    core.db
      .prepare('DELETE FROM chat_lead_moves WHERE chat = ? AND from_lead = ?')
      .run(chat, toLead)
    insert.run(chat, fromLead, toLead, input.sessionId, input.toSessionId, input.at)
  })
  const handover =
    !!input.whole && fromLead !== HQ_REASSIGN_NO_LEAD && toLead !== HQ_REASSIGN_NO_LEAD
  leadMoveChatEvents(core, { ...input, handover })
}

/** Custom build (hq-lead-reassign): where `chat`'s message to `lead` goes instead — its Lead now,
 *  when `lead` is one it had before; null otherwise, and for a chat that has no Lead now (T13). Its rows
 *  by session id count too: a chat taken before it had a thread address keeps them. A chat never moved
 *  itself goes by `inherited` — the earlier chats of its task whose move gave it its Lead; it gets that
 *  Lead's session, since another chat can hold the address by now (Codex 22.12). `leadSession`: the chat the
 *  message is for, which can go on with a Lead the move names by its session id. */
export function leadMoveOf(
  core: PulseCore,
  chat: string,
  lead: string,
  inherited: () => readonly string[] = () => [],
  leadSession: string | null = null
): string | null {
  const own = core.db
    .prepare(
      'SELECT from_lead, to_lead FROM chat_lead_moves WHERE chat = ? OR ' +
        'chat IN (SELECT session_id FROM sessions WHERE address = ?) ORDER BY at DESC'
    )
    .all(chat, chat)
  const from = own.length ? [] : inherited()
  const rows = from.length
    ? core.db
        .prepare(
          `SELECT from_lead, to_lead, to_session_id FROM chat_lead_moves WHERE session_id IN (${from
            .map(() => '?')
            .join(', ')}) ORDER BY at DESC`
        )
        .all(...from)
    : own
  const names = (name: string): boolean =>
    name === lead ||
    (!!leadSession && !name.includes('/') && liveChainOf(core, name).includes(leadSession))
  const now = rows[0] ? String(rows[0].to_lead) : null
  if (!now || now === HQ_REASSIGN_NO_LEAD || names(now)) {
    return null
  }
  if (!rows.some((row) => names(String(row.from_lead)))) {
    return null
  }
  return from.length ? String(rows[0].to_session_id || now) : now
}

/** Custom build (T12, 02.12): the Leads `orca hq reassign` handed `leads` over to, newest first — one
 *  Lead, named by its thread address and every session id on it, since a row names it by either.
 *  Codex 02.12: only a whole team's move counts; a partial one (`--chats`) leaves the old Lead in charge,
 *  and its moved chats' own mail is forwarded by `leadMoveOf`. */
export function leadsReassignedTo(
  core: PulseCore,
  leads: readonly string[]
): { lead: string; sessionId: string }[] {
  const names = [...new Set(leads.filter(Boolean))]
  if (names.length === 0) {
    return []
  }
  const rows = core.db
    .prepare(
      `SELECT to_lead, to_session_id FROM lead_handovers WHERE from_lead IN (${names
        .map(() => '?')
        .join(', ')}) ORDER BY at DESC`
    )
    .all(...names)
  const out: { lead: string; sessionId: string }[] = []
  for (const row of rows) {
    const lead = String(row.to_lead)
    if (!out.some((known) => known.lead === lead)) {
      out.push({ lead, sessionId: String(row.to_session_id ?? '') })
    }
  }
  return out
}
