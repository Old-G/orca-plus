// Custom build (chat-retention): which chats are old enough to delete. A chat is its whole /clear
// lineage: one member that is fresh or held keeps every member.
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { clearedInto } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

export const CHAT_RETENTION_KEEP_MS = 14 * 86_400_000

export type ChatRetentionRecord = Pick<
  AgentSessionRecord,
  | 'sessionId'
  | 'createdAt'
  | 'updatedAt'
  | 'reopenedAt'
  | 'teammateReopenedAt'
  | 'lastTurn'
  | 'conversationCommand'
>

/** What the host knows of one session. */
export type ChatRetentionFacts = {
  journalActivityAt: (sessionId: string) => number
  queued: (sessionId: string) => boolean
  tab: (sessionId: string) => boolean
  running: (sessionId: string) => boolean
  automation: (sessionId: string) => boolean
  archived: (sessionId: string) => boolean
  unreadable: (sessionId: string) => boolean
  exists: (sessionId: string) => boolean
}

export type ChatRetentionChat = {
  root: string
  sessionIds: string[]
  lastActivityAt: number
  /** A /clear successor exists that these records did not hold. */
  partial: boolean
  unreadable: boolean
  tab: boolean
  running: boolean
  queued: boolean
  automation: boolean
  archived: boolean
}

export type ChatRetentionKept =
  | 'fresh'
  | 'changed'
  | 'unreadable'
  | 'tab'
  | 'running'
  | 'queued'
  | 'automation'
  | 'archive'

export function retentionChats(
  records: readonly ChatRetentionRecord[],
  rootOf: (sessionId: string) => string,
  facts: ChatRetentionFacts
): ChatRetentionChat[] {
  const lineages = new Map<string, ChatRetentionRecord[]>()
  for (const record of records) {
    const root = rootOf(record.sessionId)
    const members = lineages.get(root)
    if (members) {
      members.push(record)
    } else {
      lineages.set(root, [record])
    }
  }
  return [...lineages].map(([root, members]) => {
    const sessionIds = members.map((record) => record.sessionId)
    const successors = members.flatMap((record) => clearedInto(record) ?? [])
    return {
      root,
      sessionIds,
      lastActivityAt: Math.max(
        ...members.flatMap((record) => [
          facts.journalActivityAt(record.sessionId),
          record.lastTurn?.at ?? 0,
          record.updatedAt,
          record.reopenedAt ?? 0,
          record.teammateReopenedAt ?? 0,
          record.createdAt
        ])
      ),
      partial: successors.some((id) => !sessionIds.includes(id) && facts.exists(id)),
      unreadable: [...sessionIds, ...successors].some(facts.unreadable),
      tab: sessionIds.some(facts.tab),
      running: sessionIds.some(facts.running),
      queued: sessionIds.some(facts.queued),
      automation: sessionIds.some(facts.automation),
      archived: sessionIds.every(facts.archived)
    }
  })
}

/** Why the chat stays, or null when age and the host's facts let it go. */
export function chatKeptBecause(chat: ChatRetentionChat, now: number): ChatRetentionKept | null {
  if (now - chat.lastActivityAt <= CHAT_RETENTION_KEEP_MS) {
    return 'fresh'
  }
  if (chat.partial) {
    return 'changed'
  }
  if (chat.unreadable) {
    return 'unreadable'
  }
  if (chat.tab) {
    return 'tab'
  }
  if (chat.running) {
    return 'running'
  }
  if (chat.queued) {
    return 'queued'
  }
  if (chat.automation) {
    return 'automation'
  }
  return chat.archived ? null : 'archive'
}

/** An agent is at work in the chat, or may be; a chat without a kept relay has `relay` undefined. */
export function chatRuns(seen: { loaded: boolean; relay: unknown; leased: boolean }): boolean {
  return seen.loaded || seen.relay !== undefined || seen.leased
}
