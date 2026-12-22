// Custom build (board-on-phone, owner 22.12): what the Board publisher reads from the host, kept between
// reads. Nothing is handed out until every read has succeeded once: a board built on a failed first read
// would show working chats with no lead or no wait.
import { HQ_BOARD_BEAT_MS } from '../../../../../shared/hq-board-wire'
import {
  isHqChatLinksResult,
  type HqChatLink,
  type HqChatLinksResult
} from '../../../../../shared/hq-chat-links'
import {
  isHqScreenStats,
  isHqSessionsResult,
  isPulsePeople,
  isPulseWaitings
} from '../../../../../shared/hq-plus-rpc-readers'
import type { HqLiveSession } from '../../../../../shared/hq-sessions'
import type { PulsePerson, PulseWaiting } from '../../../../../shared/pulse-types'
import type { HqPlusRead } from './hq-plus-data-reads'

const BOARD_READS: readonly HqPlusRead[] = ['chatLinks', 'sessions', 'waits', 'people']

export type BoardHostFacts = {
  links: Map<string | null, HqChatLinksResult>
  sessions: HqLiveSession[]
  waits: PulseWaiting[]
  people: PulsePerson[]
  activity: readonly { workspace: string; project: string }[]
}

type HostCall = (method: string, params?: Record<string, unknown>) => Promise<unknown>

export class BoardHostReads {
  private readonly held: BoardHostFacts = {
    links: new Map(),
    sessions: [],
    waits: [],
    people: [],
    activity: []
  }
  private readonly due = new Set<HqPlusRead>(BOARD_READS)
  private readonly unread = new Set<HqPlusRead>(BOARD_READS)
  /** The links only the journal knows, by the last scan. */
  private scanned: HqChatLink[] = []
  private scannedAt: number | null = null
  private statsAt: number | null = null

  constructor(private readonly call: HostCall) {}

  /** Null until every read has succeeded once. */
  get facts(): BoardHostFacts | null {
    return this.unread.size ? null : this.held
  }

  get waiting(): boolean {
    return this.due.size > 0
  }

  ask(reads: readonly HqPlusRead[] = BOARD_READS): void {
    for (const read of reads) {
      if (BOARD_READS.includes(read)) {
        this.due.add(read)
      }
    }
  }

  async read(rooms: readonly string[], now: number): Promise<void> {
    const due = new Set(this.due)
    this.due.clear()
    const run = async (name: HqPlusRead, read: () => Promise<void>): Promise<void> => {
      if (!due.has(name)) {
        return
      }
      try {
        await read()
        this.unread.delete(name)
      } catch {
        this.due.add(name)
      }
    }
    await Promise.all([
      run('sessions', async () => {
        const value = await this.call('hq.sessions')
        if (!isHqSessionsResult(value)) {
          throw new Error('unreadable sessions')
        }
        this.held.sessions = value.sessions
      }),
      run('waits', async () => {
        const value = await this.call('pulse.listWaitings', { status: 'open' })
        if (!isPulseWaitings(value)) {
          throw new Error('unreadable waits')
        }
        this.held.waits = value
      }),
      run('people', async () => {
        const value = await this.call('pulse.listPeople')
        if (!isPulsePeople(value)) {
          throw new Error('unreadable people')
        }
        this.held.people = value
      }),
      run('chatLinks', () => this.readLinks(rooms, now)),
      this.readStats(now)
    ])
  }

  private async readLinks(rooms: readonly string[], now: number): Promise<void> {
    const readRoom = async (
      room: string | null,
      links?: 'stored' | 'none'
    ): Promise<HqChatLinksResult> => {
      const value = await this.call('hq.chatLinks', { leadTitleRoom: room, links })
      if (!isHqChatLinksResult(value)) {
        throw new Error('unreadable chat links')
      }
      return value
    }
    const scan =
      this.scannedAt === null || now - this.scannedAt >= HQ_BOARD_BEAT_MS
        ? await readRoom(null)
        : null
    // Why after the scan: launches and lead moves are cheap to read, so they are never older than this read.
    const stored = await readRoom(null, 'stored')
    const linked = new Set([...stored.links.map((link) => link.sessionId), ...(stored.moved ?? [])])
    const beyond = (links: readonly HqChatLink[]): HqChatLink[] =>
      links.filter((link) => !linked.has(link.sessionId))
    if (scan) {
      this.scanned = beyond(scan.links)
      this.scannedAt = now
    }
    const links = [...stored.links, ...beyond(this.scanned)]
    const next = new Map<string | null, HqChatLinksResult>([[null, { ...stored, links }]])
    // Why one by one: project names on the Board depend on the room asked for.
    for (const room of rooms) {
      const names = await readRoom(room, 'none')
      next.set(room, { ...names, links, continues: stored.continues })
    }
    this.held.links = next
  }

  private async readStats(now: number): Promise<void> {
    if (this.statsAt !== null && now - this.statsAt < HQ_BOARD_BEAT_MS) {
      return
    }
    // Why no retry flag: the board can do without the journal's rooms, and the next read asks again.
    const value = await this.call('hq.screenStats', {}).catch(() => null)
    if (isHqScreenStats(value)) {
      this.held.activity = value.activity
      this.statsAt = now
    }
  }
}
