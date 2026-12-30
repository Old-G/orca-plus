// Custom build (work-slots): replays the real turns as if only `limit` chats could work at once.
// Nothing is held back in life; a chat that would have waited is shifted here by its wait.

/** `queue`: would wait for a slot. `owner`: the person's own message. `self`: a turn the agent opened. */
export type WorkSlotStart = 'queue' | 'owner' | 'self'
export type WorkSlotWaitEnd = 'slot' | 'deadline' | 'owner'

type LimitedChat = {
  since: number
  admittedAt: number | null
  /** Finished real work; the slot is held for this long after admission. */
  workMs: number
  runningSince: number | null
}

export type WorkSlotLimitEvents = {
  queued: (chat: string, waiting: number) => void
  waited: (chat: string, waitMs: number, end: WorkSlotWaitEnd) => void
}

export class WorkSlotLimit {
  /** In arrival order, so the first one not admitted is the head of the queue. */
  private readonly chats = new Map<string, LimitedChat>()

  constructor(
    private readonly limit: number,
    private readonly maxWaitMs: number,
    private readonly events: WorkSlotLimitEvents
  ) {}

  /** `since`: when it really began, for a turn told apart only later. */
  start(id: string, source: WorkSlotStart, now: number, since = now): void {
    this.advance(now)
    const known = this.chats.get(id)
    if (known) {
      known.runningSince ??= since
      this.ownerCame(id, source, now)
      return
    }
    const waits = source === 'queue' && (this.held() >= this.limit || this.waiting().length > 0)
    this.chats.set(id, {
      since,
      admittedAt: waits ? null : since,
      workMs: 0,
      runningSince: since
    })
    if (waits) {
      this.events.queued(id, this.waiting().length)
    }
  }

  ownerCame(id: string, source: WorkSlotStart, now: number): void {
    const chat = this.chats.get(id)
    if (source === 'owner' && chat?.admittedAt === null) {
      this.admit(id, chat, now, 'owner')
    }
  }

  stop(id: string, now: number): void {
    this.advance(now)
    const chat = this.chats.get(id)
    if (chat && chat.runningSince !== null) {
      chat.workMs += now - chat.runningSince
      chat.runningSince = null
      this.advance(now)
    }
  }

  /** Plays every release and deadline up to `now` in time order. */
  advance(now: number): void {
    for (;;) {
      let next: { at: number; id: string; chat: LimitedChat } | null = null
      for (const [id, chat] of this.chats) {
        const at = this.nextChange(chat)
        if (at <= now && (!next || at < next.at)) {
          next = { at, id, chat }
        }
      }
      if (!next) {
        return
      }
      if (next.chat.admittedAt === null) {
        this.admit(next.id, next.chat, next.at, 'deadline')
      } else {
        this.chats.delete(next.id)
        this.fill(next.at)
      }
    }
  }

  private nextChange(chat: LimitedChat): number {
    if (chat.admittedAt === null) {
      return chat.since + this.maxWaitMs
    }
    return chat.runningSince === null ? chat.admittedAt + chat.workMs : Infinity
  }

  private fill(at: number): void {
    for (const [id, chat] of this.waiting()) {
      if (this.held() >= this.limit) {
        return
      }
      this.admit(id, chat, at, 'slot')
    }
  }

  private admit(id: string, chat: LimitedChat, at: number, end: WorkSlotWaitEnd): void {
    chat.admittedAt = at
    this.events.waited(id, at - chat.since, end)
  }

  private waiting(): [string, LimitedChat][] {
    return [...this.chats].filter(([, chat]) => chat.admittedAt === null)
  }

  private held(): number {
    return this.chats.size - this.waiting().length
  }
}
