// Custom build (P7a): what the Mac's and the phone's Progress screens decide alike — the room's projects
// and what a press on a task opens, and where a chat's work went on. Pure.
import type { HqChatLinksResult } from './hq-chat-links'
import type { HqProgress, HqProgressTask } from './hq-progress'
import type { HqLiveSession } from './hq-sessions'

/** `from`, then where each step leads; a loop stops on repeat. */
export function hqProgressFollow(from: string, next: ReadonlyMap<string, string>): string[] {
  const seen = new Set<string>()
  for (let id = next.get(from); id && id !== from && !seen.has(id); id = next.get(id)) {
    seen.add(id)
  }
  return [...seen]
}

/** The chat the work of a recorded one goes on in; null when it did not go anywhere. */
export function hqProgressSuccessor(
  sessionId: string,
  sessions: ReadonlyMap<string, Pick<HqLiveSession, 'handedOffTo' | 'wentOnIn'>>,
  continues: HqChatLinksResult['continues']
): string | null {
  const session = sessions.get(sessionId)
  const after = new Map(continues.map((step) => [step.fromSessionId, step.sessionId]))
  return (
    session?.handedOffTo ?? session?.wentOnIn ?? hqProgressFollow(sessionId, after).at(-1) ?? null
  )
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

/**
 * The report, else his own chat where it stands now, else the chat of the latest stage. Without a chat it is
 * the plan, and the screen says over it that no chat is recorded.
 */
export type HqProgressOpens =
  | { kind: 'page'; page: string; chatless: boolean }
  | { kind: 'chat'; sessionId: string }
  | { kind: 'nothing' }

export function hqProgressTaskOpens({ report, chat, points }: HqProgressTask): HqProgressOpens {
  if (report) {
    return { kind: 'page', page: report, chatless: false }
  }
  const recorded =
    points.findLast((point) => point.chat && point.stage !== 'ask') ??
    points.findLast((point) => point.chat ?? point.page)
  const sessionId = chat ?? recorded?.chat?.sessionId
  if (sessionId) {
    return { kind: 'chat', sessionId }
  }
  return recorded?.page
    ? { kind: 'page', page: recorded.page, chatless: true }
    : { kind: 'nothing' }
}
