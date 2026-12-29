// Custom build (hq-stopped-line, owner 22.12): one line in HQ+ for a chat the owner wrote in that was closed
// or stopped. The rule is one for the Mac and the phone: both draw the card's `stopped` field.
import type { HeadquartersCard, HeadquartersSnapshot } from '../../shared/hq-headquarters'
import type { JournalLastAnswer } from '../native-chat/agent-session-journal/journal-chat-lookups'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { leadSummaryBlock } from '../../shared/agent-session/requests/lead-summary-pin'
import {
  HQ_SAID_NOTHING,
  hqSaid,
  hqStatusLine,
  type HqSaid,
  type HqStatusKind
} from '../../shared/hq-status-line'
import { KEPT_MS, type StoppedChat } from '../orca-plus/pulse/pulse-stopped-chats'

export type StoppedLine = Pick<StoppedChat, 'session' | 'title' | 'text' | 'at' | 'closed'> & {
  sessionId: string
  kind: HqStatusKind | 'closed'
  said: HqSaid
}

/** Which chats the owner typed in: a yes holds for good, a no until the work's next reply. */
export class OwnerWroteIn {
  private readonly yes = new Set<string>()
  private readonly noAt = new Map<string, number>()

  constructor(private readonly typed: (ids: readonly string[]) => Promise<ReadonlySet<string>>) {}

  async read(ids: readonly string[], repliedAt: number, now: number): Promise<boolean> {
    if (ids.some((id) => this.yes.has(id))) {
      return true
    }
    const unread = ids.filter((id) => (this.noAt.get(id) ?? -Infinity) <= repliedAt)
    if (unread.length === 0) {
      return false
    }
    const typed = await this.typed(unread)
    for (const id of unread) {
      if (typed.has(id)) {
        this.yes.add(id)
        this.noAt.delete(id)
      } else {
        this.noAt.set(id, now)
      }
    }
    return unread.some((id) => typed.has(id))
  }
}

const ANSWER_MAX = 8_000

type LastAnswer = { text: string; at: number; said: HqSaid }

/** The whole last answer of a chat and what it says, read once per answer. */
export class LastAnswers {
  private kept = new Map<string, { of: string; answer: LastAnswer | null }>()

  constructor(
    private readonly answers: (
      ids: readonly string[],
      open: readonly string[]
    ) => Promise<ReadonlyMap<string, JournalLastAnswer>>
  ) {}

  async read(chats: readonly EndedChat[]): Promise<ReadonlyMap<string, LastAnswer>> {
    const unread = chats.filter(
      (chat) => this.kept.get(chat.session.sessionId)?.of !== answerOf(chat)
    )
    if (unread.length > 0) {
      const ids = (of: readonly StoppedChat[]) => of.map((chat) => chat.session.sessionId)
      const open = ids(unread.filter((chat) => !chat.closed))
      const read = await this.answers(ids(unread), open).catch((error: unknown) => {
        console.warn('[hq-stopped-line] the whole answers could not be read:', error)
        return null
      })
      // Why not at once: another room's screen asks in turn.
      if (this.kept.size > 500) {
        const asked = new Set(ids(chats))
        this.kept = new Map([...this.kept].filter(([id]) => asked.has(id)))
      }
      // Not read this time: what was read before stands, and the next call asks again.
      for (const chat of read ? unread : []) {
        const { sessionId } = chat.session
        const { text: whole, at, before } = read?.get(sessionId) ?? { text: '', at: 0 }
        const text = leadSummaryBlock(before ? `${before}\n\n${whole}` : whole)
        this.kept.set(sessionId, {
          of: answerOf(chat),
          answer: text
            ? {
                text: text.length > ANSWER_MAX ? `${text.slice(0, ANSWER_MAX - 1)}\u2026` : text,
                at,
                // By the whole answer: a chat says what it waits for last, which the cut drops.
                said: hqSaid(whole, at)
              }
            : null
        })
      }
    }
    return new Map(
      chats.flatMap(({ session }) => {
        const answer = this.kept.get(session.sessionId)?.answer
        return answer ? [[session.sessionId, answer] as const] : []
      })
    )
  }
}

/** Why the close too: a chat can work on after its last notice and close with a newer answer. */
const answerOf = ({ finishedAt, closed, at, turnAt }: EndedChat): string =>
  `${finishedAt}:${closed ? at : turnAt}`

function journalReaders() {
  const readers = getStructuredAgentSessionHost()?.deps.journalDatabase.readers
  if (!readers) {
    throw new Error('the chat journal is not open yet')
  }
  return readers
}

export async function readLastAnswers(
  sessionIds: readonly string[],
  open: readonly string[]
): Promise<ReadonlyMap<string, JournalLastAnswer>> {
  const read = await journalReaders().database({ kind: 'last-answers', sessionIds, open })
  if (read.kind !== 'last-answers') {
    throw new Error(`journal reader answered ${read.kind} for last-answers`)
  }
  return new Map(read.answers)
}

export async function readOwnerTyped(sessionIds: readonly string[]): Promise<ReadonlySet<string>> {
  const read = await journalReaders().database({ kind: 'owner-typed-chats', sessionIds })
  if (read.kind !== 'owner-typed-chats') {
    throw new Error(`journal reader answered ${read.kind} for owner-typed-chats`)
  }
  return new Set(read.sessionIds)
}

