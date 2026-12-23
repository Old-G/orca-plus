import { HQ_JOURNAL_ALL_ROOMS, type HqSession } from '../../shared/hq-journal'
import { hqPlanRowDone } from '../../shared/hq-plan-rows'
import { leadsProjectAs, planLeadProject, recordedLeadProject } from '../../shared/hq-project-leads'
import { hqSessionClosed } from '../../shared/hq-sessions'
import { parseHqWorkPlan } from '../../shared/hq-work-plan'
import { getRepoMainWorktreeId } from '../../shared/worktree/id'
import { hqJournalRoom } from '../hq-journal/hq-journal-adapters'
import { hqPlaceOf } from '../hq-journal/hq-journal-rooms'
import type { HqJournalService } from '../hq-journal/hq-journal-service'
import {
  hqPlanLeadPassedOn,
  hqPlanLeadRefsOf,
  hqReadPlanTexts
} from '../hq-journal/hq-lead-plan-line'
import { hqDoneRowChatsOf } from '../hq-sessions/hq-done-rows'
import { hqChatSessionOf } from '../hq-sessions/hq-session-live'
import { readBoardLabels } from './hq-board-labels'
import { initialize, openingKey, pendingOpening } from './hq-project-first-turn'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  launchHqBackgroundChat,
  limitHqChatToAuto,
  type HqBackgroundChatLaunch
} from './hq-background-chat'
import {
  eligibleProjectLead,
  openInProject,
  projectLeadPrompt,
  teamReport,
  withProjectLead
} from './hq-project-lead'
import { closeUnusedRouterChat } from './hq-router-unused-chat'
import { routerRepo } from './hq-router-scope'
import { HqRouterStopError } from './hq-router-start-result'

type Project = { repoId: string; project: string | null; room: string }
type Chat = Extract<HqBackgroundChatLaunch, { ok: true }>

export function canReceiveProjectIntake(sessionId: string): boolean {
  try {
    const record = getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)
    return (
      record?.sessionId === sessionId &&
      record.permissionMode === 'auto' &&
      !!record.lease.runtimeFence &&
      !record.lease.unreconciled
    )
  } catch {
    return false
  }
}

