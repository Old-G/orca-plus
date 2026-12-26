// Custom build (P5): the chat tree and the live sessions as Progress needs them. Pure.
import type { HqChatLinksResult } from '../../../../../shared/hq-chat-links'
import type { HqProgressChat } from '../../../../../shared/hq-progress'
import { hqProgressFollow } from '../../../../../shared/hq-progress-screen'
import type { HqLiveSession } from '../../../../../shared/hq-sessions'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqChatSessionId } from '../hq/hq-chat-cleanup'
import type { HqPlusWorkModel } from './hq-plus-work-view'

type Steps = HqChatLinksResult['continues']

export function hqProgressChats(
  model: HqPlusWorkModel,
  sessions: ReadonlyMap<string, HqLiveSession>,
  continues: Steps,
  slugOf: (item: HqChatItem) => string | null
): HqProgressChat[] {
  const before = new Map(continues.map((step) => [step.sessionId, step.fromSessionId]))
  const chats = new Map<string, HqProgressChat>()
  for (const { item } of [...model.runs.flatMap((run) => run.rows), ...(model.loose ?? [])]) {
    const sessionId = item.kind === 'chat' && (item.tab.entityId || hqChatSessionId(item.tab.id))
    if (!sessionId) {
      continue
    }
    const session = sessions.get(sessionId)
    chats.set(sessionId, {
      sessionId,
      project: session?.project ?? slugOf(item),
      title: session?.name ?? (item.tab.customLabel || item.tab.label || null),
      continues: hqProgressFollow(sessionId, before)
    })
  }
  return [...chats.values()]
}

/** The chat the work of a recorded one goes on in; null when it did not go anywhere. */
export function hqProgressSuccessor(
  sessionId: string,
  sessions: ReadonlyMap<string, HqLiveSession>,
  continues: Steps
): string | null {
  const session = sessions.get(sessionId)
  const after = new Map(continues.map((step) => [step.fromSessionId, step.sessionId]))
  return (
    session?.handedOffTo ?? session?.wentOnIn ?? hqProgressFollow(sessionId, after).at(-1) ?? null
  )
}

/** A page as the report panel reads it: by its path inside HQ. */
export function hqProgressPagePath(page: string, hqPath: string | null): string {
  const path = page.replaceAll('\\', '/')
  const root = hqPath ? `${hqPath.replaceAll('\\', '/').replace(/\/+$/, '')}/` : null
  return root && path.startsWith(root) ? path.slice(root.length) : path
}
