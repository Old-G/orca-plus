// Whose lead a chat is, by the plans in HQ: which open plans name it, and which project they lead.
import { HQ_JOURNAL_ALL_ROOMS, type HqSession } from '../../shared/hq-journal'
import { hqPlanRowDone } from '../../shared/hq-plan-rows'
import { leadsProjectAs, planLeadProject, recordedLeadProject } from '../../shared/hq-project-leads'
import { hqSessionClosed } from '../../shared/hq-sessions'
import { parseHqWorkPlan } from '../../shared/hq-work-plan'
import { hqPlanLeadRefsOf, hqReadPlanTexts } from '../hq-journal/hq-lead-plan-line'
import { hqDoneRowChatsOf } from '../hq-sessions/hq-done-rows'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { readBoardLabels } from './hq-board-labels'
import { routerRepo } from './hq-router-scope'

export type LedProject = { repoId: string; project: string | null; room: string }

export async function projectLeadPlans(
  runtime: OrcaRuntimeService,
  hqPath: string,
  target: LedProject
) {
  const pulse = runtime.pulseChats()
  const plans = await hqReadPlanTexts(hqPath)
  const board = await readBoardLabels(hqPath, null)
  const resolved = new Map<string, string>()
  const resolve = (word: string) => {
    if (!resolved.has(word)) {
      const previous = word.includes('/') ? null : runtime.pulseGetSession(word)
      const current =
        previous?.workspace === target.room && routerRepo(previous.worktreeId) === target.repoId
          ? pulse.deliverySession(word)
          : null
      resolved.set(word, current ?? word)
    }
    return resolved.get(word) ?? word
  }
  // The successors that only recent activity tells apart: two chats continue one lead.
  const guessed = new Set<string>()
  const heirs = new Map<string, string>()
  const heirOf = (id: string) => {
    const known = heirs.get(id)
    if (known) {
      return known
    }
    const live = runtime.pulseRouter().liveChat(id)
    const from = live === id ? null : runtime.pulseGetSession(live)?.parentSessionId
    if (live !== id && [id, from].some((chat) => chat && pulse.deliverySession(chat) === null)) {
      guessed.add(live)
    }
    heirs.set(id, live)
    return live
  }
  // Why open plans only: a finished plan's lead takes nothing, and each look-up walks the chat's journal.
  const resolveCurrent = (word: string) => {
    const id = word.includes('/') ? null : (runtime.pulseRouter().chatByShortId(word) ?? word)
    return id && runtime.pulseGetSession(id)?.workspace === HQ_JOURNAL_ALL_ROOMS
      ? heirOf(id)
      : resolve(word)
  }
  const openPlans = new Map<string, boolean>()
  const isOpen = (file: string) => {
    let open = openPlans.get(file)
    if (open === undefined) {
      const plan = parseHqWorkPlan(file, plans.get(file) ?? '')
      open =
        !!plan &&
        !plan.closed &&
        !plan.leadPaused &&
        (!plan.rows.length || plan.rows.some((row) => !hqPlanRowDone(row.status)))
      openPlans.set(file, open)
    }
    return open
  }
  const refs = hqPlanLeadRefsOf(plans).map((ref) => ({
    ...ref,
    current: ref.current.map(ref.openRows || isOpen(ref.file) ? resolveCurrent : resolve),
    was: ref.was.map(resolve)
  }))
  const finished = hqDoneRowChatsOf(pulse.taskLocks(), plans, (id) =>
    runtime.pulseLiveSessionOf(id)
  )
  type LeadPlans = { state: 'active' | 'finished' | null; open: string[] }
  const planStates = new Map<string, LeadPlans>()
  const leadPlans = (id: string): LeadPlans => {
    let known = planStates.get(id)
    if (!known) {
      const address = runtime.pulseGetSession(id)?.address
      const records = refs.filter((ref) =>
        ref.current.some((word) => word === id || word === id.slice(0, 8) || word === address)
      )
      const open = records.filter((ref) => isOpen(ref.file))
      known = {
        state: open.length ? 'active' : records.length ? 'finished' : null,
        open: open.map((ref) => ref.file)
      }
      planStates.set(id, known)
    }
    return known
  }
  const leadsProject = (id: string) => {
    const role = pulse.roleOf(id)
    const plan = leadPlans(id).state
    return plan !== 'finished' && (role ? role === 'lead' : plan === 'active')
  }
  // Why any age (22.12): a lead whose plan has open rows leads the project however long it waits on people.
  const leadsFromHq = (session: HqSession) => {
    const { state, open } = leadPlans(session.sessionId)
    if (state !== 'active' || hqSessionClosed(session) || !target.project) {
      return null
    }
    const plan = planLeadProject(board, open, target.room)
    if (plan === null) {
      return null
    }
    const project = recordedLeadProject((slug) => slug, { plan, session: session.project })
    return leadsProjectAs(project, target.project, board?.parents)
  }
  return { refs, finished, leadsProject, leadsFromHq, isGuess: (id: string) => guessed.has(id) }
}
