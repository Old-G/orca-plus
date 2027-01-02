import { hqOwnClickUpCommentOf } from '../../hq-today/hq-own-message-deps'
import {
  registerHqRouterEngine,
  registerHqRouterMode
} from '../../hq-today/register-hq-router-mode'
import { watchOgeView } from '../../hq-today/oge-view-source'
import { localOgeRoutingPolicyFile } from '../../hq-today/oge-routing-policy'
import { getActiveTeamRules } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { bindScoutReader } from '../../hq-today/hq-incoming-slack-refresh'
import { registerIncomingReview } from '../../hq-today/hq-incoming-service'
import { holdWaiting } from '../../hq-today/hq-incoming-hold'
// Custom build (pulse-bell): the bell's IPC, its live refresh, and the producers main owns
// (handoff offers, agents waiting on the user). The bell is the pulse database's first reader
// that everyone sees, so from here on it creates the file.
/* eslint-disable max-lines -- Why: the bell wires every producer main owns; split the producers out when it next grows */
import { hqCardReadersRun, hqFeedMechanical, hqLedgerReads } from '../../../shared/hq-feed-mode'
import { readBrainStep, type BrainWorkReader } from '../../hq-brain/brain-work-context'
import { closeHqEarlierRequests } from './close-hq-earlier-requests'
import { BrowserWindow, ipcMain, powerMonitor } from 'electron'
import { resumeHqReaders } from '../../hq-today/hq-reader-interval'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { hqCoveredSlackMessages } from '../../../shared/hq-covered-slack'
import { HQ_LEDGER_SHADOW_KINDS } from '../../../shared/hq-ledger-from-inbox'
import { HQ_INTAKE_KIND } from '../../../shared/hq-slack-intake'
import {
  claudeHandoffOffersForOwner,
  describeWorktree,
  onClaudeHandoffOffersChanged
} from '../../ipc/claude-handoff'
import type { ClaudeHandoffOffer } from '../../../shared/claude-handoff-file'
import {
  PULSE_BELL_KIND,
  RENDERER_SYNCED_PULSE_BELL_KINDS,
  handoffBellItem,
  waitingAgentBellItem,
  type PulseBellInput
} from '../../../shared/pulse-bell'
import type { PulseEntity, PulseInboxItem } from '../../../shared/pulse-types'
import type { PulseBellChange } from '../../../shared/pulse-bell-change'
import { onPulseChanged, pulseChangeTouches } from '../pulse/pulse-change-events'
import { routerScopeReader } from '../../hq-today/hq-router-source'
import { hqWaitingReviews } from '../../hq-today/hq-waiting-review'
import { hqOwnClickUpAccounts } from '../../hq-today/hq-own-message-deps'
import { startHqClickUpWaitingReplies } from '../../hq-today/hq-clickup-waiting-replies'
import { hqForwardingRecordReply } from '../../hq-today/register-hq-reply-forward'
import { startHqScoutContext } from '../../hq-today/hq-scout-context'
import { setHqAliasesSource } from '../../hq-today/hq-people-aliases'
import { startHqPeopleSync } from '../../hq-today/hq-people'
import { startHqSlackDigest } from '../../hq-today/hq-slack-digest'
import { bindAgentFinishedInbox, clearAgentFinished } from './pulse-bell-agent-finished'
import { OWNER_ALERT_KINDS, createOwnerAlerts } from './pulse-bell-owner-alerts'
import { isOrcaPlusQuietHour, orcaPlusQuietHours } from '../../../shared/orca-plus-quiet-hours'
import { createWaitingAgentsTracker } from './pulse-bell-waiting-agents'
import { readPulseBellInputs } from './pulse-bell-input-validation'
import { startHqSlackRequestBell } from '../../hq-today/hq-slack-request-bell'
import {
  notifyHqSlackScoutChanged,
  onHqSlackScoutChanged,
  readHqSlackScout,
  rejectHqSlackScoutDraft
} from '../../hq-today/hq-slack-scout'
import {
  collectHqClickUpRequests,
  startHqClickUpRequests
} from '../../hq-today/hq-clickup-requests'
import { clickUpTaskReader } from '../../clickup/clickup-tasks'
import {
  getClickUpChat,
  listWaitingTaskComments,
  listWaitingReplies
} from '../../clickup/clickup-waiting'
import { listHqProjectPages } from '../../hq-project-pages/hq-project-pages'
import { registerHqWaitingReplies } from '../../hq-today/register-hq-waiting-replies'
import { startHqPromises } from '../../hq-today/register-hq-promises'
import { startHqOpenLoops } from '../../hq-today/register-hq-open-loops'
import { startHqFeed } from '../../hq-today/hq-feed-collector'
import { readBranchRefsStamp } from '../../hq-today/hq-feed-refs'
import { HQ_FEED_COMMIT_LOG_ARGS, createHqFeedCommitReader } from '../../hq-today/hq-feed-work'
import { startHqFeedPosts } from '../../hq-today/hq-feed-posts'
import { startHqReportBell } from '../../hq-today/hq-reports'
import { generateHqText } from '../../hq-today/hq-task-questions'
import { isGitRepoKind } from '../../../shared/repository/repo-kind'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { getHqProjectPagesService } from '../../hq-project-pages/hq-project-pages-service'
import { startHqWaitingBells } from '../../hq-today/hq-waiting-bells'
import { hqHeldAnswers } from '../../hq-today/hq-held-answers'
import { hqAnswerByHand } from '../../hq-today/hq-router-answer-by-hand'
import { getHqReplyRouting } from '../../hq-routing/hq-routing-replies'
import { startShipRestartNotice } from '../ship-restart/ship-restart-notice'
import { registerHqClickUpTriage } from '../../hq-today/register-hq-clickup-triage'
import { hqRouterNoChatDeps } from '../../hq-today/hq-router-fallback-deps'
import { provideHqRouterNoChat } from '../../hq-today/hq-router-fallback'
import { registerHqMailIntake } from '../../hq-today/register-hq-mail-intake'
import { startHqLedgerShadow } from '../../hq-today/hq-ledger-shadow'
import { registerHqSlackLedger } from '../../hq-today/register-hq-slack-ledger'
import { hqJobRow } from '../../hq-journal/hq-journal-jobs'
import { HQ_JOURNAL_ALL_ROOMS } from '../../../shared/hq-journal'
import { hqClickUpListProjects } from '../../hq-today/hq-clickup-list-projects'
import { registerKeychainLockout } from '../keychain-lockout/register-keychain-lockout'
import { startPulseRetention } from '../pulse/start-pulse-retention'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'

