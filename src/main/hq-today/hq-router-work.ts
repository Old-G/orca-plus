import { hqUnassigned } from './hq-router-triage'
import { HQ_JOURNAL_ALL_ROOMS } from '../../shared/hq-journal'
import { hqSessionClosed } from '../../shared/hq-sessions'
import { hqPlanRowDone } from '../../shared/hq-plan-rows'
import { parseHqWorkPlan } from '../../shared/hq-work-plan'
import { hqWordsToSend } from '../../shared/hq-meeting-summary'
import type { HqProjectPage } from '../../shared/hq-project-pages'
import {
  HQ_ROUTER_FRESH_LEAD_MS,
  hqRouterRefMatches,
  hqRouterRefs,
  hqRouteAlternative,
  routeTo,
  type HqRoute,
  type HqRouterChat
} from '../../shared/hq-router'
import type { HqRouterScope } from './hq-router-scope'
import { hqIntakeNamedProject, type HqIntakeDraft } from './hq-slack-intake-suggest'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hqPlanHeadLeadRefs } from '../hq-journal/hq-lead-plan-line'

export type RouterWaitings = ReturnType<
  ReturnType<OrcaRuntimeService['pulseRouter']>['roomWaitings']
>

export function hqRouterReview(why: string, choices: readonly HqRouterChat[] = []): HqRoute {
  return {
    target: 'new',
    targetTitle: null,
    repoId: null,
    project: null,
    how: 'none',
    level: 'new',
    why,
    manual: true,
    askFirst: true,
    auto: false,
    alternatives: choices.slice(0, 2).map(hqRouteAlternative),
    confidence: null,
    model: null
  }
}

type Request = Pick<HqIntakeDraft, 'text' | 'links' | 'ownerTasks'>
export function taskProjects(
  draft: Request,
  waitings: RouterWaitings
): { tasks: string[]; projects: string[] } {
  const tasks = hqRouterRefs([hqWordsToSend(draft), ...draft.links].join('\n')).tasks
  const projects = [
    ...new Set(
      waitings
        .filter((w) => w.tasks.some((t) => tasks.includes(t)))
        .map((w) => w.project.toLowerCase())
    )
  ]
  return { tasks, projects }
}

// An active project plan can attest to an HQ Lead. Its reports stay outside the room.
export function hqProjectLeads(
  runtime: OrcaRuntimeService,
  project: string,
  plans: ReadonlyMap<string, string>,
  now = Date.now()
): HqRouterChat[] {
  const leads = new Map<string, HqRouterChat>()
  for (const [file, text] of plans) {
    if (!text.toLowerCase().includes(project.toLowerCase())) {
      continue
    }
    const refs = hqPlanHeadLeadRefs(file, text)
    const plan = parseHqWorkPlan(file, text)
    const id = plan?.leadSessionRef
    if (
      !plan ||
      !id ||
      id.length === 8 ||
      plan.closed ||
      plan.leadPaused ||
      refs.length !== 1 ||
      !refs[0].current.includes(id) ||
      !plan.rows.some((row) => !hqPlanRowDone(row.status))
    ) {
      continue
    }
    if (plan.rows.some((row) => row.project.toLowerCase() !== project)) {
      continue
    }
    const session = runtime.pulseGetSession(id)
    if (
      !session ||
      session.workspace !== HQ_JOURNAL_ALL_ROOMS ||
      hqSessionClosed(session) ||
      session.lastActivityAt < now - HQ_ROUTER_FRESH_LEAD_MS ||
      session.lastActivityAt > now ||
      session.address !== plan.leadAddress ||
      runtime.pulseRouter().serviceChat(id) ||
      runtime.pulseRouter().liveChat(id) !== id
    ) {
      continue
    }
    leads.set(id, {
      sessionId: id,
      title: `${project} Lead · ${id.slice(0, 8)}`,
      project,
      repoId: null,
      worktreeId: session.worktreeId,
      role: 'lead',
      leadId: null,
      taskRef: null,
      lastReport: null,
      waitsOnAuthor: [],
      lastActivityAt: session.lastActivityAt
    })
  }
  return [...leads.values()]
}

