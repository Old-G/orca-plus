// Custom build (router fix 05.12): what became of each owner's 👾 on a person's answer to a waiting. A 👾
// that passed the answer (or met a pass running then) is `settled` and never routed; a 👾 on an answer
// Orca+ had passed before it is `routed` like any 👾, once. The Slack mark stays on the message for days,
// so the half-minute poll needs this record to tell the two apart after the waiting shows «delivered».
import { appendChatEvent, appendMarkEvent, slackPlaceOfKey } from './pulse-chat-events'
import type { PulseCore } from './pulse-core'

/** Part of ROUTER_TABLES (created on every open, no version bump). */
export const ROUTER_ANSWER_MARKS_TABLE = `
CREATE TABLE IF NOT EXISTS router_answer_marks (
  key TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  at INTEGER NOT NULL
);
`

export type RouterAnswerMarkState = 'settled' | 'routed'

// Why a row and not a setting: the first complete read settles the 👾s made before the record existed.
const STARTED_KEY = ''

export function routerAnswerMarkOf(core: PulseCore, key: string): RouterAnswerMarkState | null {
  const row = core.db.prepare('SELECT state FROM router_answer_marks WHERE key = ?').get(key) as
    | { state: string }
    | undefined
  return row?.state === 'settled' || row?.state === 'routed' ? row.state : null
}

/** The first state of a 👾 stays: a routed one is never settled later, nor the other way round (but
 *  see correctRouterAnswerMark). */
export function recordRouterAnswerMark(
  core: PulseCore,
  key: string,
  state: RouterAnswerMarkState | 'started',
  at: number
): void {
  core.db
    .prepare('INSERT OR IGNORE INTO router_answer_marks (key, state, at) VALUES (?, ?, ?)')
    .run(key, state, at)
  // Codex r4: what became of a 👾 on an answer is its own event; the sighting (with the message) is `mark`.
  const place = slackPlaceOfKey(key)
  if (place?.ts) {
    appendChatEvent(core, {
      kind: 'answer_mark',
      at,
      channel: place.channel,
      ts: place.ts,
      ref: key,
      detail: { answer: state },
      dedupe: `answer_mark:${place.channel}:${place.ts}`
    })
  }
}

/** Codex P1 05.12: the one exception — a 👾 settled on a bound of its time, which Slack's late push
 *  shows was made after the answer had reached its chat, is routed after all. */
export function correctRouterAnswerMark(core: PulseCore, key: string, at: number): void {
  core.db
    .prepare(
      "UPDATE router_answer_marks SET state = 'routed', at = ? WHERE key = ? AND state = 'settled'"
    )
    .run(at, key)
}

// Why a prefix: the message's own row says what became of its answer; no reader of those keys sees this one.
const takenOffKey = (key: string): string => `off:${key}`

/** When a pass first saw the 👾 now on the message; null when the log has none, or it was taken off since:
 *  the one there now was put later, at a time nothing here tells. */
export function ownerMarkFirstSeen(core: PulseCore, key: string): number | null {
  const place = slackPlaceOfKey(key)
  if (!place?.ts) {
    return null
  }
  try {
    const row = core.db
      .prepare(
        "SELECT MIN(at) AS at FROM chat_events WHERE kind = 'mark' AND channel = ? AND ts = ? " +
          "AND json_extract(detail, '$.mark') = 'intake'"
      )
      .get(place.channel, place.ts) as { at: number | null } | undefined
    const off = core.db
      .prepare('SELECT at FROM router_answer_marks WHERE key = ?')
      .get(takenOffKey(key)) as { at: number } | undefined
    const seen = row?.at ?? null
    return seen === null || (off && off.at >= seen) ? null : seen
  } catch {
    return null
  }
}

export function routerAnswerMarksApi(core: () => PulseCore) {
  return {
    answerMark: (key: string): RouterAnswerMarkState | null => routerAnswerMarkOf(core(), key),
    recordAnswerMark: (key: string, state: RouterAnswerMarkState, at: number): void =>
      recordRouterAnswerMark(core(), key, state, at),
    correctAnswerMark: (key: string, at: number): void => correctRouterAnswerMark(core(), key, at),
    markFirstSeen: (key: string): number | null => ownerMarkFirstSeen(core(), key),
    recordMarkTakenOff: (key: string, at: number): void =>
      void core()
        .db.prepare(
          "INSERT INTO router_answer_marks (key, state, at) VALUES (?, 'off', ?) " +
            'ON CONFLICT(key) DO UPDATE SET at = excluded.at'
        )
        .run(takenOffKey(key), at),
    answerMarksStarted: (): boolean =>
      core().db.prepare('SELECT 1 FROM router_answer_marks WHERE key = ?').get(STARTED_KEY) !==
      undefined,
    startAnswerMarks: (at: number): void =>
      recordRouterAnswerMark(core(), STARTED_KEY, 'started', at),
    // Router v4 T2 (Codex r2): every 👾/🆕 the intake poll sees, whatever card it ends in.
    // T1's finding: the message itself (author, text) rides on the event, so a replay needs no other table.
    markSeen: (
      key: string,
      at: number,
      mark: 'intake' | 'new',
      threadTs: string | null,
      message: Record<string, unknown> = {}
    ): void => appendMarkEvent(core(), key, at, { mark, ...message }, threadTs)
  }
}
