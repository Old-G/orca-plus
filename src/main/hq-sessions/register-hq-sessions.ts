/* eslint-disable max-lines -- Why: custom build (T17a) wires the sweep log; the sweep deps read best in one place */
// Custom build (hq-plus-sessions): starts HQ+'s session dispatcher — `orca hq dispatch` and
// `orca hq sessions`, a sweep every two minutes (queue, handoffs), and the close check chat cleanup
// asks before it closes a chat.
// Custom build (hq-handoff-auto): a new handoff also sweeps once its grace is over.
import { projectReceiptPass } from '../hq-today/hq-project-receipts'
import { hqRouterNote } from '../hq-today/hq-router-note'
import { hqRouterTakenDeps } from '../hq-today/hq-router-taken-deps'
import { startProjectLead } from '../hq-today/hq-project-launch'
import { registerHqChatRolesIpc, withCoordinators } from './hq-chat-roles-ipc'
import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'node:path'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { HqJournalService } from '../hq-journal/hq-journal-service'
import { getHqThreads } from '../hq-journal/hq-journal-threads'
import { hqPlaceOf } from '../hq-journal/hq-journal-rooms'
import { listHqProjectPages } from '../hq-project-pages/hq-project-pages'
import { launchHqBackgroundChat, openHqChatWithFullAccess } from '../hq-today/hq-background-chat'
import { deliverToNativeChat } from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getClaudeHandoffLauncher, onClaudeHandoffOffersChanged } from '../ipc/claude-handoff'
import { hqLeadReportsHeld } from '../hq-journal/register-hq-lead-batch'
import { readOwnerOpened } from '../hq-today/hq-stopped-lines'
import { hqOwnerAsks } from '../hq-today/hq-owner-asks'
import { readHqLastReply } from './hq-last-reply'
import { withHqContinuations } from './hq-chat-continuation'
import { createHqNextChats } from './hq-next-chats'
import { hqLeadHandoverDeps } from './register-hq-lead-handover'
import { claudeLimitStoppedNow } from '../ipc/claude-limit-guard'
import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import { HQ_JOURNAL_KIND, HQ_JOURNAL_MAX_LIMIT } from '../../shared/hq-journal'
import {
  HQ_DISPATCHER_CLEANUP_DEFAULT_MODE,
  HQ_SESSION_DISPATCH_DEFAULT_MODE,
  HQ_SESSION_HANDOFF_AUTO_GRACE_MS,
  HQ_SESSION_QUIET_MS,
  type HqMayCloseResult
} from '../../shared/hq-sessions'
import { selectStructuredAgentContextUsage } from '../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { getRepoMainWorktreeId, splitWorktreeId } from '../../shared/worktree/id'
import { createHqSessions, provideHqSessions } from './hq-sessions'
import {
  hqChatSessionOf,
  hqLiveSessions,
  hqAddressOpenChats,
  hqChatTabs,
  hqChatInventory
} from './hq-session-live'
import { createHqFinishedChats, hqTurnOf } from './hq-finished-chats'
import { hqShownChats } from './hq-shown-chats'
import { hqSweepHeldLog } from './hq-sweep-held-log'
import { recheckHqHandoffs } from './hq-session-handoff-recheck'
import { hqChatHold } from './hq-chat-queue'
import { hqNoteTabClosed, hqTabCloses } from './hq-session-tab-closed'

const SWEEP_MS = 2 * 60_000
const SENDER = 'hq-sessions'
// Why: a week back covers every chat the dispatcher could continue (12 h) or report as lost.
const SESSIONS_BACK_MS = 7 * 24 * 60 * 60_000
// Why two days: «closed today» on any clock, a day of 25 hours too.
const CLOSES_BACK_MS = 2 * 24 * 60 * 60_000
const CONTEXT_READ_MS = 3_000
const WORKTREE_PS_LIMIT = 500
// Why: the sweep after a new handoff runs just past its grace, not on the edge of it.
const HANDOFF_SWEEP_SLACK_MS = 2_000

