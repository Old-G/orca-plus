// Custom build (owner-asks, F1 25.12): the owner's messages of the last days with what became of each and
// whether he has read it. One reader for the Mac, the phone and the cleanup.
import {
  HQ_OWNER_ASKS_WINDOW_MS,
  hqOwnerAskOutcome,
  hqOwnerAskUnread,
  type HqOwnerAskSeen
} from '../../shared/hq-owner-asks'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type {
  JournalOwnerAsk,
  JournalOwnerAsksRead
} from '../native-chat/agent-session-journal/journal-owner-asks'
import type { PulseDb } from '../orca-plus/pulse/pulse-db'

/** Several screens and the cleanup ask at once; they share one read. */
const FRESH_MS = 1_500
/** Why: a turn starts a moment after its message is taken. */
const LOST_AFTER_MS = 10 * 60_000
const HOLDS_CHAT_MS = 24 * 60 * 60_000

type Read = (
  since: number,
  known: readonly (readonly [string, string])[],
  opened: readonly string[]
) => Promise<JournalOwnerAsksRead>
type Seen = Pick<PulseDb['ownerAsksSeen'], 'shown' | 'startedAt' | 'list' | 'openedChats'>

export class HqOwnerAsks {
  private readonly chats = new Map<string, { version: string; asks: JournalOwnerAsk[] }>()
  private readAt = -Infinity
  private reading: Promise<void> | null = null

  constructor(private readonly read: Read) {}

  async list(seen: Seen, now = Date.now()): Promise<HqOwnerAskSeen[]> {
    if (!seen.shown()) {
      return []
    }
    if (now - this.readAt >= FRESH_MS) {
      this.reading ??= this.refresh(seen, now).finally(() => {
        this.reading = null
      })
      await this.reading
    }
    return this.known(seen, now)
  }

  private known(seen: Seen, now: number): HqOwnerAskSeen[] {
    const since = Math.max(seen.startedAt(now), now - HQ_OWNER_ASKS_WINDOW_MS)
    const seenAt = new Map(
      seen.list().map((row) => [`${row.sessionId} ${row.askId} ${row.outcome}`, row.at])
    )
    return [...this.chats.values()]
      .flatMap(({ asks }) => asks)
      .filter((ask) => ask.askedAt >= since)
      .sort((a, b) => a.askedAt - b.askedAt)
      .map((ask) => {
        const lost = now - ask.askedAt < LOST_AFTER_MS ? 'waiting' : 'stopped'
        const row = { ...ask, state: ask.state === 'lost' ? lost : ask.state }
        return {
          ...row,
          seenAt: seenAt.get(`${row.sessionId} ${row.askId} ${hqOwnerAskOutcome(row)}`) ?? null
        }
      })
  }

  /** The chats the cleanup leaves open: an answer to a message of the last day he has not read; null before the
   *  first read, which takes seconds on a large journal and is not waited for. */
  async unreadChats(seen: Seen, now = Date.now()): Promise<ReadonlySet<string> | null> {
    if (!seen.shown()) {
      return new Set()
    }
    // Why the last known ones: a journal busy for a moment must not close an unread answer.
    const reading = this.list(seen, now).catch(() => this.known(seen, now))
    if (this.readAt === -Infinity) {
      return null
    }
    const asks = await reading
    return new Set(
      asks
        // Why not a refused send: his line says it all, and the open chat has nothing to add.
        .filter(
          (ask) =>
            ask.state !== 'notSent' && now - ask.askedAt < HOLDS_CHAT_MS && hqOwnerAskUnread(ask)
        )
        .map((ask) => ask.sessionId)
    )
  }

  private async refresh(seen: Seen, now: number): Promise<void> {
    const known = [...this.chats].map(([id, { version }]) => [id, version] as const)
    const since = now - HQ_OWNER_ASKS_WINDOW_MS
    const { chats, gone } = await this.read(since, known, seen.openedChats(since))
    for (const id of gone) {
      this.chats.delete(id)
    }
    for (const { sessionId, version, asks } of chats) {
      this.chats.set(sessionId, { version, asks })
    }
    for (const [id, { asks }] of this.chats) {
      // Why only those with messages: a chat still busy would be read again on every look.
      if (asks.length > 0 && asks.every((ask) => ask.askedAt < now - HQ_OWNER_ASKS_WINDOW_MS)) {
        this.chats.delete(id)
      }
    }
    this.readAt = now
  }
}

export const hqOwnerAsks = new HqOwnerAsks(async (since, known, opened) => {
  const readers = getStructuredAgentSessionHost()?.deps.journalDatabase.readers
  if (!readers) {
    throw new Error('the chat journal is not open yet')
  }
  const read = await readers.database({ kind: 'owner-asks', since, known, opened })
  if (read.kind !== 'owner-asks') {
    throw new Error(`journal reader answered ${read.kind} for owner-asks`)
  }
  return read
})
