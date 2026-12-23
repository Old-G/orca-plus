// The HQ chats (Leads and others in the HQ folder, outside every room) the router may offer a message to.
import { HQ_JOURNAL_ALL_ROOMS, type HqSession } from '../../shared/hq-journal'
import { hqSessionClosed } from '../../shared/hq-sessions'
import { routeTo, type HqRoute } from '../../shared/hq-router'
import { hqRouterLinkedMessage, hqRouterRefs } from '../../shared/hq-router-refs'
import { hqPlanLeadPassedOn, hqPlanLeadRefsOf } from '../hq-journal/hq-lead-plan-line'
import { hqDoneRowChatsOf } from '../hq-sessions/hq-done-rows'
import type { RouterBinding } from '../orca-plus/pulse/pulse-router-graph'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { routerWorkSession } from './hq-router-chats'
import type { HqRouterScope } from './hq-router-scope'
import { hqUnassigned } from './hq-router-triage'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

/** An open HQ chat (not a service chat); its project is HQ or none, as a chat in the HQ folder has. */
export function hqChatSession(runtime: OrcaRuntimeService, id: string): HqSession | null {
  const session = runtime.pulseGetSession(id)
  return session &&
    session.workspace === HQ_JOURNAL_ALL_ROOMS &&
    (!session.project || session.project.toLowerCase() === 'hq') &&
    !hqSessionClosed(session) &&
    !runtime.pulseRouter().serviceChat(id)
    ? session
    : null
}

/** The HQ chat this thread is bound to, if any. */
export function boundHqChat(
  runtime: OrcaRuntimeService,
  card: Pick<HqIntakeDraft, 'channel' | 'ts' | 'threadTs' | 'at'>
): HqSession | null {
  const binding = runtime.pulseRouter().binding({
    channel: card.channel,
    threadTs: card.threadTs ?? card.ts,
    linked: null,
    at: card.at
  })
  return binding ? hqChatSession(runtime, binding.chat) : null
}

type CardPlace = Pick<HqIntakeDraft, 'channel' | 'ts' | 'threadTs' | 'at' | 'links'>

/** What the card's thread, or the message of ours it links in the same place, is bound to. */
export function cardBinding(runtime: OrcaRuntimeService, card: CardPlace): RouterBinding | null {
  const linked = hqRouterLinkedMessage(card.links)
  return runtime.pulseRouter().binding({
    channel: card.channel,
    threadTs: card.threadTs ?? card.ts,
    linked: linked?.channel === card.channel ? linked : null,
    at: card.at
  })
}

/** Why (22.12): a Lead lives in HQ, outside every room, yet a thread it wrote in is exact proof of whose
 *  answer this is. The binding names the chat leading that work now; a chat of another room is no proof. */
export function hqChatOfBinding(
  runtime: OrcaRuntimeService,
  scope: HqRouterScope,
  binding: RouterBinding | null
): HqSession | null {
  return binding &&
    !scope.watchedLead &&
    runtime.pulseGetSession(binding.task)?.workspace === HQ_JOURNAL_ALL_ROOMS
    ? hqChatSession(runtime, binding.chat)
    : null
}

/** The HQ chat that likely leads the binding's work when no recorded successor is open: only for the
 *  owner's «Send», never by itself. */
export function guessedHqChat(
  runtime: OrcaRuntimeService,
  scope: HqRouterScope,
  binding: RouterBinding | null
): HqSession | null {
  if (
    !binding ||
    scope.watchedLead ||
    runtime.pulseGetSession(binding.task)?.workspace !== HQ_JOURNAL_ALL_ROOMS
  ) {
    return null
  }
  const guess = runtime.pulseRouter().guessedLead(binding.task)
  return guess ? hqChatSession(runtime, guess) : null
}

/** The binding's chat is closed and nothing continues it. One of this room or of HQ then holds no work, so
 *  the thread routes on as an unbound one; the check before a send must agree. */
export function hqBindingClosed(
  runtime: OrcaRuntimeService,
  scope: HqRouterScope,
  binding: RouterBinding | null
): boolean {
  return (
    !!binding &&
    hqClosedHere(runtime, scope, binding.chat) &&
    !guessedHqChat(runtime, scope, binding)
  )
}

/** Whether a room chat may take the message by what its thread is bound to. */
export function bindingAllows(
  runtime: OrcaRuntimeService,
  scope: HqRouterScope,
  card: CardPlace,
  target: string
): boolean {
  const binding = cardBinding(runtime, card)
  return (
    !binding ||
    hqBindingClosed(runtime, scope, binding) ||
    (binding.chat === target && runtime.pulseGetSession(binding.task)?.workspace === scope.room)
  )
}