export async function projectChats(runtime: OrcaRuntimeService, store: Store, target: Project) {
  const path = store.getSettings().hqPath
  const repo = store.getRepo(target.repoId)
  if (!repo || repo.connectionId || !path) {
    throw new HqRouterStopError('no-workspace', 'This project needs a local workspace and HQ.')
  }
  const worktreeId = getRepoMainWorktreeId(repo)
  const plans = await hqReadPlanTexts(path)
  const board = await readBoardLabels(path, null)
  const pulse = runtime.pulseChats()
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
  // Why open plans only: a finished plan's lead takes nothing, and each look-up walks the chat's journal.
  const resolveCurrent = (word: string) => {
    const known = word.includes('/') ? null : runtime.pulseGetSession(word)
    return known?.workspace === HQ_JOURNAL_ALL_ROOMS
      ? runtime.pulseRouter().liveChat(word)
      : resolve(word)
  }
  const refs = hqPlanLeadRefsOf(plans).map((ref) => ({
    ...ref,
    current: ref.current.map(ref.openRows ? resolveCurrent : resolve),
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
      const open = records.filter((ref) => {
        const plan = parseHqWorkPlan(ref.file, plans.get(ref.file) ?? '')
        return (
          plan &&
          !plan.closed &&
          !plan.leadPaused &&
          (!plan.rows.length || plan.rows.some((row) => !hqPlanRowDone(row.status)))
        )
      })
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
  const current = () => {
    const live = store.getRepo(target.repoId)
    if (
      !live ||
      live.connectionId ||
      getRepoMainWorktreeId(live) !== worktreeId ||
      path !== store.getSettings().hqPath
    ) {
      throw new HqRouterStopError('changed', 'The project changed.')
    }
  }
  const find = (parent?: string): Chat | null => {
    current()
    const pending = pendingOpening(openingKey(target.repoId))
    if (pending && (!parent || pending.chat.sessionId === parent)) {
      throw new HqRouterStopError(
        'lead-unconfirmed',
        'The project lead is awaiting confirmation. Check it with Start lead.'
      )
    }
    const tabs = store.getWorkspaceSession().unifiedTabs
    if (!tabs) {
      throw new HqRouterStopError('tabs-unavailable', 'Open tabs are unavailable.')
    }
    const leads = new Map<string, Chat>()
    const partLeads = new Map<string, Chat>()
    const router = runtime.pulseRouter()
    for (const [tree, list] of Object.entries(tabs)) {
      const own = routerRepo(tree) === target.repoId
      // A named parent is looked for only where the card's own chats open.
      if (!own && parent) {
        continue
      }
      for (const tab of list) {
        if (tab.contentType && tab.contentType !== 'agent-session') {
          continue
        }
        const id = (tab.contentType === 'agent-session' && tab.entityId) || hqChatSessionOf(tab.id)
        if (!id || (parent && id !== parent)) {
          continue
        }
        if (!parent && !leadsProject(id)) {
          continue
        }
        const session = runtime.pulseGetSession(id)
        const fromHq =
          !own && session?.workspace === HQ_JOURNAL_ALL_ROOMS ? leadsFromHq(session) : null
        if (!own && !fromHq) {
          continue
        }
        if (!session) {
          throw new HqRouterStopError('lead-opening', 'The project lead is still opening.')
        }
        // Why a named parent only has to be open here (owner 22.12): the Board heads a card with any chat
        // that has chats under it, and «+ chat» on that card must open one. Who leads the project matters
        // only when a lead is picked unasked.
        const fits = parent
          ? openInProject(session, target)
          : (fromHq || eligibleProjectLead(session, target, Date.now())) &&
            !finished.has(id) &&
            !hqPlanLeadPassedOn(refs, session) &&
            !router.serviceChat(id) &&
            router.liveChat(id) === id
        if (session.worktreeId === tree && fits) {
          const found = fromHq === 'part' ? partLeads : leads
          found.set(id, { ok: true, sessionId: id, worktreeId: tree, tabId: tab.id })
        }
      }
    }
    // Why its own first: a part's lead stands in only while nobody leads the whole project.
    const fitting = leads.size ? leads : partLeads
    if (fitting.size > 1) {
      throw new HqRouterStopError('several-leads', 'Choose one of the open project leads.')
    }
    return fitting.values().next().value ?? null
  }
  const discard = async (chat: { sessionId: string; tabId?: string }) => {
    await closeUnusedRouterChat(runtime, store, worktreeId, chat.sessionId, chat.tabId).catch(
      (error: unknown) => console.warn('[hq-router] Unused chat kept', error)
    )
  }
  const launch = async (
    agent: 'claude' | 'codex' = 'claude',
    parentSessionId?: string
  ): Promise<Chat> => {
    current()
    const role = parentSessionId ? 'worker' : 'lead'
    const result = await launchHqBackgroundChat(
      runtime,
      { kind: 'existing', worktreeId },
      { agent, role }
    )
    if (!result.ok) {
      throw new HqRouterStopError(result.opened ? 'launch-elsewhere' : 'launch', result.error)
    }
    try {
      const { sessionId } = result
      if (
        result.worktreeId !== worktreeId ||
        pulse.roleOf(sessionId) !== role ||
        !(await limitHqChatToAuto(sessionId, 'hq-project'))
      ) {
        throw new HqRouterStopError('permission', 'Could not prepare the project chat.')
      }
      current()
      if (
        parentSessionId &&
        (!find(parentSessionId) ||
          !pulse.link({ sessionId, parentSessionId, via: 'launch', at: Date.now() }))
      ) {
        throw new Error('The project lead is no longer available.')
      }
      // Make the role discoverable before the first turn writes its journal record.
      if (!runtime.pulseGetSession(sessionId)) {
        runtime.pulseNoteSessions([
          {
            sessionId,
            worktreeId,
            agent,
            workspace: target.room,
            project: target.project,
            address: null,
            state: 'waiting',
            contextPct: null,
            taskRef: null,
            parentSessionId: null,
            at: Date.now()
          }
        ])
      }
      return result
    } catch (error) {
      pulse.clearRole(result.sessionId)
      await discard(result)
      throw error
    }
  }
  return { find, launch, discard, name: target.project ?? repo.displayName }
}

export async function startProjectLead(
  runtime: OrcaRuntimeService,
  store: Store,
  journal: HqJournalService,
  ref: unknown
): Promise<HqBackgroundChatLaunch> {
  if (!ref || typeof ref !== 'object') {
    return { ok: false, error: 'Choose a project.' }
  }
  const { repoId, agent = 'claude', parentSessionId } = ref as Record<string, unknown>
  if (
    typeof repoId !== 'string' ||
    !repoId ||
    (agent !== 'claude' && agent !== 'codex') ||
    (parentSessionId !== undefined && (typeof parentSessionId !== 'string' || !parentSessionId))
  ) {
    return { ok: false, error: 'Invalid project chat request.' }
  }
  try {
    return await withProjectLead(repoId, async () => {
      const repo = store.getRepo(repoId)
      if (!repo) {
        throw new Error('Project unavailable.')
      }
      const place = hqPlaceOf(await journal.sources(), { worktreeId: getRepoMainWorktreeId(repo) })
      const room = hqJournalRoom(place)
      const chats = await projectChats(runtime, store, {
        repoId,
        room,
        project: place.hq ? null : place.project
      })
      const key = openingKey(repoId, parentSessionId)
      // A lead that handed its team over: the new chat goes under the lead its report will reach.
      const next = parentSessionId && runtime.pulseChats().supervisorSuccessor(parentSessionId)
      const lead =
        pendingOpening(key) && !parentSessionId
          ? null
          : (next && chats.find(next)) || chats.find(parentSessionId)
      if (parentSessionId) {
        if (!lead) {
          throw new Error(
            'This lead is closed or works in another room. Reopen it or start a new lead.'
          )
        }
        const prompt = `You are a worker for ${JSON.stringify(chats.name)}. Wait for the task. Keep work in this project and report to your lead via orca hq report --done. Require human approval before sending anything externally or taking irreversible actions. ${teamReport}`
        return initialize(
          runtime,
          store,
          key,
          () => chats.launch(agent, lead.sessionId),
          'worker',
          prompt,
          chats.discard
        )
      }
      return (
        lead ??
        initialize(
          runtime,
          store,
          key,
          () => chats.launch(agent),
          'lead',
          projectLeadPrompt(chats.name, room),
          chats.discard
        )
      )
    })
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Project chat unavailable.'
    }
  }
}