export async function readOwnerOpened(sessionIds: readonly string[]): Promise<ReadonlySet<string>> {
  const read = await journalReaders().database({ kind: 'owner-opened-chats', sessionIds })
  if (read.kind !== 'owner-opened-chats') {
    throw new Error(`journal reader answered ${read.kind} for owner-opened-chats`)
  }
  return new Set(read.sessionIds)
}

export type StoppedLineSources = {
  owner: OwnerWroteIn
  answers: LastAnswers
  /** When the owner last came to the chat itself: reopened it, opened its tab, or saw an open one on screen. */
  cameAt: (sessionId: string, closed: boolean) => number | undefined
  /** Why asked: the sessions table can call a chat done that started again, or working when its turn was
   *  cut off. */
  lastTurn: (sessionId: string) => { state: string; at: number } | undefined
  /** Headquarters tells a silent chat once and no worker's silence (lead 28.12); a passed check always. */
  screen: 'board' | 'headquarters'
}

/** Why: the notice can come before the answer's last words are in the journal. */
const ANSWER_SETTLES_MS = 60_000

/** `turnAt`: when the chat's last turn ended; it says when to read the answer again, never what it says. */
type EndedChat = StoppedChat & { turnAt: number }

export async function stoppedLines(
  stopped: readonly StoppedChat[],
  { owner, answers, cameAt, lastTurn, screen }: StoppedLineSources,
  now = Date.now()
): Promise<StoppedLine[]> {
  const ended = stopped.flatMap((chat): EndedChat[] => {
    const { sessionId } = chat.session
    const turn = lastTurn(sessionId)
    const turnAt = turn?.at ?? 0
    const over = chat.closed
      ? (cameAt(sessionId, true) ?? 0) <= chat.at
      : now - Math.max(chat.finishedAt, turnAt) >= ANSWER_SETTLES_MS &&
        !(turn ? turn.state === 'open' : chat.working)
    return over ? [{ ...chat, turnAt }] : []
  })
  const read = await answers.read(ended)
  const due = ended.flatMap((chat): { chat: EndedChat; line: StoppedLine }[] => {
    const { session, title, closed, coordinates } = chat
    const { sessionId } = session
    // An open chat says what its last answer said, since that answer; its notice speaks only without one.
    const {
      text,
      at: answeredAt,
      said
    } = read.get(sessionId) ?? { text: chat.text, at: chat.finishedAt, said: HQ_SAID_NOTHING }
    if (!closed && answeredAt === 0) {
      return []
    }
    const status = closed
      ? { kind: 'closed' as const, at: chat.at, again: false }
      : hqStatusLine({
          said,
          finishedAt: answeredAt,
          seenAt: chat.seenAt >= answeredAt ? chat.seenAt : 0,
          cameAt: cameAt(sessionId, false) ?? 0,
          coordinates,
          now
        })
    const boardOnly = status?.kind === 'quiet' && (status.again || chat.worker)
    const since = Math.max(answeredAt, status?.kind === 'overdue' ? (said.checkAt ?? 0) : 0)
    const old = !closed && now - since > KEPT_MS
    return status && !old && !(boardOnly && screen === 'headquarters')
      ? [
          {
            chat,
            line: {
              session,
              sessionId,
              title,
              text,
              closed,
              said,
              kind: status.kind,
              at: status.at
            }
          }
        ]
      : []
  })
  const lines: StoppedLine[] = []
  const told = new Set<string>()
  for (const { chat, line } of due.toSorted((a, b) => b.line.at - a.line.at)) {
    const chain = chat.chain()
    const repliedAt = Math.max(chat.finishedAt, chat.turnAt)
    if (chain.some((id) => told.has(id)) || !(await owner.read(chain, repliedAt, now))) {
      continue
    }
    for (const id of chain) {
      told.add(id)
    }
    lines.push(line)
  }
  return lines
}

const stoppedOf = ({ text, at, closed }: StoppedLine) => ({ text, at, closed })

/** The line goes on the card its chat leads; a chat with no card of its own gets one. */
export function withStoppedLines(
  snapshot: HeadquartersSnapshot,
  lines: readonly StoppedLine[]
): HeadquartersSnapshot {
  if (lines.length === 0) {
    return snapshot
  }
  const byLead = new Map(lines.map((line) => [line.sessionId, line]))
  const cards = snapshot.cards.map((card): HeadquartersCard => {
    const line = card.lead ? byLead.get(card.lead) : undefined
    if (!line) {
      return card
    }
    byLead.delete(line.sessionId)
    return { ...card, stopped: stoppedOf(line), at: Math.max(card.at, line.at) }
  })
  for (const line of byLead.values()) {
    const { session } = line
    cards.push({
      workId: `chat:${line.sessionId}`,
      revision: 0,
      room: session.workspace,
      project: session.project,
      title: line.title,
      goal: '',
      origin: 'Chat',
      plan: null,
      lead: line.sessionId,
      worktreeId: session.worktreeId,
      address: session.address,
      members: [line.sessionId],
      closed: line.closed,
      review: false,
      state: 'idle',
      finished: 0,
      total: 0,
      next: '',
      decision: '',
      at: line.at,
      questions: [],
      decisions: [],
      stopped: stoppedOf(line)
    })
  }
  return { ...snapshot, cards }
}