/** The chat's context use, as its own journal last measured it; null when unknown or slow. */
async function readContextUsage(
  sessionId: string
): Promise<{ percentage: number; usedTokens: number | null } | null> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return null
  }
  const read = host
    .readOptions(sessionId)
    .then((options) =>
      options.contextUsage
        ? (selectStructuredAgentContextUsage([], options.contextUsage.current) ?? null)
        : null
    )
    .catch(() => null)
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), CONTEXT_READ_MS))
  return Promise.race([read, timeout])
}

async function readContextPct(sessionId: string): Promise<number | null> {
  return (await readContextUsage(sessionId))?.percentage ?? null
}

export function registerHqSessions(
  store: Store,
  runtime: OrcaRuntimeService,
  journal: HqJournalService
): void {
  const hqPath = (): string | null => store.getSettings().hqPath ?? null
  const record = (sessionId: string) => {
    try {
      return runtime.parts.host.openedAgentSessionRecordStore()?.getRecord(sessionId) ?? null
    } catch {
      return null
    }
  }
  const autoHandoff = (): boolean => store.getSettings().hqHandoffAutoStart !== false
  // Custom build (hq-dispatcher-cleanup, A5): the sweep's own closes, by their own switch.
  const cleanupMode = () =>
    store.getSettings().hqDispatcherCleanup ?? HQ_DISPATCHER_CLEANUP_DEFAULT_MODE
  const shownReporters = new Set<number>()
  hqShownChats.keep(join(app.getPath('userData'), 'hq-chats-seen.json'))
  // Custom build (chat-kept-while-shown): each window says which chats it shows now.
  ipcMain.handle('hqProjects:shownChats', (event, tabIds: unknown): void => {
    const sender = event.sender
    const windowId = sender.id
    if (!shownReporters.has(windowId)) {
      shownReporters.add(windowId)
      // Why: a reload or a crashed renderer shows nothing until the new page reports again.
      const forget = (): void => hqShownChats.forget(`window:${windowId}`)
      sender.on('did-navigate', forget)
      sender.on('render-process-gone', forget)
      const window = BrowserWindow.fromWebContents(sender)
      const viewer = `window:${windowId}`
      hqShownChats.focus(viewer, window?.isFocused() === true)
      window?.on('focus', () => hqShownChats.focus(viewer, true))
      window?.on('blur', () => hqShownChats.focus(viewer, false))
      sender.once('destroyed', () => {
        shownReporters.delete(windowId)
        forget()
      })
    }
    hqShownChats.report(`window:${windowId}`, tabIds)
  })
  registerHqChatRolesIpc(() => runtime.pulseChats())
  ipcMain.handle('hqProjects:startProjectLead', (_event, ref: unknown) =>
    startProjectLead(runtime, store, journal, ref)
  )
  const tabCloses = hqTabCloses(() => runtime.pulseChatEvents(), Date.now)
  const handover = hqLeadHandoverDeps(runtime, hqPath)
  const service = createHqSessions({
    mode: () => store.getSettings().hqSessionDispatcher ?? HQ_SESSION_DISPATCH_DEFAULT_MODE,
    enabled: () => store.getSettings().hqPlusJournalEnabled !== false,
    autoHandoff,
    roomOf: async (project) => hqPlaceOf(await journal.sources(), { project }).room,
    dispatcherCaller: () => ({ cwd: hqPath() }),
    pulse: {
      list: (query) => runtime.pulseListJournal(query),
      record: (inputs) => runtime.pulseRecordJournal(inputs),
      noteSessions: (inputs) => runtime.pulseNoteSessions(inputs),
      getSession: (sessionId) => runtime.pulseGetSession(sessionId),
      releaseAddress: (sessionId, address, at) =>
        runtime.pulseReleaseSessionAddress(sessionId, address, at)
    },
    live: async (addresses = []) => {
      const now = Date.now()
      const sessions = runtime.pulseListRecentSessions(now - SESSIONS_BACK_MS)
      const sources = await journal.sources()
      const asking = new Set(
        runtime
          .pulseListJournal({
            kind: HQ_JOURNAL_KIND.chatReport,
            needs: 'owner',
            status: 'open',
            limit: HQ_JOURNAL_MAX_LIMIT
          })
          .flatMap((entry) => (entry.sessionId ? [entry.sessionId] : []))
      )
      const contextPct = new Map<string, number>()
      // Why: reading a chat's context opens its journal; only threads being dispatched need it.
      for (const session of sessions.filter(
        (candidate) =>
          candidate.address !== null &&
          addresses.includes(candidate.address) &&
          now - candidate.lastActivityAt < HQ_SESSION_QUIET_MS
      )) {
        const pct = await readContextPct(session.sessionId)
        if (pct !== null) {
          contextPct.set(session.sessionId, pct)
        }
      }
      const ps = await runtime.parts.overview
        .getWorktreePs(WORKTREE_PS_LIMIT, true, false, undefined, { agentInventory: true })
        .catch(() => null)
      const unreadAnswers = await hqOwnerAsks.unreadChats(runtime.pulseOwnerAsksSeen(), now)
      const tabs = hqChatTabs(store)
      tabCloses.read(tabs)
      const seen = hqLiveSessions({
        sessions,
        stored: (sessionId) => runtime.pulseGetSession(sessionId),
        ...hqChatInventory(ps, record),
        tabs,
        shownChats: hqShownChats.shown(),
        windowReported: hqShownChats.reported(),
        asking,
        contextPct,
        name: (sessionId) => record(sessionId)?.conversationName?.trim() || null,
        role: (sessionId) => runtime.pulseChats().roleOf(sessionId),
        pinned: (sessionId) => runtime.pulseChats().isPinned(sessionId),
        unreadAnswers,
        successor: (sessionId) => {
          const live = runtime.pulseLiveSessionOf(sessionId)
          return live === sessionId ? null : live
        },
        placeOfWorktree: (worktreeId) => {
          const place = hqPlaceOf(sources, { worktreeId })
          return { project: place.project, workspace: place.room }
        },
        windowFocused: BrowserWindow.getAllWindows().some(
          (window) => !window.isDestroyed() && window.isFocused()
        ),
        closes: runtime.pulseChatEvents().closesSince(now - CLOSES_BACK_MS),
        now
      })
      const { live, notes } = hqAddressOpenChats(
        seen,
        (sessionId) => runtime.pulseGetSession(sessionId),
        now,
        (address, sessionId) =>
          runtime
            .pulseListSessionsByAddress(address)
            .some((session) => session.sessionId !== sessionId)
      )
      if (notes.length > 0) {
        runtime.pulseNoteSessions(notes)
      }
      // HX T1 (owner 10.12): a chat whose tab is gone is written closed, the one mark readers use.
      hqNoteTabClosed(runtime.pulseNoteSessions.bind(runtime), {
        sessions,
        live: seen,
        tabs,
        shown: hqShownChats.shown(),
        closes: tabCloses
      })
      // Why not closed ones (T29): a closed chat's tab can stay for a while; it runs nobody and is nobody's worker.
      const openIds = live.filter((s) => s.tabOpen && s.state !== 'closed').map((s) => s.sessionId)
      const chats = runtime.pulseChats()
      // Why before the coordinators' roles: a chat's own successor would make it a Lead.
      const launches = new Map(chats.recordedLaunches().map((link) => [link.sessionId, link]))
      const continued = withHqContinuations({
        sessions: live,
        launch: (sessionId) => {
          const link = launches.get(sessionId)
          return link ? { by: link.parentSessionId, at: link.at } : null
        },
        threadExists: (address) => runtime.pulseListSessionsByAddress(address).length > 0,
        coordinates: (sessionId, except) =>
          openIds.some((id) => !except.has(id) && handover.launchOf?.(id)?.by === sessionId) ||
          chats
            .coordinators(openIds.filter((id) => id === sessionId || !except.has(id)))
            .has(sessionId)
      })
      const coordinators = chats.coordinators(openIds)
      for (const chat of continued) {
        if (chat.handoffInferred) {
          coordinators.delete(chat.sessionId)
        }
      }
      return withCoordinators(continued, coordinators)
    },
    pinChat: (sessionId, pinned) =>
      pinned
        ? runtime.pulseChats().pin(sessionId, Date.now())
        : runtime.pulseChats().unpin(sessionId),
    send: async (caller, message) => {
      const threads = getHqThreads()
      if (!threads) {
        throw new Error('HQ+ threads are not available on this host.')
      }
      return threads.send(caller, message)
    },
    workspaceFor: async (project, worktreeId) => {
      const hq = hqPath()
      const page = hq
        ? (await listHqProjectPages(hq).catch(() => [])).find((entry) => entry.slug === project)
        : undefined
      const repo = page ? store.getRepo(page.repoId) : undefined
      if (!repo) {
        return null
      }
      // Why: a chat taking a thread over works where the last one did, if that workspace is still there.
      const kept = worktreeId && splitWorktreeId(worktreeId)?.repoId === repo.id ? worktreeId : null
      return { worktreeId: kept ?? getRepoMainWorktreeId(repo), name: repo.displayName }
    },
    launch: (worktreeId) => launchHqBackgroundChat(runtime, { kind: 'existing', worktreeId }),
    limit: (sessionId) => openHqChatWithFullAccess(sessionId, SENDER, { runtime, store }),
    nameChat: async (sessionId, name) => {
      await runtime.parts.host
        .openedAgentSessionRecordStore()
        ?.compareAndSetConversationName(sessionId, name, null)
        .catch(() => null)
    },
    deliver: (sessionId, prompt) => deliverToNativeChat(sessionId, prompt, SENDER),
    offers: () => {
      const stopped = new Set(
        claudeLimitStoppedNow().flatMap((stop) =>
          [stop.key, stop.sessionId].filter((id): id is string => Boolean(id))
        )
      )
      // Why not the opened ones (T19): their new chat is there; only the owner starts another.
      const waiting = (getClaudeHandoffLauncher()?.list() ?? []).filter((offer) => !offer.opened)
      return waiting.map((offer) => {
        const sessionId = offer.tabId ? hqChatSessionOf(offer.tabId) : null
        return {
          id: offer.id,
          sessionId,
          raisedAt: offer.raisedAt ?? (Date.parse(offer.created) || Date.now()),
          limitStopped: stopped.has(offer.id) || (sessionId !== null && stopped.has(sessionId))
        }
      })
    },
    findHandoffs: async (chats) => {
      const launcher = getClaudeHandoffLauncher()
      if (launcher) {
        await recheckHqHandoffs(chats, record, launcher.recheck)
      }
    },
    startHandoff: async (offerId) => {
      const launcher = getClaudeHandoffLauncher()
      if (!launcher) {
        return { ok: false, error: 'Handoffs are not available on this host.' }
      }
      const launched = await launcher.launch(offerId)
      return launched.ok ? { ok: true } : launched
    },
    handoffNotStarted: (offerId, why) => getClaudeHandoffLauncher()?.notStarted(offerId, why),
    ...handover,
    wentOn: (sessionId) => nextChats.wentOn(sessionId),
    queueHold: async (sessionId) => {
      const hold = await hqChatHold(sessionId)
      // Why not its turn or its subagents: they pass, and the sweep reads them itself.
      return hold && hold.waiting !== 0 ? hold.why : null
    },
    reportsHeld: hqLeadReportsHeld,
    lastReply: readHqLastReply,
    ownerOpened: async (sessionIds) => {
      const events = runtime.pulseChatEvents()
      // Why the first of the chain: a chat that goes on with his own by a handoff starts with an agent's words.
      const first = new Map(sessionIds.map((id) => [id, events.firstOfHandoffs(id)]))
      const firsts = [...new Set(first.values())]
      const said = events.openedBy(firsts)
      const typed = await readOwnerOpened(firsts.filter((id) => !said.has(id)))
      const his = new Set(firsts.filter((id) => said.get(id) ?? typed.has(id)))
      return new Set(sessionIds.filter((id) => his.has(first.get(id) ?? id)))
    },
    seenAt: hqShownChats.seenAt,
    cleanupMode,
    // Custom build (hq-cold-handoff, L3): off unless the owner turns it on.
    coldChatHandoff: () => store.getSettings().hqColdChatHandoff === true,
    contextTokens: async (sessionId) => (await readContextUsage(sessionId))?.usedTokens ?? null,
    sync: async () => {
      await journal.sync()
    },
    now: Date.now,
    log: (message) => console.log('[hq-sessions]', message),
    held: hqSweepHeldLog()
  })
  provideHqSessions(service)
  // Custom build (hq-autoclose-seconds, T2 22.12): a finished chat closes seconds after its turn.
  const finished = createHqFinishedChats((ids, retry) => service.closeFinished(ids, retry))
  const nextChats = createHqNextChats({
    launchedBy: (sessionId) =>
      runtime
        .pulseChats()
        .recordedLaunches()
        .find((link) => link.sessionId === sessionId)?.parentSessionId ?? null,
    addressOf: (sessionId) => runtime.pulseGetSession(sessionId)?.address ?? null,
    onThread: (address) => runtime.pulseListSessionsByAddress(address).map((s) => s.sessionId),
    liveSessionOf: (sessionId) => runtime.pulseLiveSessionOf(sessionId),
    look: (sessionId) => finished.ended(sessionId)
  })
  // Why (owner 22.12): a chat that said it can close goes once he leaves its tab, not half an hour later.
  hqShownChats.onLeft((sessionId) => finished.ended(sessionId))
  agentHookServer.subscribeEnrichedStatus((event) => {
    const turn = hqTurnOf(event)
    if (turn?.ended) {
      finished.ended(turn.sessionId, turn.at)
    } else if (turn) {
      finished.started(turn.sessionId)
      nextChats.started(turn.sessionId)
    }
  })
  ipcMain.handle(
    'hqProjects:mayCloseChat',
    async (_event, ref: unknown): Promise<HqMayCloseResult> => {
      const sessionId: unknown =
        ref && typeof ref === 'object' ? Reflect.get(ref, 'sessionId') : null
      return typeof sessionId === 'string'
        ? service.mayClose(sessionId, 'cleanup')
        : { ok: false, why: 'no chat named' }
    }
  )
  const sweep = (): void => {
    void service
      .sweep({ run: true })
      .catch((error: unknown) => console.warn('[hq-sessions] sweep failed:', error))
  }
  const reconcileProjectReceipts = projectReceiptPass(runtime, () => store.getSettings().hqPath, {
    taken: hqRouterTakenDeps(() => store.getSettings()),
    note: hqRouterNote
  })
  const timer = setInterval(() => {
    // The host can settle a queued ClickUp turn even with no Slack reader connected.
    void reconcileProjectReceipts().catch(() =>
      console.warn('[hq-router] Will recheck project receipts')
    )
    if (
      store.getSettings().hqSessionDispatcher === 'off' &&
      !autoHandoff() &&
      cleanupMode() === 'off'
    ) {
      return
    }
    sweep()
  }, SWEEP_MS)
  timer.unref?.()
  // Why: the two-minute timer alone would leave the owner a dead chat for up to two minutes.
  let listed = new Set<string>()
  onClaudeHandoffOffersChanged((offers) => {
    const keys = new Set(offers.map((offer) => `${offer.id}\n${offer.created}`))
    const fresh = [...keys].some((key) => !listed.has(key))
    listed = keys
    if (fresh && autoHandoff()) {
      setTimeout(sweep, HQ_SESSION_HANDOFF_AUTO_GRACE_MS + HANDOFF_SWEEP_SLACK_MS).unref?.()
    }
  })
}
