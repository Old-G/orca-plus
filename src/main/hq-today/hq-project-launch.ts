import { hqPlanRowDone } from '../../shared/hq-plan-rows'
import { parseHqWorkPlan } from '../../shared/hq-work-plan'
import { getRepoMainWorktreeId } from '../../shared/worktree/id'
import { hqChatRoleLeads } from '../../shared/hq-chat-role'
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
import { deliverToNativeChat } from '../orca-plus/waiting-replies/deliver-waiting-reply'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  launchHqBackgroundChat,
  limitHqChatToAuto,
  type HqBackgroundChatLaunch
} from './hq-background-chat'
import {
  eligibleProjectLead,
  projectLeadPrompt,
  teamReport,
  withProjectLead
} from './hq-project-lead'
import { closeUnusedRouterChat } from './hq-router-unused-chat'
import { routerRepo } from './hq-router-scope'

type Project = { repoId: string; project: string | null; room: string }
type Chat = Extract<HqBackgroundChatLaunch, { ok: true }>

export async function projectChats(runtime: OrcaRuntimeService, store: Store, target: Project) {
  const path = store.getSettings().hqPath
  const repo = store.getRepo(target.repoId)
  if (!repo || repo.connectionId || !path) {
    throw new Error('This project needs a local workspace and HQ.')
  }
  const worktreeId = getRepoMainWorktreeId(repo)
  const plans = await hqReadPlanTexts(path)
  const refs = hqPlanLeadRefsOf(plans)
  const pulse = runtime.pulseChats()
  const finished = hqDoneRowChatsOf(pulse.taskLocks(), plans, (id) =>
    runtime.pulseLiveSessionOf(id)
  )
  const planStates = new Map<string, 'active' | 'finished' | null>()
  const leadPlan = (id: string) => {
    if (!planStates.has(id)) {
      const records = refs.filter((ref) => ref.current.includes(id))
      const active = records.some((ref) => {
        const plan = parseHqWorkPlan(ref.file, plans.get(ref.file) ?? '')
        return (
          plan &&
          !plan.closed &&
          !plan.leadPaused &&
          (!plan.rows.length || plan.rows.some((row) => !hqPlanRowDone(row.status)))
        )
      })
      planStates.set(id, active ? 'active' : records.length ? 'finished' : null)
    }
    return planStates.get(id)
  }
  const current = () => {
    const live = store.getRepo(target.repoId)
    if (
      !live ||
      live.connectionId ||
      getRepoMainWorktreeId(live) !== worktreeId ||
      path !== store.getSettings().hqPath
    ) {
      throw new Error('The project changed.')
    }
  }
  const find = (parent?: string): Chat | null => {
    current()
    const tabs = store.getWorkspaceSession().unifiedTabs
    if (!tabs) {
      throw new Error('Open tabs are unavailable.')
    }
    const leads = new Map<string, Chat>()
    const router = runtime.pulseRouter()
    for (const [tree, list] of Object.entries(tabs)) {
      if (routerRepo(tree) !== target.repoId) {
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
        const role = pulse.roleOf(id)
        const plan = leadPlan(id)
        const coordinator =
          !role && (plan === 'active' || (parent && pulse.launchedSince(id, 0).length > 0))
        if (
          plan === 'finished' ||
          (!coordinator && !(parent ? hqChatRoleLeads(role) : role === 'lead'))
        ) {
          continue
        }
        const session = runtime.pulseGetSession(id)
        if (!session) {
          throw new Error('The project lead is still opening.')
        }
        if (
          session.worktreeId === tree &&
          eligibleProjectLead(session, target, Date.now()) &&
          !finished.has(id) &&
          !hqPlanLeadPassedOn(refs, session) &&
          !router.serviceChat(id) &&
          router.liveChat(id) === id
        ) {
          leads.set(id, { ok: true, sessionId: id, worktreeId: tree, tabId: tab.id })
        }
      }
    }
    if (leads.size > 1) {
      throw new Error('Choose one of the open project leads.')
    }
    return leads.values().next().value ?? null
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
      throw new Error(result.error)
    }
    try {
      const { sessionId } = result
      if (
        result.worktreeId !== worktreeId ||
        pulse.roleOf(sessionId) !== role ||
        !(await limitHqChatToAuto(sessionId, 'hq-project'))
      ) {
        throw new Error('Could not prepare the project chat.')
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
      const lead = chats.find(parentSessionId)
      if (parentSessionId) {
        if (!lead) {
          throw new Error(
            'This lead is closed, inactive or assigned elsewhere. Open the current project lead.'
          )
        }
        const worker = await chats.launch(agent, parentSessionId)
        const prompt = `You are a worker for ${JSON.stringify(chats.name)}. Wait for the task. Keep work in this project and report to your lead via orca hq report --done. Require human approval before sending anything externally or taking irreversible actions. ${teamReport}`
        if (!(await deliverToNativeChat(worker.sessionId, prompt, 'hq-project'))) {
          await chats.discard(worker)
          throw new Error('The worker could not start.')
        }
        return worker
      }
      if (lead) {
        return lead
      }
      const created = await chats.launch(agent)
      if (
        !(await deliverToNativeChat(
          created.sessionId,
          projectLeadPrompt(chats.name, room),
          'hq-project'
        ))
      ) {
        await chats.discard(created)
        throw new Error('The project lead could not start.')
      }
      return created
    })
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Project chat unavailable.'
    }
  }
}
