import type { OgeMigration } from '../../kernel/part'
import type { OgeTx } from '../../store/oge-tx'
import type { CardAct, ChoiceAct, MessageKey, OrcaDecision } from './read-card'
import { OWNER_ACTS, SAME_PRESS_MS } from './read-card'

/** Nothing is ever deleted. `words` only where our `message` has none of its own; for counting, never for a model. */
export const CHOICES_MIGRATIONS: readonly OgeMigration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE choices_message (
  channel TEXT NOT NULL, ts TEXT NOT NULL, kind TEXT NOT NULL, card TEXT, card_at INTEGER, seen_at INTEGER NOT NULL,
  words TEXT,
  orca_at INTEGER, orca_target TEXT, orca_how TEXT,
  oge_at INTEGER, oge_trust TEXT, oge_chat TEXT, oge_work TEXT, oge_trace TEXT, oge_record TEXT, oge_via TEXT,
  oge_talk TEXT, oge_kind TEXT, PRIMARY KEY (channel, ts)) WITHOUT ROWID;
CREATE TABLE choices_act (
  channel TEXT NOT NULL, ts TEXT NOT NULL, at INTEGER NOT NULL, raw TEXT NOT NULL,
  act TEXT NOT NULL CHECK (act IN ('chat', 'skipped', 'answered', 'router', 'left', 'unknown')), chat TEXT,
  PRIMARY KEY (channel, ts, at, raw)) WITHOUT ROWID;`
  }
]

/** Of a row of `choices_message`. */
export const HAS_OWN_RECORD = `EXISTS (SELECT 1 FROM talks_line l JOIN message m ON m.id = l.message_id
  WHERE l.channel = choices_message.channel AND l.ts = choices_message.ts AND m.external_id = l.ts AND m.body <> '')`

export const inLedger = (tx: OgeTx, { channel, ts }: MessageKey): boolean =>
  tx.all('SELECT 1 FROM choices_message WHERE channel = ? AND ts = ?', channel, ts).length > 0

/** `card` null: Orca+ left a trace of the message but made no card. */
export function keepMessage(
  tx: OgeTx,
  { channel, ts }: MessageKey,
  kind: string,
  card: { id: string; at: number } | null
): void {
  tx.all(
    `INSERT INTO choices_message (channel, ts, kind, card, card_at, seen_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET kind = excluded.kind, card = excluded.card, card_at = excluded.card_at
     WHERE card IS NULL AND excluded.card IS NOT NULL`,
    channel,
    ts,
    kind,
    card?.id ?? null,
    card?.at ?? null,
    tx.now()
  )
}

/** The first words stay. Not copied when `message` holds them under this very address: that row is never
 *  deleted. A record of several messages (no `external_id`) is rewritten by the next answer, so it does not count. */
export function keepWords(tx: OgeTx, { channel, ts }: MessageKey, words: string | null): void {
  tx.all(
    `UPDATE choices_message SET words = ? WHERE channel = ? AND ts = ? AND words IS NULL AND NOT ${HAS_OWN_RECORD}`,
    words,
    channel,
    ts
  )
}

/** The earliest one stays: Orca+ rewrites its own row when it decides again. */
export function keepDecision(tx: OgeTx, { channel, ts }: MessageKey, said: OrcaDecision): void {
  tx.all(
    `UPDATE choices_message SET orca_at = ?, orca_target = ?, orca_how = ?
     WHERE channel = ? AND ts = ? AND (orca_at IS NULL OR orca_at > ?)`,
    said.at,
    said.target,
    said.how,
    channel,
    ts,
    said.at
  )
}

/** Later acts stand beside the first one. A repeat only fills in what was not known yet. */
export function keepAct(tx: OgeTx, { channel, ts }: MessageKey, one: CardAct): void {
  tx.all(
    `INSERT INTO choices_act (channel, ts, at, raw, act, chat) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET chat = COALESCE(chat, excluded.chat)`,
    channel,
    ts,
    one.at,
    one.raw,
    one.act,
    one.chat
  )
}

/** OGE's answer as it was given when the message came; its talk may change later, so it is copied once. */
export function keepOwnAnswers(tx: OgeTx): void {
  tx.all(`UPDATE choices_message AS m SET (oge_at, oge_trust, oge_chat, oge_work, oge_trace, oge_record, oge_via,
      oge_talk, oge_kind) = (SELECT a.at, a.trust, a.chat, a.work_id, a.trace, a.record, a.via, l.talk_id, l.kind
        FROM talks_line l JOIN address_first a ON a.message_id = l.message_id
        WHERE l.channel = m.channel AND l.ts = m.ts ORDER BY a.at, a.message_id LIMIT 1)
    WHERE oge_at IS NULL AND (channel GLOB '[CDG]*' OR channel IN ('gitlab', 'clickup'))`)
}

export type Choice = { act: ChoiceAct; at: number; chat: string | null; opened: boolean }

/** The first thing the owner did with it; when he did nothing, what happened to it instead. A message may sit on
 *  two cards: skipping one and at once sending the other to a chat is the choice of that chat. */
export function firstChoice(tx: OgeTx, { channel, ts }: MessageKey): Choice | null {
  const acts = tx.all(
    `SELECT a.act, a.at, a.chat, c.opened_at >= COALESCE(m.orca_at, m.card_at) AS opened
     FROM choices_act a JOIN choices_message m USING (channel, ts) LEFT JOIN chat c ON c.id = a.chat
     WHERE a.channel = ? AND a.ts = ? ORDER BY a.at, a.raw`,
    channel,
    ts
  )
  const first = acts.find(({ act }) => OWNER_ACTS.includes(act as ChoiceAct))
  const sent =
    first?.act === 'skipped' &&
    acts.find(
      ({ act, at }) =>
        act === 'chat' &&
        Number(at) >= Number(first.at) &&
        Number(at) - Number(first.at) < SAME_PRESS_MS
    )
  const owner = sent || first
  const row = owner ?? acts.find(({ act }) => act !== 'unknown') ?? acts[0]
  return row
    ? {
        act: row.act as ChoiceAct,
        at: Number(row.at),
        chat: row.chat as string | null,
        opened: row.opened === 1
      }
    : null
}
