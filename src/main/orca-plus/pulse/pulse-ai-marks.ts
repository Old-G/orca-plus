// Custom build (owner 09.12, «🤖 и ✅ на любом сообщении, которое ИИ взяло»): one record of which chat has
// which Slack message, whatever way it got there — the router's own send, the owner's Send / New chat from
// a card, a person's answer passed to the chat that waits, a chat's reply in the message's thread. The 🤖
// goes on when a row is written, the ✅ when its chat closed done, and a 👾 on a message a chat already has
// is not sent again. Why a side table (no version bump, as router_sends): undoing it is a DROP TABLE.
import { HQ_JOURNAL_KIND } from '../../../shared/hq-journal'
import { hqIsExternalChannel } from '../../../shared/hq-intake-external'
import type { PulseCore } from './pulse-core'
import { routerReportUnfinished } from './pulse-router-feed'
import { liveChatOf } from './pulse-router-succession'

/** Part of ROUTER_TABLES (created on every open, no version bump). */
export const AI_MARKS_TABLE = `
CREATE TABLE IF NOT EXISTS slack_ai_marks (
  channel TEXT NOT NULL,
  ts TEXT NOT NULL,
  chat TEXT NOT NULL,
  via TEXT NOT NULL,
  at INTEGER NOT NULL,
  off_at INTEGER,
  done_at INTEGER,
  PRIMARY KEY (channel, ts, chat)
);
CREATE INDEX IF NOT EXISTS slack_ai_marks_open ON slack_ai_marks(done_at, off_at, at);
`

/** How the message reached the chat. */
export type AiMarkVia = 'router' | 'owner' | 'answer' | 'reply'

export type AiMark = {
  channel: string
  ts: string
  /** The chat that took it, as recorded. */
  chat: string
  /** The chat that carries its work now (handoffs, Lead handovers). */
  liveChat: string
  via: AiMarkVia
  at: number
  doneAt: number | null
}

type Row = {
  channel: string
  ts: string
  chat: string
  via: string
  at: number
  done_at: number | null
}

function toMark(core: PulseCore, row: Row): AiMark {
  return {
    channel: row.channel,
    ts: row.ts,
    chat: row.chat,
    liveChat: liveChatOf(core, row.chat),
    via: row.via as AiMarkVia,
    at: row.at,
    doneAt: row.done_at
  }
}

/** The chat took the message. True when this is news (no live row for that chat before) — the 🤖 is put on
 *  then. A row the owner took back (Cancel, «не моё») comes back to life with the new time. */
export function recordAiTaken(
  core: PulseCore,
  input: { channel: string; ts: string; chat: string; via: AiMarkVia; at: number }
): boolean {
  const result = core.db
    .prepare(
      'INSERT INTO slack_ai_marks (channel, ts, chat, via, at) VALUES (?, ?, ?, ?, ?) ' +
        'ON CONFLICT (channel, ts, chat) DO UPDATE SET at = excluded.at, via = excluded.via, ' +
        'off_at = NULL, done_at = NULL WHERE slack_ai_marks.off_at IS NOT NULL'
    )
    .run(input.channel, input.ts, input.chat, input.via, input.at)
  return Number(result.changes) > 0
}

/** No chat has the message now (Cancel, «не моё», a chat that gave it back): every live row ends.
 *  `keep`: the one chat that still has it (the owner's Send / Wrong chat moved it there). */
export function releaseAiTaken(
  core: PulseCore,
  input: { channel: string; ts: string; chat?: string | null; keep?: string | null; at: number }
): void {
  core.db
    .prepare(
      'UPDATE slack_ai_marks SET off_at = ? WHERE channel = ? AND ts = ? AND off_at IS NULL ' +
        'AND done_at IS NULL AND (? IS NULL OR chat = ?) AND (? IS NULL OR chat != ?)'
    )
    .run(
      input.at,
      input.channel,
      input.ts,
      input.chat ?? null,
      input.chat ?? null,
      input.keep ?? null,
      input.keep ?? null
    )
}

function liveRow(core: PulseCore, channel: string, ts: string): Row | undefined {
  return core.db
    .prepare(
      'SELECT channel, ts, chat, via, at, done_at FROM slack_ai_marks WHERE channel = ? AND ts = ? ' +
        'AND off_at IS NULL ORDER BY at DESC LIMIT 1'
    )
    .get(channel, ts) as Row | undefined
}

/** The chat that has this message now — the newest live row; null when none. */
export function aiMarkOf(core: PulseCore, channel: string, ts: string): AiMark | null {
  const row = liveRow(core, channel, ts)
  return row ? toMark(core, row) : null
}

type ReportRow = { title: string; needs: string; status: string; source: string }

/**
 * The live marks whose chat finished: the chat that carries the work now closed after the message reached
 * it, and its last report does not ask or say it is stuck (BLOCKED / NEEDS DECISION keeps the 🤖, no ✅).
 * `since`: the oldest close still thanked, so turning this on does not thank a day of old chats at once.
 */
