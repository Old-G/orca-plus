// Custom build (hq-close-after-successor, T29 23.12): who goes on with a chat when no handoff was recorded —
// the one rule for every reader of `handedOffTo`. Evidence is recorded (launch links, worktree, thread
// address), never what a chat said.
import { hqSameTaskAddress } from '../../shared/hq-chat-chain'
import type { HqLiveSession } from '../../shared/hq-sessions'

/** Why: a launch alone leaves activity seconds after it; a chat that works leaves later one. */
const STARTED_AFTER_MS = 30_000
const MAX_HOPS = 32

export type HqContinuationInput = {
  /** With their recorded roles: a chat that started its successor must not read as that one's coordinator. */
  sessions: readonly HqLiveSession[]
  launch: (sessionId: string) => { by: string; at: number } | null
  threadExists: (address: string) => boolean
  /** The chat runs others beside `except`, by launch or by a Lead's move. */
  coordinates: (sessionId: string, except: ReadonlySet<string>) => boolean
}

function open(session: HqLiveSession): boolean {
  return session.tabOpen && session.state !== 'closed'
}

/** Leads hand over by their plan, reviewers and Leads continue nobody; many Leads have no recorded role. */
function continuable(session: HqLiveSession): boolean {
  return (
    (session.role === null || session.role === 'worker') &&
    !/\/(?:sub)?lead-/.test(session.address ?? '')
  )
}

/** `sessions` with `handedOffTo` set on each open chat whose task a later, open and working chat took over. */
export function withHqContinuations(input: HqContinuationInput): HqLiveSession[] {
  const { sessions, launch } = input
  const byId = new Map(sessions.map((session) => [session.sessionId, session]))
  const byWorktree = new Map<string, HqLiveSession[]>()
  for (const session of sessions) {
    if (session.worktreeId && continuable(session) && launch(session.sessionId)) {
      byWorktree.set(session.worktreeId, [...(byWorktree.get(session.worktreeId) ?? []), session])
    }
  }

  const nextOf = (from: HqLiveSession): HqLiveSession | null => {
    const recorded = from.handedOffTo ? byId.get(from.handedOffTo) : undefined
    if (recorded) {
      return recorded
    }
    const started = launch(from.sessionId)
    // Why a launch of its own: a chat the owner opened is his to close.
    if (!started || !from.worktreeId || !from.address || !continuable(from)) {
      return null
    }
    const later = (byWorktree.get(from.worktreeId) ?? []).flatMap((chat) => {
      const by = launch(chat.sessionId)
      return by &&
        chat.sessionId !== from.sessionId &&
        by.at > started.at &&
        chat.address &&
        hqSameTaskAddress(chat.address, from.address ?? '', {
          launchedByIt: by.by === from.sessionId,
          threadExists: input.threadExists
        })
        ? [{ chat, at: by.at }]
        : []
    })
    return later.sort((a, b) => b.at - a.at)[0]?.chat ?? null
  }

  return sessions.map((session) => {
    if (!open(session) || !continuable(session)) {
      return session
    }
    const chain = new Set([session.sessionId])
    let end = session
    for (let next = nextOf(end); next && chain.size < MAX_HOPS; next = nextOf(end)) {
      if (chain.has(next.sessionId)) {
        return session
      }
      chain.add(next.sessionId)
      end = next
    }
    if (end === session || end.sessionId === session.handedOffTo || !open(end)) {
      return session
    }
    const at = launch(end.sessionId)?.at ?? 0
    const works = end.midTurn || end.lastActivityAt - at >= STARTED_AFTER_MS
    const runsOthers =
      sessions.some(
        (chat) =>
          open(chat) &&
          !chain.has(chat.sessionId) &&
          launch(chat.sessionId)?.by === session.sessionId
      ) || input.coordinates(session.sessionId, chain)
    return works && !runsOthers
      ? { ...session, handedOffTo: end.sessionId, handoffInferred: true as const }
      : session
  })
}
