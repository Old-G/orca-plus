// Custom build (P5): the chat tree and the live sessions as Progress needs them. Pure.
import type { HqChatLinksResult } from '../../../../../shared/hq-chat-links'
import type { HqProgress, HqProgressChat } from '../../../../../shared/hq-progress'
import type { HqLiveSession } from '../../../../../shared/hq-sessions'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqChatSessionId } from '../hq/hq-chat-cleanup'
import type { HqPlusWorkModel } from './hq-plus-work-view'

type Steps = HqChatLinksResult['continues']

/** `from`, then where each step leads; a loop stops on repeat. */
function follow(from: string, next: ReadonlyMap<string, string>): string[] {
  const seen = new Set<string>()
  for (let id = next.get(from); id && id !== from && !seen.has(id); id = next.get(id)) {
    seen.add(id)
  }
  return [...seen]
}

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
      continues: follow(sessionId, before)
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
  return session?.handedOffTo ?? session?.wentOnIn ?? follow(sessionId, after).at(-1) ?? null
}

/** Only the projects of the room on view, with the last record among them. */
export function hqProgressInRoom(
  progress: HqProgress,
  shows: (ref: { repoId: string | null }) => boolean
): HqProgress {
  const projects = progress.projects.filter(({ repoId }) => shows({ repoId }))
  const accepted = progress.accepted.filter(({ repoId }) => shows({ repoId }))
  if (
    projects.length === progress.projects.length &&
    accepted.length === progress.accepted.length
  ) {
    return progress
  }
  const times = projects
    .flatMap(({ tasks, closed, unrecorded }) => [
      ...tasks,
      ...closed.flatMap((plan) => plan.tasks),
      ...unrecorded
    ])
    .concat(accepted.flatMap(({ tasks }) => tasks))
    .map((task) => task.lastAt ?? 0)
  return { ...progress, projects, accepted, lastAt: Math.max(0, ...times) || null }
}

/** A page as the report panel reads it: by its path inside HQ. */
export function hqProgressPagePath(page: string, hqPath: string | null): string {
  const path = page.replaceAll('\\', '/')
  const root = hqPath ? `${hqPath.replaceAll('\\', '/').replace(/\/+$/, '')}/` : null
  return root && path.startsWith(root) ? path.slice(root.length) : path
}
