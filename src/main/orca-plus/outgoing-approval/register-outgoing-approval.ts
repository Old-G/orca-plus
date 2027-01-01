// Custom build (outgoing-approval): wires the gate into the hook server, the bell and the renderer.
// The gate opens its own connection to orca-plus-pulse.db so approving a draft never joins the runtime
// surface that RPC and the CLI reach.
import type { PhoneDecision } from '../pulse/pulse-decisions'
import { bindBoardHost, boardGrant, heldIds } from './board-review'
import { ipcMain } from 'electron'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  OUTGOING_APPROVAL_BELL_KIND,
  outgoingApprovalBellItem,
  type OutgoingApprovalContext
} from '../../../shared/outgoing-approval/outgoing-approval-bell'
import type { PulseApprovalOutcome, PulseDraft } from '../../../shared/pulse-types'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readHqSlackScoutIndex } from '../../hq-today/hq-slack-scout-index'
import { PulseDb, pulseDbPath } from '../pulse/pulse-db'
import { outgoingApprovalHqPath } from './outgoing-approval-hq-config'

export { bindOutgoingApprovalHqPath } from './outgoing-approval-hq-config'
import {
  NO_OUTGOING_APPROVAL_OPTIONS,
  readOutgoingApprovalChoice,
  type OutgoingApprovalChoice,
  type OutgoingApprovalOptions
} from '../../../shared/outgoing-approval/outgoing-approval-options'
import { describeOutgoingDraft, type OutgoingContextSources } from './outgoing-approval-context'
import { OutgoingApprovalGate } from './outgoing-approval-gate'
import { settleAgentDraft } from './outgoing-permission-delivery'
import { refuseWhilePhoneSends } from './phone-draft-send'
import { registerPermissionAnswer } from './register-permission-answer'
import { bindOwnCalls, isOwnGateDraft, runOwnCall } from './outgoing-own-calls'
import { bindOutgoingGateEndpoint } from './outgoing-gate-endpoint'
import { createOutgoingGateRequestHandler } from './outgoing-gate-http'
import { gitRepoOfCwd, recordOutgoingSent } from './outgoing-sent-recorder'
import { createHqChatProjects } from '../../hq-journal/hq-chat-project'
import { getHqJournalService } from '../../hq-journal/hq-journal-service'
import { backfillLegacySentContext } from './outgoing-sent-history'
import { createUnnamedSweep, NAME_LATER_SLACK_MS, slackOrLedgerName } from './outgoing-name-later'
import { getClickUpChatChannelName } from '../../clickup/clickup-chat-destination'
import { clickUpTaskRef, lastChatTask } from './outgoing-task-sources'
import {
  decideOutgoingCall,
  outgoingApprovalOptions,
  type OutgoingDecideDeps
} from './outgoing-approval-decide'
import { approveByStandingRule, standingRuleLookup } from './outgoing-standing-rule-flow'
import { postApprovedAsOwner } from './outgoing-owner-post'
import { createOutgoingWorkPlans } from './outgoing-work'
import { hqRouterChats } from '../../hq-today/hq-router-chats'
import type { OrcaPlusAutoApprove } from '../../../shared/outgoing-approval/outgoing-auto-approve'
import { createHeldRunNotices } from '../../automations/observation/automation-run-approval-hold'
import { autoApproveBySettings } from './outgoing-auto-approve-journal'
import { createOutgoingJudge, type JudgeText } from './outgoing-judge'
import { untaggedClickUpNudge } from './outgoing-untagged-nudge'
import { bindChatsAtCard } from '../waiting-replies/message-at-next-step'

const SWEEP_INTERVAL_MS = 30_000
// Why: the card waits this long for names at most; the agent is held either way.
const DESCRIBE_TIMEOUT_MS = 3_000
// Why: Slack and the chat records are up by then, so older approvals can be named.
const BACKFILL_DELAY_MS = 30_000
const BACKFILL_DECISIONS = 100
const OUTCOMES: readonly PulseApprovalOutcome[] = ['approved', 'edited', 'rejected']

type DecidedListener = (decided: PulseDraft, outcome: PulseApprovalOutcome) => void
const decidedListeners = new Set<DecidedListener>()

/** Custom build (HX T2c): the fallback of a naming that failed or timed out, told apart by identity. */
const UNNAMED: OutgoingApprovalContext = Object.freeze({})

