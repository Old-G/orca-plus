// Custom build (work-slots): which chats work right now. A slot is taken when a message is granted to
// a chat, before its turn exists, and held while a turn runs without an open question.
import { createHash } from 'node:crypto'
import {
  WorkSlotLimit,
  type WorkSlotLimitEvents,
  type WorkSlotStart,
  type WorkSlotWaitEnd
} from './work-slot-limit'

export type WorkSlotChatKind = 'lead' | 'worker' | 'auto' | 'own'
type Mode = 'hard' | 'soft'

/** No texts, names or paths: `chat` is the start of the SHA-256 of its session id. */
export type WorkSlotRecord =
  | { event: 'start'; limit: number; softWaitMs: number }
  | { event: 'busy' | 'free'; chat: string; kind: WorkSlotChatKind; working: number }
  | { event: 'queue'; mode: Mode; chat: string; kind: WorkSlotChatKind; waiting: number }
  | {
      event: 'wait'
      mode: Mode
      chat: string
      kind: WorkSlotChatKind
      waitMs: number
      end: WorkSlotWaitEnd
    }

/** The status feed is asynchronous: a parked delivery outruns the `working` it caused. */
export const GRANT_LINGER_MS = 2_000
/** The feed says `working` for a message not granted yet too; past this the agent began on its own. */
const SELF_START_MS = 5_000
const SOFT_WAIT_MS = 5 * 60_000

/** Not the id's own start: every member of a bot room shares it. */
export function chatTag(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 8)
}

export type WorkSlotCounterDeps = {
  limit: number
  now: () => number
  kindOf: (sessionId: string) => WorkSlotChatKind
  record: (entry: WorkSlotRecord) => void
}

export class WorkSlotCounter {
  /** Granted chats; a number is when a parked grant expires. */
  private readonly grants = new Map<string, number | null>()
  private readonly turns = new Set<string>()
  private readonly working = new Set<string>()
  /** Working since then, with no grant that would say why. */
  private readonly unexplained = new Map<string, number>()
  private readonly limits: WorkSlotLimit[]

  constructor(private readonly deps: WorkSlotCounterDeps) {
    this.limits = [
      new WorkSlotLimit(deps.limit, Infinity, this.limitEvents('hard')),
      new WorkSlotLimit(deps.limit, SOFT_WAIT_MS, this.limitEvents('soft'))
    ]
    deps.record({ event: 'start', limit: deps.limit, softWaitMs: SOFT_WAIT_MS })
  }

  get busy(): number {
    return this.working.size
  }

  granted(id: string, source: WorkSlotStart): void {
    this.grants.set(id, null)
    this.settle(id, source)
  }

  parked(id: string): void {
    if (!this.grants.has(id)) {
      return
    }
    if (this.turns.has(id)) {
      this.grants.delete(id)
    } else {
      this.grants.set(id, this.deps.now() + GRANT_LINGER_MS)
    }
  }

  /** What the status feed says; `false` may still be the row from before the grant. */
  observe(id: string, working: boolean): void {
    if (!working) {
      this.turns.delete(id)
    } else {
      this.turns.add(id)
      if (typeof this.grants.get(id) === 'number') {
        this.grants.delete(id)
      }
    }
    this.settle(id, 'self')
  }

  closed(id: string): void {
    this.grants.delete(id)
    this.turns.delete(id)
    this.settle(id, 'self')
  }

  closeAll(): void {
    this.working.forEach((id) => this.closed(id))
  }

  tick(): void {
    const now = this.deps.now()
    for (const [id, expiresAt] of this.grants) {
      if (expiresAt !== null && expiresAt <= now) {
        this.grants.delete(id)
        this.settle(id, 'self')
      }
    }
    for (const [id, since] of this.unexplained) {
      if (since + SELF_START_MS <= now) {
        this.explain(id, 'self', now, since)
      }
    }
    this.limits.forEach((limit) => limit.advance(now))
  }

  private settle(id: string, source: WorkSlotStart): void {
    const now = this.deps.now()
    const works = this.grants.has(id) || this.turns.has(id)
    if (works === this.working.has(id)) {
      if (source !== 'self' && this.unexplained.has(id)) {
        this.explain(id, source, now)
      } else {
        this.limits.forEach((limit) => limit.ownerCame(id, source, now))
      }
      return
    }
    if (works) {
      this.working.add(id)
      if (source === 'self') {
        this.unexplained.set(id, now)
      } else {
        this.explain(id, source, now)
      }
    } else {
      this.working.delete(id)
      this.unexplained.delete(id)
      this.limits.forEach((limit) => limit.stop(id, now))
    }
    this.deps.record({
      event: works ? 'busy' : 'free',
      ...this.chat(id),
      working: this.working.size
    })
  }

  private explain(id: string, source: WorkSlotStart, now: number, since = now): void {
    this.unexplained.delete(id)
    this.limits.forEach((limit) => limit.start(id, source, now, since))
  }

  private limitEvents(mode: Mode): WorkSlotLimitEvents {
    return {
      queued: (id, waiting) =>
        this.deps.record({ event: 'queue', mode, ...this.chat(id), waiting }),
      waited: (id, waitMs, end) =>
        this.deps.record({
          event: 'wait',
          mode,
          ...this.chat(id),
          waitMs: Math.round(waitMs),
          end
        })
    }
  }

  private chat(id: string): { chat: string; kind: WorkSlotChatKind } {
    return { chat: chatTag(id), kind: this.deps.kindOf(id) }
  }
}