export function hqRouterWork(
  draft: Request,
  scope: HqRouterScope,
  waitings: RouterWaitings,
  chats: readonly HqRouterChat[],
  pages: readonly HqProjectPage[],
  leads: (project: string) => HqRouterChat[],
  bound: readonly string[],
  observe?: (chats: readonly HqRouterChat[]) => void
): HqRoute | null {
  const { tasks, projects } = taskProjects(draft, waitings)
  if (!tasks.length && !scope.watchedLead) {
    return null
  }
  const assigned = chats.filter(
    (c) =>
      !c.finished &&
      c.state !== 'closed' &&
      c.taskRef &&
      hqRouterRefs(c.taskRef).tasks.some((t) => tasks.includes(t))
  )
  const refs = tasks.join(', ')
  const watch = scope.watchedLead ? chats.find((c) => c.sessionId === scope.watchedLead) : null
  observe?.(watch ? [...assigned, watch] : assigned)
  if (tasks.length > 1 || projects.length > 1 || (scope.watchedLead && !watch)) {
    return hqRouterReview(
      `Check the work for ${refs || 'this thread'} before choosing a chat`,
      // Why all of them (25.12): the notes of a call name five tasks; the chat of one is not their address.
      assigned.filter((c) => {
        const own = hqRouterRefs(c.taskRef ?? '').tasks
        return tasks.every((task) => own.includes(task))
      })
    )
  }
  const project = projects[0]
  const conflict = (id: string) =>
    bound.some((other) => other !== id) || (!!scope.watchedLead && id !== scope.watchedLead)
  if (!project) {
    if (!watch && !assigned.length && !bound.length) {
      return hqUnassigned(`No active assignment for ${refs}`)
    }
    if (watch && !tasks.length && !conflict(watch.sessionId)) {
      return routeTo(watch, 'thread', 'This thread is linked to this work', [watch], {
        askFirst: true
      })
    }
    if (
      assigned.length !== 1 ||
      hqRouterRefs(hqWordsToSend(draft)).mrs.length > 0 ||
      hqRouterRefs(hqWordsToSend(draft)).branches.length > 0 ||
      conflict(assigned[0].sessionId) ||
      (scope.placeProject && assigned[0].project?.toLowerCase() !== scope.placeProject)
    ) {
      return hqRouterReview(`Check which work owns ${refs}`, assigned)
    }
    return routeTo(assigned[0], 'ref', `${refs} is assigned to this chat`, [], {
      autoClass: 'single-ref'
    })
  }
  const page = pages.find((p) => p.slug.toLowerCase() === project)
  const linked = hqIntakeNamedProject(
    draft,
    pages.filter((p) => p !== page)
  )
  const why = `Open questions link ${refs} to ${project}${linked ? `. The message also names ${linked.slug}` : ''}`
  const same = chats.filter(
    (c) => c.project?.toLowerCase() === project && !c.finished && c.state !== 'closed'
  )
  const confirmed = scope.watchedLead ? [] : leads(project)
  const candidates = assigned.length
    ? assigned
    : confirmed.length
      ? confirmed
      : same.filter((c) => c.role === 'lead')
  observe?.(candidates)
  if (
    (!candidates.length ||
      (!assigned.length && !confirmed.length && !scope.watchedLead && !linked)) &&
    !bound.length &&
    (!scope.placeProject || scope.placeProject === project)
  ) {
    return hqUnassigned(`${refs} has no assigned worker`)
  }
  const [choice] = candidates
  if (
    candidates.length === 1 &&
    choice.project?.toLowerCase() === project &&
    !conflict(choice.sessionId) &&
    (!scope.placeProject || scope.placeProject === project)
  ) {
    return routeTo(choice, 'ref', why, [], { askFirst: true })
  }
  return {
    ...hqRouterReview(`${why}. Confirm the chat`, candidates),
    project,
    repoId: page?.repoId ?? null
  }
}

/** The open chats of the work the answer itself names, first among the other choices on the card. */
export function withNamedWork(
  route: HqRoute,
  draft: Request,
  chats: readonly HqRouterChat[]
): HqRoute {
  const open = chats.filter(
    (c) => !c.finished && c.state !== 'closed' && c.sessionId !== route.target
  )
  const words = [hqWordsToSend(draft), ...draft.links].join('\n')
  const named = hqRouterRefMatches(words, open, true).map(({ chat }) => hqRouteAlternative(chat))
  const others = route.alternatives.filter(
    (other) => !named.some(({ sessionId }) => sessionId === other.sessionId)
  )
  return { ...route, alternatives: [...named, ...others].slice(0, 2) }
}