function withTimeout<T>(promise: Promise<T>, fallback: T): Promise<T> {
  return Promise.race([
    promise.catch(() => fallback),
    new Promise<T>((resolve) => {
      const timer = setTimeout(() => resolve(fallback), DESCRIBE_TIMEOUT_MS)
      timer.unref?.()
    })
  ])
}

/** Custom build (hq-reply-tone): how the owner answered a held call, for HQ to learn from. */
export function onOutgoingApprovalDecided(listener: DecidedListener): () => void {
  decidedListeners.add(listener)
  return () => decidedListeners.delete(listener)
}

export function registerOutgoingApproval(
  runtime: OrcaRuntimeService,
  readSettings: () => { orcaPlusAutoApprove?: Partial<OrcaPlusAutoApprove> | null } = () => ({}),
  /** Custom build (approve-judge): one short run of a small model; without it every held call gets a card. */
  judgeText?: JudgeText
): void {
  let db: PulseDb | null = null
  const pulseDb = (): PulseDb =>
    (db ??= new PulseDb(pulseDbPath(getAppEnvironment().getPath('userData'))))
  const workspaceOf = (agentSessionId: string): string | null =>
    runtime.parts.host.openedAgentSessionRecordStore()?.getRecord(agentSessionId)?.location
      .workspaceId ?? null
  // Custom build (hq-request-ledger): approvals and the recorder name the chat's HQ project.
  const projects = createHqChatProjects(
    async () => (await getHqJournalService()?.sources()) ?? null
  )
  const contexts = new Map<string, OutgoingApprovalContext>()
  const peerName = (id: string): string | null => pulseDb().slackPeerName(id)
  const sources: OutgoingContextSources = {
    // Custom build (approve-slack-names): what Slack cannot name, the ledger may.
    slackName: slackOrLedgerName(peerName),
    scout: async () => {
      const path = outgoingApprovalHqPath()
      return path ? readHqSlackScoutIndex(path) : null
    },
    chatName: (id) =>
      runtime.parts.host.openedAgentSessionRecordStore()?.getRecord(id)?.conversationName ?? null,
    lastTask: (id) => lastChatTask(pulseDb(), id),
    slackSource: (channel, threadTs) => pulseDb().slackSourceMessage(channel, threadTs),
    clickUpTask: clickUpTaskRef,
    clickUpChatName: getClickUpChatChannelName
  }
  // Custom build (router v2 T1): the works a card offers, once per card.
  const works = createOutgoingWorkPlans({
    router: () => pulseDb().router,
    chats: () => hqRouterChats(runtime, Date.now(), null),
    title: (id) =>
      runtime.parts.host.openedAgentSessionRecordStore()?.getRecord(id)?.conversationName ?? null
  })
  // Why: a card restored after a restart was never named in this run.
  const contextOf = async (draft: PulseDraft): Promise<OutgoingApprovalContext> => {
    const kept = contexts.get(draft.id)
    if (kept) {
      return kept
    }
    const described = await withTimeout(describeOutgoingDraft(draft, sources), {})
    // Why again: the slow sweep may have named it meanwhile, and it tries each card only once.
    const named = contexts.get(draft.id) ?? described
    contexts.set(draft.id, named)
    return named
  }
  const noticeHeldRuns = createHeldRunNotices(
    () => runtime.parts.host.requireStore().listAutomationRuns(),
    (automationId) => {
      const selector = runtime.parts.host.requireStore().automationChangeSelector(automationId)
      runtime.parts.events.notifyAutomationsChanged({
        reason: 'run',
        ...(selector ? { selector } : {})
      })
    }
  )
  const syncBell = (): void => {
    try {
      const pending = gate.pending()
      // Custom build (HX T2c): a call an «Always for this» rule approves gets no card.
      const cards = gate.pendingCards()
      runtime.pulseSyncInboxKind(
        OUTGOING_APPROVAL_BELL_KIND,
        cards.map((draft) => outgoingApprovalBellItem(draft, contexts.get(draft.id)))
      )
      const live = new Set(pending.map((draft) => draft.id))
      for (const id of contexts.keys()) {
        if (!live.has(id)) {
          contexts.delete(id)
        }
      }
      works.keep(live)
      noticeHeldRuns(pending)
    } catch (error) {
      console.warn('[outgoing-approval] bell sync failed:', error)
    }
  }
  // Custom build (approve-slack-names): a card Slack did not name in time gets a second, slower try.
  const nameUnnamedLater = createUnnamedSweep({
    describe: (draft, slackName) => describeOutgoingDraft(draft, { ...sources, slackName }),
    slackName: slackOrLedgerName(peerName, NAME_LATER_SLACK_MS),
    pending: () => gate.pending(),
    known: (draftId) => contexts.get(draftId),
    keep: (draftId, context) => contexts.set(draftId, context),
    openCards: () => runtime.pulseListInbox(false, { kind: OUTGOING_APPROVAL_BELL_KIND }),
    setBody: (cardId, body) => runtime.pulseSetInboxBody(cardId, body)
  })
  // Why: a card is raised once and never rewritten, so a new call is named before its card appears.
  let describing = Promise.resolve()
  const describeThenSync = (): void => {
    describing = describing
      .then(async () => {
        for (const draft of gate.pending()) {
          const namedNow = !contexts.has(draft.id)
          if (namedNow) {
            // Why: the owner decides synchronously; the rooms are read while his card appears.
            await projects.read({ sessionId: draft.call?.agentSessionId ?? null })
            const named = await withTimeout(describeOutgoingDraft(draft, sources), UNNAMED)
            contexts.set(draft.id, named)
            // Custom build (HX T2c): a call not named in time may have a task it belongs to — card.
            if (named === UNNAMED) {
              gate.dropStandingRule(draft.id)
            }
          }
          // Why: only a call named just now is known to have no task; one the slow sweep named
          // earlier may predate its chat's task, so it gets its card rather than hang without one.
          const rule = gate.standingRuleOf(draft.id)
          if (rule && namedNow) {
            approveByStandingRule({ decideDeps, gate, decide, db: pulseDb }, draft.id, rule)
          } else if (rule) {
            gate.dropStandingRule(draft.id)
          }
        }
      })
      .catch((error: unknown) => console.warn('[outgoing-approval] naming failed:', error))
      .then(syncBell)
      .then(nameUnnamedLater)
  }
  const gate = new OutgoingApprovalGate({
    db: pulseDb,
    onChanged: describeThenSync,
    nudge: untaggedClickUpNudge(() => pulseDb().listPeople()),
    // Custom build (HX T2c): the owner's «Always for this» rules.
    standingRule: standingRuleLookup(pulseDb),
    autoApprove: autoApproveBySettings(readSettings, (call) => pulseDb().chatMovedMessage(call)),
    ...(judgeText ? { judge: createOutgoingJudge(judgeText, readSettings) } : {})
  })
  bindOwnCalls({ db: pulseDb, onChanged: describeThenSync })
  bindChatsAtCard((sessionId) => gate.holdsChat(sessionId))
  // Custom build (hq-request-ledger): every message a call sent, held or not, into the ledger.
  const recordSent = async (report: Parameters<typeof recordOutgoingSent>[1]): Promise<void> => {
    await recordOutgoingSent(
      { db: pulseDb, repoOfCwd: gitRepoOfCwd, projectOf: projects.read, now: Date.now },
      report
    )
  }
  const decideDeps: OutgoingDecideDeps = {
    gate,
    context: (id) => contexts.get(id),
    workspaceOf,
    projectOf: projects.now,
    decisions: (limit) => pulseDb().listDecisions({ kind: 'approval', limit }),
    waitings: () => pulseDb().listWaitings(),
    workPlan: works.planOf,
    // Custom build (slack-owner-post): an approved Slack send goes out as the owner.
    ownerPost: (decided, release) => postApprovedAsOwner(decided, release, { record: recordSent }),
    saveRule: (rule) => pulseDb().outgoingRules.add(rule)
  }
  function decide(
    id: string,
    outcome: PulseApprovalOutcome,
    text: string | undefined,
    choice: OutgoingApprovalChoice,
    by: { ruleId: string } | null = null,
    phone?: PhoneDecision
  ): void {
    const result = decideOutgoingCall(decideDeps, id, outcome, text, choice, by, phone)
    const { decided, outcome: recorded } = result
    const release = isOwnGateDraft(decided) ? gate.takeOwnRelease(id) : null
    // Why: the released hook answers on the next microtasks; followers run after it has gone out.
    setImmediate(() => {
      if (release && recorded !== 'rejected') {
        void runOwnCall(pulseDb(), decided, release).catch((error: unknown) =>
          console.warn('[outgoing-approval] own call failed:', error)
        )
      }
      for (const listener of decidedListeners) {
        try {
          listener(decided, recorded)
        } catch (error) {
          console.warn('[outgoing-approval] decided listener failed:', error)
        }
      }
    })
  }
  const restored = heldIds(() => gate.pending())
  bindBoardHost({
    db: pulseDb,
    ...registerPermissionAnswer(pulseDb),
    pending: () => gate.pendingCards(),
    context: decideDeps.context,
    work: works.planOf,
    options: (draft) =>
      outgoingApprovalOptions(draft, decideDeps.context(draft.id) ?? {}, decideDeps),
    name: async (id) => {
      // Why the last run's cards only: naming a new call here would skip its rule check.
      const draft = restored.has(id) && gate.pendingCards().find((held) => held.id === id)
      if (draft) {
        await contextOf(draft)
      }
    },
    decide: (id, outcome, body, choice, phone) => decide(id, outcome, body, choice, null, phone),
    review: (cmd) => runtime.pulseReviewWork(cmd)
  })
  ipcMain.handle('pulseBell:boardGrant', (_event, ...args: unknown[]) =>
    boardGrant(pulseDb, ...args)
  )
  agentHookServer.setOutgoingGateHandler(createOutgoingGateRequestHandler(() => gate, recordSent))
  bindOutgoingGateEndpoint(() => agentHookServer.endpointFilePath)
  const sweep = setInterval(() => {
    try {
      gate.sweepAbandoned()
    } catch (error) {
      console.warn('[outgoing-approval] sweep failed:', error)
    }
  }, SWEEP_INTERVAL_MS)
  sweep.unref?.()
  // Why: cards from the last run come back for calls whose hooks reconnect; the sweep drops the rest.
  syncBell()
  // Custom build (hq-sent-history): approvals whose card showed a bare id get named once.
  const backfill = setTimeout(() => {
    // Custom build (approve-slack-names): a card restored unnamed gets its slow try once chats are up.
    nameUnnamedLater()
    const pulse = pulseDb()
    backfillLegacySentContext(
      pulse.listDecisions({ kind: 'approval', limit: BACKFILL_DECISIONS }),
      {
        getDraft: (id) => pulse.getDraft(id),
        approvalCards: (since) =>
          pulse.listInbox({ includeDone: true, kind: OUTGOING_APPROVAL_BELL_KIND, since }),
        describe: (draft) => withTimeout(describeOutgoingDraft(draft, sources), {}),
        workspaceOf,
        save: (id, context) => pulse.setDecisionContext(id, context)
      }
    ).catch((error: unknown) => console.warn('[outgoing-approval] history naming failed:', error))
  }, BACKFILL_DELAY_MS)
  backfill.unref?.()

  // Custom build (outgoing-venue): what the card offers beside Approve.
  ipcMain.handle(
    'outgoingApproval:options',
    async (_event, id: unknown): Promise<OutgoingApprovalOptions> => {
      const draft = typeof id === 'string' ? gate.pending().find((held) => held.id === id) : null
      return draft
        ? outgoingApprovalOptions(draft, await contextOf(draft), decideDeps)
        : NO_OUTGOING_APPROVAL_OPTIONS
    }
  )

  // Custom build (hq-plus-side-blocks): a draft an agent left with `orca pulse draft add` — no held
  // call behind it, nothing sends it. Only the owner's window settles it: handed on or not needed.
  ipcMain.handle('outgoingApproval:settleAgentDraft', (_event, id: unknown, outcome: unknown) => {
    if (typeof id !== 'string' || (outcome !== 'approved' && outcome !== 'rejected')) {
      throw new Error('outgoingApproval:settleAgentDraft needs a draft id and approved or rejected')
    }
    refuseWhilePhoneSends(id)
    settleAgentDraft(pulseDb(), id, outcome)
  })

  ipcMain.handle(
    'outgoingApproval:decide',
    (_event, id: unknown, outcome: unknown, text: unknown, choice: unknown): true => {
      const known = OUTCOMES.find((candidate) => candidate === outcome)
      if (typeof id !== 'string' || !known) {
        throw new Error('outgoingApproval:decide needs a draft id and an outcome')
      }
      const words = typeof text === 'string' ? text : undefined
      decide(id, known, words, readOutgoingApprovalChoice(choice))
      return true
    }
  )
}
