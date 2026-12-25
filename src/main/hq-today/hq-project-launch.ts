import { HQ_JOURNAL_ALL_ROOMS } from '../../shared/hq-journal'
import { getRepoMainWorktreeId } from '../../shared/worktree/id'
import { hqJournalRoom } from '../hq-journal/hq-journal-adapters'
import { hqPlaceOf } from '../hq-journal/hq-journal-rooms'
import type { HqJournalService } from '../hq-journal/hq-journal-service'
import { hqPlanLeadPassedOn } from '../hq-journal/hq-lead-plan-line'
import { hqChatSessionOf } from '../hq-sessions/hq-session-live'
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
import { mainLead } from './hq-main-lead'
import { projectLeadPlans, type LedProject } from './hq-project-lead-plans'
import { closeUnusedRouterChat } from './hq-router-unused-chat'
import { routerRepo } from './hq-router-scope'
import { HqRouterStopError } from './hq-router-start-result'

type Chat = Extract<HqBackgroundChatLaunch, { ok: true }>

/** The lead last opened in each project, kept until the window saves its tab in the layout read below. */
const openedLeads = new Map<string, Chat>()

/** Its tab is on the host before any window saves it; a chat closed meanwhile has none there. */
function unsavedLead(repoId: string, saved: (sessionId: string) => boolean): Chat | null {
  const chat = openedLeads.get(repoId)
  if (!chat) {
    return null
  }
  const closed = getStructuredAgentSessionHost()?.getSessionTabId?.(chat.sessionId) === null
  if (closed || saved(chat.sessionId)) {
    openedLeads.delete(repoId)
    return null
  }
  return chat
}

type LayoutTab = { id: string; contentType?: string; entityId?: string }
const tabSession = (tab: LayoutTab): string | null =>
  (tab.contentType === 'agent-session' && tab.entityId) || hqChatSessionOf(tab.id)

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

export async function projectChats(runtime: OrcaRuntimeService, store: Store, target: LedProject) {
  const path = store.getSettings().hqPath
  const repo = store.getRepo(target.repoId)
  if (!repo || repo.connectionId || !path) {
    throw new HqRouterStopError('no-workspace', 'This project needs a local workspace and HQ.')
  }
  const worktreeId = getRepoMainWorktreeId(repo)
  const pulse = runtime.pulseChats()
  const { refs, finished, leadsProject, leadsFromHq, isGuess } = await projectLeadPlans(
    runtime,
    path,
    target
  )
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
  /** Every open chat that could be the pick; `find` settles on one. */
  const candidates = (parent?: string): Chat[] => {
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
    const unsaved = unsavedLead(target.repoId, (id) =>
      Object.values(tabs).some((list) => list.some((tab) => tabSession(tab) === id))
    )
    const trees: [string, LayoutTab[]][] = Object.entries(tabs)
    if (unsaved) {
      const { sessionId, tabId = sessionId } = unsaved
      trees.push([
        unsaved.worktreeId,
        [{ id: tabId, contentType: 'agent-session', entityId: sessionId }]
      ])
    }
    for (const [tree, list] of trees) {
      const own = routerRepo(tree) === target.repoId
      // A named parent is looked for only where the card's own chats open.
      if (!own && parent) {
        continue
      }
      for (const tab of list) {
        if (tab.contentType && tab.contentType !== 'agent-session') {
          continue
        }
        const id = tabSession(tab)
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
    return [...(leads.size ? leads : partLeads).values()]
  }
  /** `ownerPress`: of several leads the one the others report to; the router's own send never picks. */
  const find = (parent?: string, ownerPress = false): Chat | null => {
    const all = candidates(parent)
    const main = ownerPress ? mainLead(runtime, all) : null
    const chat = main ?? all[0]
    if ((all.length > 1 && !main) || (chat && !parent && isGuess(chat.sessionId))) {
      throw new HqRouterStopError('several-leads', 'Choose one of the open project leads.')
    }
    return chat ?? null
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
      if (role === 'lead') {
        openedLeads.set(target.repoId, result)
      }
      return result
    } catch (error) {
      pulse.clearRole(result.sessionId)
      await discard(result)
      throw error
    }
  }
  return { find, candidates, launch, discard, name: target.project ?? repo.displayName }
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
