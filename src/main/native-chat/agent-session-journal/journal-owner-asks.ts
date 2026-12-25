// Custom build (owner-asks, F1 25.12): the owner's messages across the store, each with the turn it started
// or joined. By the turn's own link to the message, never by time: agents write into the same chats.
import type Database from '../../sqlite/sync-database'
import type { HqOwnerAsk } from '../../../shared/hq-owner-asks'

/** `lost`: the agent took the message, yet no turn holds it and none runs. */
export type JournalOwnerAsk = Omit<HqOwnerAsk, 'state'> & { state: HqOwnerAsk['state'] | 'lost' }

export type JournalOwnerAsksRead = {
  chats: { sessionId: string; version: string; asks: JournalOwnerAsk[] }[]
  /** Chats of `known` with no history any more. */
  gone: string[]
}

type Row = Record<string, unknown>
type Turn = { itemId: string; state: string; outcome: string | null; completedAt: number | null }
type Attempt = {
  itemId: string
  providerItemId: unknown
  steerItemId: unknown
  rejected: boolean
  fingerprint: string
}
type Found = JournalOwnerAsk & { turnId: string | null; cut: boolean; fingerprint: string | null }

const TEXT_MAX = 200
/** Why: a card's id starts with the millisecond it was written at. */
const cardAskedAt = (messageId: string): number => Number(/^\d{13}/.exec(messageId)?.[0] ?? 0)

const byOwner = (body: string): string => `(json_extract(payload_json,'${body}.typedBy.by')='host'
  OR (json_extract(payload_json,'${body}.typedBy.by')='device'
    AND json_extract(payload_json,'${body}.typedBy.own') IS NOT 0))`

function textOf(blocks: unknown): string {
  const list: unknown = typeof blocks === 'string' ? JSON.parse(blocks) : []
  const texts = Array.isArray(list)
    ? list.map((block: { text?: unknown }) => (typeof block?.text === 'string' ? block.text : ''))
    : []
  return texts.join(' ').replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX)
}

function chatReader(db: Database.Database) {
  const scope = 'session_id=? AND epoch=?'
  const cards =
    db.prepare(`SELECT message_id,state,json_extract(payload_json,'$.body.blocks') AS blocks,
      json_extract(payload_json,'$.consumedAs') AS consumed_as FROM journal_queue_cards
    WHERE ${scope} AND ${byOwner('$.body')}`)
  const messages = db.prepare(`SELECT item_id,json_extract(payload_json,'$.observedAt') AS at,
      json_extract(payload_json,'$.body.blocks') AS blocks
    FROM journal_items INDEXED BY journal_items_user_message
    WHERE ${scope} AND hidden=0 AND kind='message' AND message_role='user'
      AND (${byOwner('$.body')} OR item_id=?)
    ORDER BY ordinal`)
  // A chat created with its message has no typist on it; the caller knows from the window whose it is.
  const opening =
    db.prepare(`SELECT item_id,json_extract(payload_json,'$.body.typedBy.by') AS by_whom
    FROM journal_items INDEXED BY journal_items_user_message
    WHERE ${scope} AND hidden=0 AND kind='message' AND message_role='user'
    ORDER BY sequence,sequence_index,ordinal LIMIT 1`)
  const attempt = (by: 'message_id' | 'item_id') =>
    db.prepare(`SELECT item_id,provider_item_id,steer_turn_item_id,dispatch_state,fingerprint
      FROM journal_submission_attempts WHERE ${scope} AND ${by}=? AND current=1`)
  const attemptOfMessage = attempt('message_id')
  const attemptOfItem = attempt('item_id')
  const turnRows = db.prepare(`SELECT item_id,json_extract(payload_json,'$.body.state') AS state,
      json_extract(payload_json,'$.body.outcome') AS outcome,
      json_extract(payload_json,'$.body.completedAt') AS completed_at,
      json_extract(payload_json,'$.body.userItemId') AS user_item_id
    FROM journal_items WHERE ${scope} AND hidden=0 AND turn_marker=1 AND kind='turn' ORDER BY sequence`)
  const lastWords = db.prepare(`SELECT item_id FROM journal_items WHERE ${scope} AND turn_item_id=?
      AND hidden=0 AND root=1 AND message_role='assistant' AND command_entry=0 AND assistant_prose=1
    ORDER BY sequence DESC,sequence_index DESC,ordinal DESC LIMIT 1`)

  return (sessionId: string, epoch: string, since: number, opened: boolean): JournalOwnerAsk[] => {
    const cardRows = cards
      .all(sessionId, epoch)
      .filter((row) => cardAskedAt(String(row.message_id)) >= since)
    const first = opened ? opening.get(sessionId, epoch) : undefined
    const messageRows = messages
      .all(sessionId, epoch, first && first.by_whom === null ? String(first.item_id) : null)
      .filter((row) => Number(row.at) >= since)
    if (cardRows.length === 0 && messageRows.length === 0) {
      return []
    }
    const turns = new Map<string, Turn>()
    const turnOfMessage = new Map<string, Turn>()
    for (const row of turnRows.all(sessionId, epoch)) {
      const turn: Turn = {
        itemId: String(row.item_id),
        state: String(row.state),
        outcome: row.outcome === null ? null : String(row.outcome),
        completedAt: row.completed_at === null ? null : Number(row.completed_at)
      }
      turns.set(turn.itemId, turn)
      if (typeof row.user_item_id === 'string') {
        turnOfMessage.set(row.user_item_id, turn)
      }
    }
    const running = [...turns.values()].some((turn) => turn.completedAt === null)
    const attemptOf = (row: Row | undefined): Attempt | null =>
      row
        ? {
            itemId: String(row.item_id),
            providerItemId: row.provider_item_id,
            steerItemId: row.steer_turn_item_id,
            rejected: row.dispatch_state === 'rejected',
            fingerprint: String(row.fingerprint)
          }
        : null
    const found = (
      ask: Pick<HqOwnerAsk, 'askId' | 'askedAt' | 'text'>,
      itemId: string | null,
      sent: Attempt | null,
      queued: boolean
    ): Found => {
      const turn = itemId
        ? (turnOfMessage.get(String(sent?.providerItemId)) ??
          turnOfMessage.get(itemId) ??
          turns.get(String(sent?.steerItemId)))
        : undefined
      const ended = turn?.completedAt ?? null
      const state = (): JournalOwnerAsk['state'] => {
        if (queued) {
          return 'waiting'
        }
        if (!itemId || sent?.rejected) {
          return 'notSent'
        }
        if (!turn) {
          return running ? 'waiting' : 'lost'
        }
        if (ended === null) {
          return 'waiting'
        }
        return turn.state === 'completed' && turn.outcome !== 'failure' ? 'answered' : 'stopped'
      }
      const words =
        turn && ended !== null ? lastWords.get(sessionId, epoch, turn.itemId) : undefined
      return {
        ...ask,
        sessionId,
        itemId,
        state: state(),
        answeredAt: ended,
        answerItemId: words ? String(words.item_id) : null,
        turnId: turn?.itemId ?? null,
        // Why the outcome: a turn that broke off by itself says nothing of his next message.
        cut:
          turn?.state === 'interrupted' &&
          (turn.outcome === 'cancellation' || turn.outcome === 'superseded'),
        fingerprint: sent?.fingerprint ?? null
      }
    }

    const asks: Found[] = []
    const ofCards = new Set<string>()
    for (const row of cardRows) {
      const askId = String(row.message_id)
      const consumedAs = row.consumed_as === null ? null : String(row.consumed_as)
      // Why both: a card sent, refused and sent again leaves a message under each id.
      ofCards.add(`orca:${askId}`)
      if (consumedAs) {
        ofCards.add(`orca:${consumedAs}`)
      }
      if (row.state === 'withdrawn') {
        continue
      }
      const sentAs = consumedAs ?? askId
      const sent = attemptOf(attemptOfMessage.get(sessionId, epoch, sentAs))
      const dispatched = row.state === 'dispatched'
      const itemId = sent?.itemId ?? (dispatched ? `orca:${sentAs}` : null)
      asks.push(
        found(
          { askId, askedAt: cardAskedAt(askId), text: textOf(row.blocks) },
          itemId,
          sent && { ...sent, rejected: sent.rejected || !dispatched },
          row.state === 'waiting'
        )
      )
    }
    for (const row of messageRows) {
      const itemId = String(row.item_id)
      if (!ofCards.has(itemId)) {
        asks.push(
          found(
            { askId: itemId, askedAt: Number(row.at), text: textOf(row.blocks) },
            itemId,
            attemptOf(attemptOfItem.get(sessionId, epoch, itemId)),
            false
          )
        )
      }
    }
    return settle(asks.sort((a, b) => a.askedAt - b.askedAt))
  }
}