/** A closed chat of this room or of HQ. */
export function hqClosedHere(
  runtime: OrcaRuntimeService,
  scope: HqRouterScope,
  id: string
): boolean {
  const session = runtime.pulseGetSession(id)
  return (
    !!session &&
    hqSessionClosed(session) &&
    (session.workspace === scope.room || session.workspace === HQ_JOURNAL_ALL_ROOMS)
  )
}

/** An open chat of the room holds one of these tasks, so an HQ chat does not take a message naming it. */
export function taskHeldInRoom(
  runtime: OrcaRuntimeService,
  scope: HqRouterScope,
  tasks: readonly string[],
  plans: ReadonlyMap<string, string>
): boolean {
  if (!tasks.length) {
    return false
  }
  const holders = runtime
    .pulseRouter()
    .roomSessions(scope.room, 0, { tasks: [...tasks], projects: [] })
    .filter(
      (session) =>
        hqRouterRefs(session.taskRef ?? '').tasks.some((task) => tasks.includes(task)) &&
        routerWorkSession(runtime, scope, session) &&
        !hqPlanLeadPassedOn(hqPlanLeadRefsOf(plans), session)
    )
  if (!holders.length) {
    return false
  }
  const done = hqDoneRowChatsOf(runtime.pulseChats().taskLocks(), plans, (id) =>
    runtime.pulseLiveSessionOf(id)
  )
  return holders.some((session) => !done.has(session.sessionId))
}

/** Whether this HQ chat may take a message by its thread; null when the thread does not lead to it. */
export function hqThreadTargetAllowed(
  runtime: OrcaRuntimeService,
  scope: HqRouterScope,
  card: CardPlace,
  target: string,
  tasks: readonly string[],
  plans: ReadonlyMap<string, string>,
  manual: boolean
): boolean | null {
  const binding = cardBinding(runtime, card)
  if (hqChatOfBinding(runtime, scope, binding)?.sessionId === target) {
    return manual || !taskHeldInRoom(runtime, scope, tasks, plans)
  }
  return manual && guessedHqChat(runtime, scope, binding)?.sessionId === target ? true : null
}

export function hqThreadRoute(chat: HqSession, why: string): HqRoute {
  return routeTo(
    {
      sessionId: chat.sessionId,
      title: `HQ · ${chat.sessionId.slice(0, 8)}`,
      project: chat.project,
      repoId: null,
      worktreeId: chat.worktreeId,
      role: null,
      leadId: null,
      taskRef: null,
      lastReport: null,
      waitsOnAuthor: [],
      lastActivityAt: chat.lastActivityAt
    },
    'thread',
    why,
    []
  )
}

/** Null when the scope has no HQ rule or the pick is a room chat the usual checks decide. */
export function hqTargetAllowed(
  runtime: OrcaRuntimeService,
  scope: HqRouterScope,
  card: Pick<HqIntakeDraft, 'channel' | 'ts' | 'threadTs' | 'at'>,
  target: string,
  manual: boolean
): boolean | null {
  if (!scope.hqTarget || (manual && !hqChatSession(runtime, target))) {
    return null
  }
  // Why (20.12): a rule naming HQ lets the owner pick any HQ chat; by itself only the bound one.
  return (
    !!hqChatSession(runtime, target) &&
    (manual || (!scope.placeProject && boundHqChat(runtime, card)?.sessionId === target))
  )
}

/** A rule names HQ: only the bound HQ chat or a new HQ chat, and the owner confirms the rest. */
export function hqTargetRoute(
  runtime: OrcaRuntimeService,
  draft: Pick<HqIntakeDraft, 'channel' | 'ts' | 'threadTs' | 'at' | 'newMark'>,
  scope: HqRouterScope
): HqRoute {
  // Why (20.12): a 🆕 is new work, so a bound HQ chat never takes it.
  const chat = scope.placeProject || draft.newMark ? null : boundHqChat(runtime, draft)
  const route = chat
    ? hqThreadRoute(chat, 'A rule sends this place to HQ and this thread is bound to this HQ chat')
    : // Router A T4c (owner 21.12): an HQ rule starts the HQ chat itself, never asks the owner first.
      hqUnassigned(
        scope.placeProject
          ? 'Two rules name this place, HQ and a project — the HQ chat sorts it out'
          : 'A rule sends this place to HQ — a new HQ chat takes it'
      )
  return { ...route, hqTarget: true, scope: scope.key }
}
