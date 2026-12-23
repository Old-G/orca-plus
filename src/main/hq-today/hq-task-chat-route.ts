// Custom build (owner 10.12): the chat a «Where to?» card suggests, told by the code without a model.
import type { HqRoute } from '../../shared/hq-router'
import { hqSessionClosed } from '../../shared/hq-sessions'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { routerWorkSession } from './hq-router-chats'
import type { HqRouterScope } from './hq-router-scope'
import { hqRouterReview } from './hq-router-work'

/** A chat suggestion the code can tell without a model: the router's route shape, asked first. */
function hqMechanicalRoute(
  target: { chat: string; title: string | null; project: string | null },
  why: string
): HqRoute {
  return {
    target: target.chat,
    targetTitle: target.title,
    repoId: null,
    project: target.project,
    level: 'worker',
    how: 'ref',
    why,
    auto: false,
    askFirst: true,
    alternatives: [],
    confidence: null,
    model: null
  }
}

const RECENT_CHATS_MS = 14 * 24 * 60 * 60_000

/** Owner 10.12: the chat a «Where to?» card suggests, without a model — the chat that waits on the task,
 *  else a live chat that names it (its task, its address). Null when nothing names it. */
export function hqTaskChatRoute(
  runtime: Pick<
    OrcaRuntimeService,
    'pulseListWaitings' | 'pulseListRecentSessions' | 'pulseRouter' | 'pulseGetSession'
  >,
  link: string | null,
  taskIds: readonly string[],
  scope?: HqRouterScope
): HqRoute | null {
  // Why whole ids: DEV-12 must not pick the chat of DEV-123.
  const ids = taskIds.map(
    (id) =>
      new RegExp(`(^|[^a-z0-9])${id.toLowerCase().replace(/[^a-z0-9]/g, '\\$&')}($|[^a-z0-9])`)
  )
  const names = (value: string | null | undefined): boolean =>
    !!value && ids.some((id) => id.test(value.toLowerCase()))
  const prefixOf = (ref: string): boolean =>
    !!link && link.startsWith(ref) && !/^[a-z0-9]/i.test(link.slice(ref.length))
  const waitings = (
    scope
      ? runtime.pulseRouter().roomTaskWaitings(scope)
      : runtime.pulseListWaitings({ direction: 'on-them' })
  ).filter(
    (entry) =>
      entry.status === 'open' &&
      entry.agentSessionId &&
      ((entry.sourceRef && prefixOf(entry.sourceRef)) ||
        names(entry.sourceRef) ||
        names(entry.title))
  )
  const manual = () =>
    scope
      ? {
          ...hqRouterReview('Check the existing assignments before choosing a chat'),
          scope: scope.key
        }
      : null
  const route = (chat: string, why: string): HqRoute | null => {
    const session = runtime.pulseGetSession(chat)
    if (scope && (!session || !routerWorkSession(runtime, scope, session))) {
      return manual()
    }
    const choice = hqMechanicalRoute(
      { chat, title: runtime.pulseRouter().chatName(chat), project: session?.project ?? null },
      why
    )
    return scope ? { ...choice, scope: scope.key, worktreeId: session?.worktreeId } : choice
  }
  const waiting = waitings[0]
  if (waitings.some((w) => w.agentSessionId !== waiting?.agentSessionId)) {
    return manual()
  }
  if (waiting?.agentSessionId) {
    return route(waiting.agentSessionId, `it waits on this: «${waiting.title.slice(0, 80)}»`)
  }
  if (ids.length === 0) {
    return null
  }
  const since = Date.now() - RECENT_CHATS_MS
  const chats = (
    scope
      ? runtime.pulseRouter().roomSessions(scope.room, since)
      : runtime.pulseListRecentSessions(since)
  ).filter(
    (session) => !hqSessionClosed(session) && (names(session.taskRef) || names(session.address))
  )
  if (chats.length > 1) {
    return manual()
  }
  const chat = chats[0]
  return chat ? route(chat.sessionId, `the chat names ${taskIds[0]}`) : null
}
