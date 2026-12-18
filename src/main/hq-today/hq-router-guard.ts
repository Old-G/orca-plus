import type { HqIntake } from '../../shared/hq-slack-intake'
import { hqRouterTrailLines } from '../../shared/hq-router-fallback'
import { hqRouterDmContextForwardLines } from '../../shared/hq-router-dm-context'
import { hqRouterLinkedMessage, hqRouterRefs } from '../../shared/hq-router-refs'
import { hqLoopQuestion } from '../../shared/hq-open-loop-text'
import { HQ_JOURNAL_ALL_ROOMS } from '../../shared/hq-journal'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  hqPlanLeadPassedOn,
  hqPlanLeadRefsOf,
  hqReadPlanTexts
} from '../hq-journal/hq-lead-plan-line'
import { routerWorkSession } from './hq-router-chats'
import { scopedSession, scopedProject, type HqRouterScope } from './hq-router-scope'
import { readHqRouterScope } from './hq-router-source'
import { hqProjectLeads, taskProjects } from './hq-router-work'

/** Old card hints can outlive the projects, reports and DMs they were derived from. */
export function manualRouterPrompt(prompt: string, card: HqIntake): string {
  const trail = hqRouterTrailLines(card).join('\n')
  const dm = hqRouterDmContextForwardLines(card.route?.dmContext).join('\n')
  const remove = (text: string, part: string) => {
    const index = part ? text.lastIndexOf(`\n${part}\n`) : -1
    return index < 0 ? text : text.slice(0, index) + text.slice(index + part.length + 1)
  }
  return remove(remove(prompt, dm), trail)
}

export function chatsStillScoped(
  runtime: OrcaRuntimeService,
  scope: HqRouterScope,
  chats: readonly { sessionId: string; project: string | null }[]
): boolean {
  return chats.every((chat) => {
    const session = runtime.pulseGetSession(chat.sessionId)
    return (
      session &&
      session.project === chat.project &&
      scopedSession(scope, session) &&
      !runtime.pulseRouter().serviceChat(chat.sessionId)
    )
  })
}

export function routerTargetAllowed(
  runtime: OrcaRuntimeService,
  scope: HqRouterScope,
  card: HqIntake,
  target: string,
  plans: ReadonlyMap<string, string>,
  manual = false
): boolean {
  const session = runtime.pulseGetSession(target)
  if (!session || hqPlanLeadPassedOn(hqPlanLeadRefsOf(plans), session)) {
    return false
  }
  const saved = card.route
  if (
    saved?.scope &&
    saved.target === target &&
    ((saved.worktreeId && saved.worktreeId !== session.worktreeId) ||
      (session.workspace === scope.room && saved.project && saved.project !== session.project))
  ) {
    return false
  }
  const { tasks, projects } = taskProjects(
    card,
    runtime.pulseRouter().roomWaitings(scope, card.authorSlackId, Date.now())
  )
  if (session.workspace === HQ_JOURNAL_ALL_ROOMS) {
    return (
      manual &&
      !scope.watchedLead &&
      projects.length === 1 &&
      hqProjectLeads(runtime, projects[0], plans).some((c) => c.sessionId === target)
    )
  }
  if (!routerWorkSession(runtime, scope, session)) {
    return false
  }
  if (manual) {
    return true
  }
  if (
    tasks.length > 1 ||
    projects.length > 1 ||
    (projects.length === 1 && session.project?.toLowerCase() !== projects[0]) ||
    (scope.placeProject && session.project?.toLowerCase() !== scope.placeProject)
  ) {
    return false
  }
  if (tasks.length && !hqRouterRefs(session.taskRef ?? '').tasks.includes(tasks[0])) {
    return false
  }
  const router = runtime.pulseRouter()
  const linked = hqRouterLinkedMessage(card.links)
  const binding = router.binding({
    channel: card.channel,
    threadTs: card.threadTs ?? card.ts,
    linked: linked?.channel === card.channel ? linked : null,
    at: card.at
  })
  return (
    !binding ||
    (binding.chat === target && runtime.pulseGetSession(binding.task)?.workspace === scope.room)
  )
}

type Check = 'restore' | 'continue' | 'send' | 'manual' | 'start'
export async function hqRouterAllowed(
  runtime: OrcaRuntimeService,
  path: () => string | null | undefined,
  card: HqIntake,
  check: Check,
  target?: string,
  repo?: string | null
): Promise<boolean> {
  try {
    const hqPath = path()
    const route = card.route
    if (
      !hqPath ||
      (!route?.scope && check !== 'manual') ||
      (check === 'start' && (route?.askFirst || route?.manual))
    ) {
      return false
    }
    const scope = await readHqRouterScope(runtime, hqPath, card)
    if (!scope || (route?.scope && scope.key !== route.scope) || path() !== hqPath) {
      return false
    }
    if (
      (check === 'send' || check === 'start') &&
      !card.newMark &&
      hqLoopQuestion(card.text) === 'own'
    ) {
      return false
    }
    if (check === 'start') {
      return !scope.watchedLead && (!repo || scopedProject(scope, card.project, repo))
    }
    const plans = await hqReadPlanTexts(hqPath)
    if (path() !== hqPath) {
      return false
    }
    const allowed = (id: string) => routerTargetAllowed(runtime, scope, card, id, plans, true)
    if (check === 'restore') {
      return (
        !!route &&
        (route.target === 'new' || allowed(route.target)) &&
        route.alternatives.every((other) => allowed(other.sessionId)) &&
        (!route.anchor?.target || allowed(route.anchor.target))
      )
    }
    if (!target || !routerTargetAllowed(runtime, scope, card, target, plans, check === 'manual')) {
      return false
    }
    if (check === 'manual') {
      return true
    }
    return (
      (!card.sent || allowed(card.sent.chat)) && (card.notMine ?? []).every((r) => allowed(r.chat))
    )
  } catch {
    return false
  }
}
