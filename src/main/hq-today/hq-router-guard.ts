/* eslint-disable max-lines -- Why: the router mode adds a few lines to a file at the limit; split it when it next grows */
import { holdIntake } from './hq-incoming-hold'
import { hqRouterMaySend } from './hq-router-mode'
import { hqSessionClosed } from '../../shared/hq-sessions'
import {
  hqIntakeHasNoSlackMessage,
  hqIntakePrompt,
  type HqIntake,
  type HqIntakeSelection
} from '../../shared/hq-slack-intake'
import { HQ_ANCHOR_OUTSIDE } from '../../shared/hq-router-anchor'
import { hqRouterRefs } from '../../shared/hq-router-refs'
import { hqTriageCandidate } from './hq-router-triage'
import { hqLoopQuestion } from '../../shared/hq-open-loop-text'
import { HQ_JOURNAL_ALL_ROOMS } from '../../shared/hq-journal'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  hqPlanLeadPassedOn,
  hqPlanLeadRefsOf,
  hqReadPlanTexts
} from '../hq-journal/hq-lead-plan-line'
import { routerWorkSession } from './hq-router-chats'
import {
  scopedSession,
  scopedProject,
  type ConfirmedDestination,
  type HqRouterScope
} from './hq-router-scope'
import { readHqRouterScope } from './hq-router-source'
import { threadAddress } from './hq-router-thread-address'
import { hqProjectLeads, taskProjects } from './hq-router-work'
import { bindingAllows, hqTargetAllowed, hqThreadTargetAllowed } from './hq-router-hq-chat'

export { manualRouterPrompt } from './hq-router-manual-prompt'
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
  const hqVerdict = hqTargetAllowed(runtime, scope, card, target, manual)
  if (hqVerdict !== null) {
    return hqVerdict
  }
  if (session.workspace === HQ_JOURNAL_ALL_ROOMS) {
    return (
      hqThreadTargetAllowed(runtime, scope, card, target, tasks, plans, manual) ??
      (manual &&
        !scope.watchedLead &&
        ((projects.length === 1 &&
          hqProjectLeads(runtime, projects[0], plans).some((c) => c.sessionId === target)) ||
          threadAddress(runtime, scope, card, plans)?.session.sessionId === target))
    )
  }
  if (!routerWorkSession(runtime, scope, session)) {
    return manual && threadAddress(runtime, scope, card, plans)?.session.sessionId === target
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
  return bindingAllows(runtime, scope, card, target)
}

/** Router A T7 (owner 21.12): the owner's own pick on a card is any open chat, whatever its room or role. */
export function ownerPickedChatOpen(
  runtime: OrcaRuntimeService,
  target: string,
  plans: ReadonlyMap<string, string>
): boolean {
  const session = runtime.pulseGetSession(target)
  return (
    !!session &&
    !hqSessionClosed(session) &&
    !runtime.pulseRouter().serviceChat(target) &&
    !hqPlanLeadPassedOn(hqPlanLeadRefsOf(plans), session)
  )
}

export function guardedIntake(card: HqIntake): boolean {
  return card.channel === 'clickup' || !hqIntakeHasNoSlackMessage(card)
}

/** Only the owner's selected message and note go to a newly chosen HQ chat. `card`: its thread read, when
 *  he sent no text of his own. */
export function manualHqPrompt(card: HqIntake, chosen: HqIntakeSelection): string {
  const minimal = {
    ...card,
    text: chosen.text ?? card.text,
    wholeThread: chosen.text === undefined && card.wholeThread,
    // Why: tasks read from the saved words must not stand beside newer ones.
    ownerTasks:
      chosen.text === undefined || chosen.text === card.text ? card.ownerTasks : undefined,
    files: [],
    links: [],
    source: undefined,
    route: undefined,
    notMine: undefined,
    sent: undefined
  }
  return hqIntakePrompt(minimal, { projectName: null, note: chosen.note ?? '' })
}

export function routerStartAllowed(
  scope: HqRouterScope,
  card: HqIntake,
  repo: string | null | undefined,
  manual: boolean
): boolean {
  if (scope.watchedLead || (scope.hqTarget && !manual)) {
    return false
  }
  if (!repo) {
    return manual && repo === null
  }
  if (manual) {
    return scopedProject(scope, null, repo)
  }
  const project = card.route?.project ?? card.project
  return (
    !!project &&
    scopedProject(scope, project, repo) &&
    (!card.route?.repoId || card.route.repoId === repo) &&
    (!card.repoId || card.repoId === repo) &&
    (!card.project || card.project.toLowerCase() === project.toLowerCase()) &&
    (!scope.placeProject || scope.placeProject === project.toLowerCase()) &&
    scope.projectOfRepo.get(repo)?.toLowerCase() === project.toLowerCase()
  )
}

type Check = 'triage' | 'restore' | 'continue' | 'send' | 'manual' | 'start' | 'manual-start'
export type RouterAdmission = {
  source: HqRouterScope
  scope: string
  room: string
  current: () => boolean
}