const BROADCAST_DEBOUNCE_MS = 50
const FEED_DAYS_MS = 3 * 24 * 60 * 60_000

function broadcastChanged(change: PulseBellChange): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send('pulseBell:changed', change)
    }
  }
}

export function registerPulseBell(
  store: Store,
  runtime: OrcaRuntimeService,
  rateLimits: RateLimitService,
  corporate: BrainWorkReader | null = null
): void {
  registerIncomingReview(store, runtime)
  powerMonitor.on('resume', resumeHqReaders)
  // Custom build (T10 pulse-retention): 30 days kept in pulse.db.
  startPulseRetention({
    retention: () => runtime.pulseRetention(),
    userData: getAppEnvironment().getPath('userData'),
    idleSeconds: () => powerMonitor.getSystemIdleTime()
  })
  // Custom build (hq-plus-one-request): a decided newest request takes its talk's earlier ones along.
  // Any write — a click here, the phone, a sent reply, a sync — so after every pulse change, once.
  // Why «rejected»: Skip's decision — the request asks nothing more; «Done for you» can bring it back.
  const settle = (): void =>
    closeHqEarlierRequests(runtime, async (requestId) => {
      const hqPath = store.getSettings().hqPath
      if (hqPath) {
        await rejectHqSlackScoutDraft(hqPath, requestId)
      }
    })
  let settling: ReturnType<typeof setTimeout> | null = null
  onPulseChanged((change) => {
    // Custom build (p1-perf): requests are bell items; other writes cannot decide one.
    if (!pulseChangeTouches(change, 'inbox')) {
      return
    }
    settling ??= setTimeout(() => {
      settling = null
      settle()
    }, 0)
  })
  // Why: requests decided before this build, or while it was down, settle at start too.
  settle()
  // Custom build (quiet-notifications): Approve cards, a person's answer and Claude stops raise one loud banner.
  const ownerAlerts = createOwnerAlerts({
    startedAt: Date.now(),
    listOpen: (since) => runtime.pulseListInbox(false, { kinds: OWNER_ALERT_KINDS, since }),
    notify: (notice) =>
      runtime.parts.events.mobileNotifications.dispatchOwnerNotice(
        notice,
        store.getSettings().notifications
      ),
    isQuiet: () => isOrcaPlusQuietHour(orcaPlusQuietHours(store.getSettings()), new Date()),
    now: Date.now
  })
  onPulseChanged((change) => {
    if (pulseChangeTouches(change, 'inbox')) {
      ownerAlerts()
    }
  })
  const sync = (kind: string, desired: readonly PulseBellInput[]): void => {
    try {
      runtime.pulseSyncInboxKind(kind, desired)
    } catch (error) {
      console.warn(`[pulse-bell] ${kind} sync failed:`, error)
    }
  }

  const syncHandoffs = (offers: readonly ClaudeHandoffOffer[]): void =>
    // Custom build (hq-handoff-once, owner 27.11): with auto-start on, a card only for one it did not start.
    sync(PULSE_BELL_KIND.handoff, claudeHandoffOffersForOwner(offers).map(handoffBellItem))
  onClaudeHandoffOffersChanged(syncHandoffs)
  // Why: offers live in memory, so any left open by the last run are stale.
  syncHandoffs([])

  const waiting = createWaitingAgentsTracker((worktreeId) => describeWorktree(store, worktreeId))
  // Why: waiting states are re-announced by hydration; items from the last run are stale.
  sync(PULSE_BELL_KIND.agentWaiting, [])
  const syncWaiting = (): void =>
    sync(PULSE_BELL_KIND.agentWaiting, waiting.list().map(waitingAgentBellItem))
  bindAgentFinishedInbox({
    list: () => runtime.pulseListInbox(false),
    add: (input) => void runtime.pulseAddInboxItem(input),
    markDone: (id, action) => void runtime.pulseMarkInboxDone(id, action)
  })
  agentHookServer.subscribeEnrichedStatus((event) => {
    if (waiting.onStatus(event)) {
      syncWaiting()
    }
    if (event.payload.state === 'working' && !event.restoredUnconfirmed) {
      clearAgentFinished([event.paneKey], 'gone', event.stateStartedAt)
    }
  })
  const onPaneGone = (paneKey: string): void => {
    if (waiting.onCleared(paneKey)) {
      syncWaiting()
    }
  }
  // Why: a transient SSH clear is lost contact, not an exited agent; only pane-keyed clears count.
  agentHookServer.subscribePaneStatusClear((clear) => {
    if ('paneKey' in clear) {
      onPaneGone(clear.paneKey)
    }
  })
  agentHookServer.subscribeStatusDrop(onPaneGone)

  // Custom build (hq-slack-requests): Slack requests the owner has not decided, behind «New view».
  startHqSlackRequestBell({
    hqPath: () => store.getSettings().hqPath ?? null,
    enabled: () => store.getSettings().hqChatsView !== false,
    readScout: readHqSlackScout,
    listPages: listHqProjectPages,
    sync: (kind, items) => {
      bindScoutReader(runtime, items)
      sync(kind, items)
    },
    onChanged: onHqSlackScoutChanged,
    covered: () => {
      const since = Date.now() - 2 * 24 * 60 * 60_000
      // Custom build (p1-perf): only items from `since` count, so only they are read — the whole
      // intake history was ~1 s of the main thread a minute (P1 28.11).
      return hqCoveredSlackMessages(
        runtime.pulseListWaitings(),
        runtime.pulseListInbox(true, { kind: HQ_INTAKE_KIND, since }),
        since
      )
    }
  })
  // Custom build (hq-scout-digest): Slack in one bell item at the digest hours.
  startHqSlackDigest({
    hqPath: () => store.getSettings().hqPath ?? null,
    enabled: () => store.getSettings().hqChatsView !== false,
    readScout: readHqSlackScout,
    sync,
    now: () => new Date(),
    // Custom build (hq-request-ledger): once the scout is off, the digest reads the ledger.
    ledger: () => runtime.pulseListLedgerConversations(Date.now() - 3 * 24 * 60 * 60_000)
  })
  // Custom build (hq-clickup-requests): comments on the owner's ClickUp tasks join those requests.
  startHqClickUpRequests({
    hqPath: () => store.getSettings().hqPath ?? null,
    enabled: () => hqCardReadersRun(store.getSettings()),
    collect: async (hq) =>
      collectHqClickUpRequests(hq, {
        ...clickUpTaskReader(),
        ours: hqOwnClickUpCommentOf(runtime),
        projectForList: await hqClickUpListProjects(
          hq,
          store.getSettings().hqProjectClickUpLists ?? {}
        ),
        now: Date.now
      }),
    onAdded: notifyHqSlackScoutChanged
  })
  // Before any reader starts: they and every send ask it.
  registerHqRouterMode(store)
  // Custom build (oge-view): OGE's answer changes the cards without a write to the inbox.
  const policy =
    process.platform === 'darwin'
      ? {
          file: localOgeRoutingPolicyFile(),
          profileId: () => {
            const served = runtime.parts.host.inputs.servedOrcaProfileId
            return !store.isWritesFrozen() && getActiveTeamRules()?.profile.id === served
              ? served
              : null
          }
        }
      : undefined
  const ogeWatch = watchOgeView(
    () => store.getSettings(),
    () => broadcastChanged({ entities: ['inbox'] }),
    undefined,
    (chat) => runtime.pulseChats().isOpen(chat),
    policy
  )
  store.parts.preferences.onSettingsApplied((before, after) => {
    if (
      (before.hqRouterMode !== after.hqRouterMode ||
        before.hqRouterEngine !== after.hqRouterEngine ||
        before.hqPath !== after.hqPath) &&
      ogeWatch.invalidatePolicy()
    ) {
      broadcastChanged({ entities: ['inbox'] })
    }
  })
  registerHqRouterEngine(store, ogeWatch)
  // Custom build (hq-mail-intake): GitLab and ClickUp emails join the requests and close waitings.
  registerHqMailIntake(store, runtime)
  // Custom build (keychain-lockout, T6): a start the Keychain refused says so, not an hourly line.
  registerKeychainLockout({
    syncBell: sync,
    journal: (found) =>
      runtime.pulseRecordJournal([
        hqJobRow(
          { job: 'keychain', found },
          { room: HQ_JOURNAL_ALL_ROOMS, project: null, firm: false },
          Date.now()
        )
      ])
  })

  // Custom build (hq-clickup-triage): task edits beyond comments, sorted by a small model.
  registerHqClickUpTriage(store, runtime, rateLimits)
  // Router v3 T4: a 👾 with no live chat starts one by itself only while the limit has room.
  provideHqRouterNoChat(hqRouterNoChatDeps(store, runtime, rateLimits))

  // Custom build (hq-waiting-replies): answers to what the chats wait for, offered back to those chats.
  registerHqWaitingReplies(store, runtime)
  // Custom build (hq-request-ledger): the owner's DMs and threads straight into the ledger.
  const slackLedger = registerHqSlackLedger(store, runtime)
  // Custom build (hq-request-ledger): the request ledger reads the cards in shadow beside them.
  startHqLedgerShadow({
    parity: slackLedger.parity,
    answers: slackLedger.answers,
    enabled: () => hqLedgerReads(store.getSettings()),
    // Why (pulse-main-stalls): the shadow reads only its own kinds; all of a day's cards every
    // minute (~900 rows, mostly agent-finished) was the main thread's most frequent stall on 15.12.
    cards: (since) => runtime.pulseListInbox(true, { since, kinds: HQ_LEDGER_SHADOW_KINDS }),
    ingest: (signal) => runtime.pulseIngestLedger(signal),
    settle: (ts) => runtime.pulseSettleLedgerMessage(ts),
    conversations: (since) => runtime.pulseListLedgerConversations(since),
    waitingRef: (id) => {
      const waiting = runtime.pulseListWaitings().find((w) => w.id === id)
      return waiting ? { sourceRef: waiting.sourceRef, personId: waiting.personId } : null
    },
    personAuthorId: (id) => {
      const person = runtime.pulseListPeople().find((p) => p.id === id)
      return person?.slackUserId ?? person?.clickupUserId ?? null
    },
    report: (did) =>
      void runtime.pulseRecordJournal([
        hqJobRow(
          { job: 'ledger', did },
          { room: HQ_JOURNAL_ALL_ROOMS, project: null, firm: false },
          Date.now()
        )
      ]),
    now: Date.now,
    onError: (error) => console.warn('[hq-ledger-shadow] pass failed:', error)
  })
  // Custom build (ship-restart-notice): the chat that shipped this build is told to check it.
  startShipRestartNotice()
  // Custom build (hq-scout-context): whom the chats wait for and what was sent, for the Slack scout.
  startHqScoutContext({
    hqPath: () => store.getSettings().hqPath ?? null,
    listWaitings: () => runtime.pulseListWaitings({ status: 'open' }),
    listDecisions: () => runtime.pulseListDecisions(100),
    personName: (id) => runtime.pulseListPeople().find((person) => person.id === id)?.name ?? null,
    peopleNames: () => runtime.pulseListPeople().map((person) => person.name)
  })
  // Custom build (hq-feed): one timeline of what happened around the owner, for HQ's Feed.
  const readFeedCommits = createHqFeedCommitReader({
    log: async (cwd) => (await gitExecFileAsync(HQ_FEED_COMMIT_LOG_ARGS, { cwd })).stdout,
    refsStamp: readBranchRefsStamp,
    now: Date.now
  })
  startHqFeed({
    hqPath: () => store.getSettings().hqPath ?? null,
    decisions: () => runtime.pulseListDecisions(100),
    // Why (t9c-inbox-select): only the drafts of those 100 decisions, not every sent draft.
    drafts: () =>
      runtime.pulseListDraftsTouching(
        runtime
          .pulseListDecisions(100)
          .flatMap((decision) => (decision.draftId ? [decision.draftId] : []))
      ),
    // Why: SSH and folder projects are skipped — a remote git per project every five minutes is too much.
    commits: () =>
      readFeedCommits(
        store
          .getRepos()
          .filter((repo) => !repo.connectionId && isGitRepoKind(repo))
          .map((repo) => ({ path: repo.path, name: repo.displayName }))
      ),
    finishedAgents: () =>
      runtime.pulseListInbox(true, {
        kind: PULSE_BELL_KIND.agentFinished,
        since: Date.now() - FEED_DAYS_MS
      }),
    reviews: async () => (await getHqProjectPagesService()?.reviews(false))?.reviews ?? [],
    upsert: (items) => void runtime.pulseUpsertFeed(items),
    now: Date.now
  })
  // Custom build (hq-feed-posts): the work done, as short posts in Russian.
  startHqFeedPosts({
    pending: (limit) => runtime.pulseFeedWithoutPost(limit),
    save: (posts) => runtime.pulseSetFeedPosts(posts),
    byModel: () => store.getSettings().hqFeedPostsByModel === true,
    generate: async (prompt) => {
      const hqPath = store.getSettings().hqPath
      return hqPath
        ? generateHqText(
            prompt,
            { emptyResultName: 'feed posts', operation: 'hq-feed-posts' },
            {
              settings: store.getSettings(),
              cwd: hqPath,
              getAgentEnvResolvers: () =>
                runtime.parts.host.accounts.getCommitMessageAgentEnvironment()
            }
          )
        : { ok: false, error: 'No HQ folder is set.' }
    },
    now: Date.now
  })
  // Custom build (hq-reports): a new report in HQ reaches the bell and the phone.
  startHqReportBell({
    hqPath: () => store.getSettings().hqPath ?? null,
    sync: (kind, items) => runtime.pulseSyncInboxKind(kind, items).raised,
    // Custom build (quiet-notifications): a report stays in the bell, with no banner or push.
    notify: () => undefined,
    now: Date.now
  })
  // Custom build (hq-promises): the owner's promises into Notes — the ledger's or, until it is on, the scout's.
  startHqPromises(store, runtime)
  // Custom build (hq-open-loops): who waits on whom in Slack and ClickUp, found without a model.
  startHqOpenLoops(store, runtime)
  // Custom build (hq-people): pulse people get their Slack/ClickUp ids and role from HQ's org matrix.
  setHqAliasesSource(() => store.getSettings().hqPath ?? null)
  startHqPeopleSync({
    hqPath: () => store.getSettings().hqPath ?? null,
    listPeople: () => runtime.pulseListPeople(),
    upsertPerson: (input) => runtime.pulseUpsertPerson(input)
  })
  // Custom build (hq-remind): and people who have not answered for two working days.
  startHqWaitingBells({
    listOpen: () => runtime.pulseListWaitings({ status: 'open' }),
    listHeld: () => hqHeldAnswers(runtime),
    personName: (id) => runtime.pulseListPeople().find((person) => person.id === id)?.name ?? null,
    sync,
    onChanged: onPulseChanged,
    now: Date.now,
    // Custom build (hq-plus-person-replies): answers the routing rule is judging, or left with a reason.
    // Why (owner 09.11): an answer is held while it is sorted, at most HQ_REPLY_HOLD_MS — a thanks
    // («спасибо, всё супер») popped as «Pass to chat» before the model read it as nobody's work.
    replyNote: (waiting) => {
      const note = (!holdWaiting(waiting) ? getHqReplyRouting()?.note(waiting) : null) ?? {
        hold: false,
        why: null
      }
      return hqAnswerByHand(waiting) ? { ...note, hold: false, byHand: true } : note
    }
  })
  // Custom build (hq-clickup-waiting): answers to questions asked in ClickUp comments, the same way.
  const recordClickUpReply = hqForwardingRecordReply(store, runtime)
  startHqClickUpWaitingReplies(() => {
    const reader = clickUpTaskReader()
    const clickUpTaskIds = new Map<string, string>()
    return {
      reviews: (since) =>
        hqWaitingReviews(
          runtime,
          routerScopeReader(runtime, () => store.getSettings().hqPath),
          since
        ),
      listOpen: () => runtime.pulseListWaitings({ status: 'open' }),
      taskId: async (ref, workspaceId) => {
        const key = JSON.stringify([workspaceId, ref])
        const known = clickUpTaskIds.get(key)
        if (known) {
          return known
        }
        const task = await reader.getTask(ref)
        const id = task && task.workspaceId === workspaceId ? task.id : null
        if (id) {
          clickUpTaskIds.set(key, id)
        }
        return id
      },
      listComments: reader.bind(listWaitingTaskComments),
      listReplies: reader.bind(listWaitingReplies),
      viewer: reader.viewer,
      ownAccounts: () => hqOwnClickUpAccounts(store.getSettings().hqPath),
      accountCurrent: reader.current,
      checks: () => runtime.pulseClickUpChecks(),
      chat: reader.bind(getClickUpChat),
      recipientName: (id) =>
        runtime.pulseListPeople().find((person) => person.id === id)?.name ?? null,
      clickUpUserId: (personId) =>
        runtime.pulseListPeople().find((person) => person.id === personId)?.clickupUserId ?? null,
      // Custom build (hq-feed-mechanical): in the mechanical feed each answer goes to its chat as it lands.
      recordReply: recordClickUpReply,
      observe: slackLedger.seenClickUp,
      mechanical: () => hqFeedMechanical(store.getSettings()),
      // Why three days (as Slack's): a closed question keeps the comment it took while it is fresh.
      listTaken: () =>
        runtime
          .pulseListWaitings({ direction: 'on-them' })
          .filter(
            (waiting) =>
              waiting.status !== 'open' && (waiting.resolvedAt ?? 0) > Date.now() - 3 * 86_400_000
          ),
      // Codex 03.12: claims survive a restart — an older comment a waiting took is in the change feed.
      listClaims: () =>
        runtime
          .pulseListWaitingReplyClaims(Date.now() - 30 * 86_400_000)
          .filter((claim) => claim.link.includes('app.clickup.com'))
    }
  })

  let timer: ReturnType<typeof setTimeout> | null = null
  // Custom build (p1c-feed-delta): the union of what the writes in the window touched (null — unknown),
  // so a screen rereads only what may have changed.
  let touched: Set<PulseEntity> | null = new Set()
  onPulseChanged((change) => {
    if (!change.entities) {
      touched = null
    } else if (touched) {
      for (const entity of change.entities) {
        touched.add(entity)
      }
    }
    if (timer) {
      return
    }
    timer = setTimeout(() => {
      timer = null
      const entities = touched ? [...touched] : null
      touched = new Set()
      broadcastChanged({ entities })
    }, BROADCAST_DEBOUNCE_MS)
  })

  ipcMain.handle(
    'pulseBell:brainAvailable',
    (_event, room: unknown) => !!corporate && room === corporate.room && corporate.authorized()
  )
  ipcMain.handle(
    'pulseBell:brainStep',
    async (_event, room: unknown, work: unknown, question: unknown, page: unknown) => {
      if (
        !corporate ||
        typeof room !== 'string' ||
        room !== corporate.room ||
        typeof page !== 'number'
      ) {
        return null
      }
      const linked = () =>
        runtime
          .pulseHeadquarters(room)
          .cards.find((c) => c.workId === work && !c.review)
          ?.questions.find((q) => q.id === question)?.clickupTask
      const task = linked()
      if (!task) {
        return null
      }
      const snapshot = await readBrainStep(corporate, room, task, page)
      return snapshot && linked() === task ? snapshot : null
    }
  )
  ipcMain.handle('pulseBell:reviewWork', (_event, input: unknown) => runtime.pulseReviewWork(input))
  ipcMain.handle('pulseBell:list', (): Promise<PulseInboxItem[]> => runtime.pulseReadInbox(false))
  ipcMain.handle('pulseBell:markRead', (_event, ids: unknown, refs: unknown) => {
    for (const [at, id] of (Array.isArray(ids) ? ids : []).entries()) {
      if (typeof id === 'string') {
        const ref: unknown = Array.isArray(refs) ? refs[at] : null
        runtime.pulseMarkInboxRead(id, typeof ref === 'string' ? ref : null)
      }
    }
  })
  ipcMain.handle('pulseBell:markDone', (_event, id: unknown, action: unknown, ref: unknown) => {
    if (typeof id === 'string') {
      runtime.pulseMarkSeenInboxDone(
        id,
        typeof action === 'string' ? action : undefined,
        typeof ref === 'string' ? ref : null
      )
    }
  })
  ipcMain.handle('pulseBell:syncKind', (_event, kind: unknown, items: unknown) => {
    if (typeof kind !== 'string' || !RENDERER_SYNCED_PULSE_BELL_KINDS.includes(kind)) {
      return
    }
    sync(kind, readPulseBellInputs(items))
  })
}