/** A turn he stopped to write again is answered with his next message; a refused one he sent again, the same
 *  in full, is not «not sent». */
function settle(asks: Found[]): JournalOwnerAsk[] {
  const kept: Found[] = []
  for (const ask of asks.toReversed()) {
    const next = kept.at(-1)
    if (
      ask.state === 'notSent' &&
      ask.fingerprint !== null &&
      kept.some((later) => later.fingerprint === ask.fingerprint)
    ) {
      continue
    }
    const goesOn = ask.cut && next && next.state !== 'notSent' && next.turnId !== ask.turnId
    kept.push(
      goesOn
        ? {
            ...ask,
            state: next.state,
            answeredAt: next.answeredAt,
            answerItemId: next.answerItemId
          }
        : ask
    )
  }
  return kept.toReversed().map(({ turnId: _turnId, cut: _cut, fingerprint: _print, ...ask }) => ask)
}

/** The owner's messages since `since`, only in chats whose history moved past the version in `known`.
 *  `opened`: the chats he started with a message, which is his though unsigned. */
export function readOwnerAsks(
  db: Database.Database,
  since: number,
  known: readonly (readonly [sessionId: string, version: string])[],
  opened: readonly string[]
): JournalOwnerAsksRead {
  const his = new Set(opened)
  const versions = new Map(known)
  const read = chatReader(db)
  const chats: JournalOwnerAsksRead['chats'] = []
  const rows = db
    .prepare(`SELECT session_id,epoch,last_sequence||':'||queue_revision||':'||submissions_revision AS version
      FROM journal_chat_state WHERE epoch IS NOT NULL AND last_activity_at>=?`)
    .all(since)
  for (const row of rows) {
    const sessionId = String(row.session_id)
    const epoch = String(row.epoch)
    // Why in the version: the window says whose chat it is a moment after the chat is made.
    const version = `${epoch}:${String(row.version)}${his.has(sessionId) ? ':his' : ''}`
    if (versions.get(sessionId) !== version) {
      chats.push({ sessionId, version, asks: read(sessionId, epoch, since, his.has(sessionId)) })
    }
  }
  const exists = db.prepare('SELECT 1 FROM journal_chat_state WHERE session_id=?')
  return { chats, gone: [...versions.keys()].filter((id) => exists.get(id) === undefined) }
}