export function aiMarksToFinish(core: PulseCore, since: number): AiMark[] {
  const rows = core.db
    .prepare(
      'SELECT channel, ts, chat, via, at, done_at FROM slack_ai_marks ' +
        'WHERE done_at IS NULL AND off_at IS NULL ORDER BY at'
    )
    .all() as Row[]
  const out: AiMark[] = []
  for (const row of rows) {
    const mark = toMark(core, row)
    const session = core.db
      .prepare('SELECT closed_at FROM sessions WHERE session_id = ?')
      .get(mark.liveChat) as { closed_at: number | null } | undefined
    const closedAt = session?.closed_at ?? null
    if (closedAt === null || closedAt < since || closedAt < mark.at) {
      continue
    }
    const last = core.db
      .prepare(
        'SELECT title, needs, status, source FROM journal WHERE kind = ? AND session_id = ? ' +
          'ORDER BY at DESC LIMIT 1'
      )
      .get(HQ_JOURNAL_KIND.chatReport, mark.liveChat) as ReportRow | undefined
    if (last && routerReportUnfinished(last)) {
      continue
    }
    out.push(mark)
  }
  return out
}

/** The ✅ went on (or was refused for good): the row is done and never thanked again. */
export function finishAiMark(
  core: PulseCore,
  input: { channel: string; ts: string; chat: string; at: number }
): void {
  core.db
    .prepare(
      'UPDATE slack_ai_marks SET done_at = ? WHERE channel = ? AND ts = ? AND chat = ? AND done_at IS NULL'
    )
    .run(input.at, input.channel, input.ts, input.chat)
}

/** A message one of our chats sent itself (the chat event log's `send`) — not a message it took. A ClickUp
 *  or GitLab one is named by its card's `comment:<id>` / `note:<id>`, which ends the send's key. */
export function aiIsOwnSend(core: PulseCore, channel: string, ts: string): boolean {
  try {
    const row = hqIsExternalChannel(channel)
      ? core.db
          .prepare(
            "SELECT 1 FROM chat_events WHERE kind = 'send' AND channel IS NULL " +
              'AND substr(dedupe, 1, length(?)) = ? AND substr(dedupe, -length(?)) = ? LIMIT 1'
          )
          .get(`send:${channel}:`, `send:${channel}:`, `:${ts}`, `:${ts}`)
      : core.db
          .prepare(
            "SELECT 1 FROM chat_events WHERE kind = 'send' AND channel = ? AND ts = ? LIMIT 1"
          )
          .get(channel, ts)
    return !!row
  } catch {
    return false
  }
}

/** The owner put his 👾 / 🆕 on the Slack message (the chat event log's `mark`). */
export function aiOwnerMarked(core: PulseCore, channel: string, ts: string): boolean {
  try {
    return !!core.db
      .prepare("SELECT 1 FROM chat_events WHERE kind = 'mark' AND channel = ? AND ts = ? LIMIT 1")
      .get(channel, ts)
  } catch {
    return false
  }
}

/** When a pass first saw his 👾 (`intake`) or 🆕 (`new`) on it; null when the log has none of that kind. */
export function ownerMarkFirstSeen(
  core: PulseCore,
  channel: string,
  ts: string,
  mark: 'intake' | 'new'
): number | null {
  try {
    const row = core.db
      .prepare(
        "SELECT MIN(at) AS at FROM chat_events WHERE kind = 'mark' AND channel = ? AND ts = ? " +
          "AND json_extract(detail, '$.mark') = ?"
      )
      .get(channel, ts, mark) as { at: number | null } | undefined
    return row?.at ?? null
  } catch {
    return null
  }
}

/** The pulse router's part for these (pulse-router.ts). */
export function aiMarksApi(core: () => PulseCore) {
  return {
    aiTaken: (input: Parameters<typeof recordAiTaken>[1]): boolean => recordAiTaken(core(), input),
    aiReleased: (input: Parameters<typeof releaseAiTaken>[1]): void =>
      releaseAiTaken(core(), input),
    aiMarkOf: (channel: string, ts: string): AiMark | null => aiMarkOf(core(), channel, ts),
    /** Whether a chat has it, without walking to the chat that carries the work now: asked per 👾 a pass. */
    aiHasMessage: (channel: string, ts: string): boolean => !!liveRow(core(), channel, ts),
    aiDoneAt: (channel: string, ts: string): number | null =>
      liveRow(core(), channel, ts)?.done_at ?? null,
    markFirstSeen: (channel: string, ts: string, mark: 'intake' | 'new'): number | null =>
      ownerMarkFirstSeen(core(), channel, ts, mark),
    aiMarksToFinish: (since: number): AiMark[] => aiMarksToFinish(core(), since),
    aiFinished: (input: Parameters<typeof finishAiMark>[1]): void => finishAiMark(core(), input),
    aiIsOwnSend: (channel: string, ts: string): boolean => aiIsOwnSend(core(), channel, ts),
    aiOwnerMarked: (channel: string, ts: string): boolean => aiOwnerMarked(core(), channel, ts)
  }
}
