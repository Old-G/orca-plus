// Custom build (hq-stopped-line, owner 22.12): one line in HQ+ for a chat the owner wrote in that was closed
// or stopped. The rule is one for the Mac and the phone: both draw the card's `stopped` field.
import type { HeadquartersCard, HeadquartersSnapshot } from '../../shared/hq-headquarters'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { leadSummaryBlock } from '../../shared/agent-session/requests/lead-summary-pin'
import type { StoppedChat } from '../orca-plus/pulse/pulse-stopped-chats'

export type StoppedLine = Omit<StoppedChat, 'chain' | 'finishedAt'> & { sessionId: string }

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

/** The whole last answer of a chat with a line; an ended chat is read once. */
export class LastAnswers {
  private kept = new Map<string, { at: number; answer: string | null }>()

  constructor(
    private readonly answers: (ids: readonly string[]) => Promise<ReadonlyMap<string, string>>
  ) {}

  async whole(lines: readonly StoppedLine[]): Promise<StoppedLine[]> {
    const unread = lines.filter((line) => this.kept.get(line.sessionId)?.at !== line.at)
    if (unread.length > 0) {
      const read = await this.answers(unread.map((line) => line.sessionId))
      // Why not only these lines: another room's screen asks in turn.
      if (this.kept.size > 500) {
        this.kept = new Map()
      }
      for (const { sessionId, at } of unread) {
        const text = leadSummaryBlock(read.get(sessionId) ?? '')
        const answer = text.length > ANSWER_MAX ? `${text.slice(0, ANSWER_MAX - 1)}\u2026` : text
        this.kept.set(sessionId, { at, answer: answer || null })
      }
    }
    return lines.map((line) => ({
      ...line,
      text: this.kept.get(line.sessionId)?.answer ?? line.text
    }))
  }
}

function journalReaders() {
  const readers = getStructuredAgentSessionHost()?.deps.journalDatabase.readers
  if (!readers) {
    throw new Error('the chat journal is not open yet')
  }
  return readers
}

export async function readLastAnswers(
  sessionIds: readonly string[]
): Promise<ReadonlyMap<string, string>> {
  const read = await journalReaders().database({ kind: 'last-answers', sessionIds })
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

export async function stoppedLines(
  chats: readonly StoppedChat[],
  owner: OwnerWroteIn,
  /** When the owner last came to the chat itself: reopened it, or opened its tab. */
  cameAt: (sessionId: string) => number | undefined,
  now = Date.now()
): Promise<StoppedLine[]> {
  const lines: StoppedLine[] = []
  const told = new Set<string>()
  for (const { chain, finishedAt, ...chat } of chats.toSorted((a, b) => b.at - a.at)) {
    const { sessionId } = chat.session
    if (
      (cameAt(sessionId) ?? 0) > chat.at ||
      chain.some((id) => told.has(id)) ||
      !(await owner.read(chain, finishedAt, now))
    ) {
      continue
    }
    for (const id of chain) {
      told.add(id)
    }
    lines.push({ ...chat, sessionId })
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