export function routerAdmission(
  scope: HqRouterScope,
  allowed: () => boolean
): RouterAdmission | null {
  const current = () => {
    try {
      return (scope.currentSource?.() ?? true) && allowed()
    } catch {
      return false
    }
  }
  return allowed() ? { source: scope, scope: scope.key, room: scope.room, current } : null
}

export function requireCurrentRoute(admission: RouterAdmission, current?: () => boolean): void {
  if (!admission.current() || (current && !current())) {
    throw new Error('Intake source or destination changed')
  }
}

/** A check that is the router's own step also asks the router mode, now and at every later look. */
export async function hqRouterAdmission(
  ...args: Parameters<typeof admit>
): Promise<RouterAdmission | null> {
  const [, , card, check] = args
  if (check !== 'send' && check !== 'start' && check !== 'triage') {
    return admit(...args)
  }
  const admission = hqRouterMaySend(card) ? await admit(...args) : null
  return admission && hqRouterMaySend(card)
    ? { ...admission, current: () => hqRouterMaySend(card) && admission.current() }
    : null
}

async function admit(
  runtime: OrcaRuntimeService,
  path: () => string | null | undefined,
  card: HqIntake,
  check: Check,
  target?: string,
  repo?: string | null,
  ownerPicked = false
): Promise<RouterAdmission | null> {
  try {
    const hqPath = path()
    const route = card.route
    const manual = check === 'manual' || check === 'manual-start'
    if (holdIntake(card) && !manual && check !== 'restore') {
      return null
    }
    const saved = route?.scope ?? card.sourceScope
    if (
      !hqPath ||
      (card.channel === 'clickup' && !saved && !card.sourceAccount) ||
      (!route?.scope && !manual && !(check === 'continue' && card.sourceScope)) ||
      (card.waitingReview && !manual) ||
      (check === 'start' && (route?.askFirst || route?.manual))
    ) {
      return null
    }
    const room =
      target && ownerPicked && !saved && check === 'manual'
        ? runtime.pulseGetSession(target)?.workspace
        : null
    let confirmed: ConfirmedDestination | undefined = room
      ? { room }
      : ownerPicked && !saved && check === 'manual-start' && repo
        ? { repo }
        : undefined
    const ownerPick = ownerPicked && manual
    const fresh = check === 'triage' || check === 'start' || check === 'manual-start'
    let scope = await readHqRouterScope(runtime, hqPath, card, confirmed, fresh, ownerPick)
    // Router A T7: a chat from a room the card has no place in still takes the owner's pick.
    if (!scope && room) {
      confirmed = undefined
      scope = await readHqRouterScope(runtime, hqPath, card, confirmed, fresh, ownerPick)
    }
    if (
      !scope ||
      (route?.scope && scope.key !== route.scope) ||
      (card.sourceScope && card.sourceScope !== scope.key) ||
      path() !== hqPath
    ) {
      return null
    }
    if (check === 'triage') {
      return routerAdmission(
        scope,
        () =>
          path() === hqPath &&
          !target &&
          repo === null &&
          !scope.watchedLead &&
          scope.dmHistory &&
          card.route?.scope === scope.key &&
          hqTriageCandidate(card)
      )
    }
    if (
      (check === 'send' || check === 'start') &&
      !card.newMark &&
      hqLoopQuestion(card.text) === 'own'
    ) {
      return null
    }
    if (check === 'start' || check === 'manual-start') {
      return routerAdmission(
        scope,
        () => path() === hqPath && routerStartAllowed(scope, card, repo, manual)
      )
    }
    const plans = await hqReadPlanTexts(hqPath)
    const live = await readHqRouterScope(
      runtime,
      hqPath,
      card,
      confirmed,
      check === 'send' || check === 'manual',
      ownerPick
    )
    if (!live || live.key !== scope.key) {
      return null
    }
    const allowed = (id: string) => routerTargetAllowed(runtime, live, card, id, plans, true)
    return routerAdmission(live, () => {
      if (path() !== hqPath) {
        return false
      }
      if (check === 'restore') {
        return (
          !!route &&
          (route.target === 'new' || allowed(route.target)) &&
          route.alternatives.every((other) => allowed(other.sessionId)) &&
          (!route.anchor?.target ||
            route.anchor.target === HQ_ANCHOR_OUTSIDE ||
            allowed(route.anchor.target))
        )
      }
      if (target && ownerPick && check === 'manual') {
        if (ownerPickedChatOpen(runtime, target, plans)) {
          return true
        }
        // Why still closed after it is reopened: its row opens only when its first turn ends.
        const address = threadAddress(runtime, live, card, plans)
        return !!address?.reopen && address.session.sessionId === target
      }
      if (!target || !routerTargetAllowed(runtime, live, card, target, plans, manual)) {
        return false
      }
      return (
        manual ||
        ((!card.sent || allowed(card.sent.chat)) &&
          (card.notMine ?? []).every((r) => allowed(r.chat)))
      )
    })
  } catch {
    return null
  }
}

export async function hqRouterAllowed(
  ...args: Parameters<typeof hqRouterAdmission>
): Promise<boolean> {
  return !!(await hqRouterAdmission(...args))
}
