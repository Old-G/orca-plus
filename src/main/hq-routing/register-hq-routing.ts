/* eslint-disable max-lines -- Why: the router mode adds a few lines to a file at the limit; split it when it next grows */
import { hqAnswerMayForward, hqRouterMayForward } from '../hq-today/hq-router-mode'
import { incomingManual, holdWaiting, holdAnswer } from '../hq-today/hq-incoming-hold'
// Custom build (hq-plus-routing): starts HQ+'s routing — HQ/routing.yaml read and carried out every
// five minutes, and `orca hq route` for a look or a run by hand.
import { readFile } from 'node:fs/promises'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { listHqProjectPages } from '../hq-project-pages/hq-project-pages'
import { deliverToNativeChat } from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { launchHqBackgroundChat, openHqChatWithFullAccess } from '../hq-today/hq-background-chat'
import { claudeActiveFreePercent } from '../../shared/claude-limit-guard'
import { createHqRouting, provideHqRouting } from './hq-routing'
import { createHqMergeSlots, provideHqMergeSlots } from './hq-merge-slot'
import { createHqReplyRouting, HQ_REPLY_HOLD_MS, provideHqReplyRouting } from './hq-routing-replies'
import { parseHqRouting } from './hq-routing-rules'
import { resolveHqDmProjectRules } from './hq-dm-project-rules'
import { join } from 'node:path'
import { HQ_ROUTING_FILE } from '../../shared/hq-routing'
import { HQ_JOURNAL_UNASSIGNED } from '../../shared/hq-journal'
import { onPulseChanged, emitPulseChanged } from '../orca-plus/pulse/pulse-change-events'
import { hqWaitingRouterSent, passHqWaitingReply } from '../hq-today/hq-waiting-reply-pass'
import { generateHqText } from '../hq-today/hq-task-questions'
import { getHqJournalService } from '../hq-journal/hq-journal-service'
import { hqPlaceOf } from '../hq-journal/hq-journal-rooms'
import { hqLadderReport, provideHqLadderReport } from './hq-ladder-report'
import { claudeBackgroundAllows } from '../claude-limit-guard/claude-background-gate'
import {
  hqAutomaticReplyDelivery,
  hqDeliverToClosedAsker
} from '../hq-today/register-hq-reply-forward'
import { readHqAutonomyConfig } from './hq-autonomy-file'
import { hqFeedMechanical } from '../../shared/hq-feed-mode'
import { hqMarkAnswerDelivered } from '../hq-today/hq-ai-marks-deps'
import { runHqReopenChatOnDesktop } from '../hq-today/hq-request-on-desktop'
import { readHqFixerStart } from './hq-fixer-start-read'
import { hqCommitsOnOpenMr } from './hq-commits-open-mr'

const EVERY_MS = 5 * 60_000
const SENDER = 'hq-routing'
// Why: a new answer is judged soon after it lands, not on the next five-minute tick.
const REPLY_DEBOUNCE_MS = 3_000
// Custom build (hq-fix-start-retry): a chat that never started has a handful of rows; a started one shows its reply here.
const START_PAGE = 50
const REOPEN_TRIES = 15

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

async function git(cwd: string, args: string[]): Promise<string[]> {
  try {
    return (await gitExecFileAsync(args, { cwd })).stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

/** The branch holding the newest reviewed commit — the checked-out one when it is among them. */
async function baseBranch(repoPath: string, commits: readonly string[]): Promise<string | null> {
  const newest = commits.at(-1)
  if (!newest) {
    return null
  }
  const holding = await git(repoPath, ['branch', '--contains', newest, '--format=%(refname:short)'])
  const [current] = await git(repoPath, ['branch', '--show-current'])
  return current && holding.includes(current) ? current : (holding[0] ?? null)
}

export function registerHqRouting(
  store: Store,
  runtime: OrcaRuntimeService,
  rateLimits: RateLimitService
): void {
  const hqPath = (): string | null => store.getSettings().hqPath ?? null
  const routing = createHqRouting({
    enabled: () => store.getSettings().hqPlusJournalEnabled !== false,
    hqPath,
    readText,
    readAutonomy: (path) => readHqAutonomyConfig(path),
    pulse: {
      list: (query) => runtime.pulseListJournal(query),
      getEntry: (id) => runtime.pulseGetJournalEntry(id),
      record: (inputs) => runtime.pulseRecordJournal(inputs),
      noteSessions: (inputs) => runtime.pulseNoteSessions(inputs),
      releaseAddress: (sessionId, address, at) =>
        runtime.pulseReleaseSessionAddress(sessionId, address, at)
    },
    workspaceFor: async (project) => {
      const hq = hqPath()
      const page = hq
        ? (await listHqProjectPages(hq).catch(() => [])).find((entry) => entry.slug === project)
        : undefined
      const repo = page ? store.getRepo(page.repoId) : undefined
      return repo ? { repoId: repo.id, repoPath: repo.path, name: repo.displayName } : null
    },
    baseBranch,
    commitsOnOpenMr: hqCommitsOnOpenMr,
    launch: (target) => launchHqBackgroundChat(runtime, { kind: 'new-worktree', ...target }),
    limit: (sessionId) => openHqChatWithFullAccess(sessionId, SENDER, { runtime, store }),
    nameChat: async (sessionId, name) => {
      await runtime
        .openedAgentSessionRecordStore()
        ?.compareAndSetConversationName(sessionId, name, null)
        .catch(() => null)
    },
    deliver: (sessionId, prompt) => deliverToNativeChat(sessionId, prompt, SENDER),
    fixerStart: (sessionId) => readHqFixerStart(sessionId, START_PAGE),
    // Why: a chat that ended on its start failure may hold no live lease; reopened, it takes the task as a send does.
    redeliver: async (sessionId, prompt) => {
      if (await deliverToNativeChat(sessionId, prompt, SENDER)) {
        return true
      }
      const worktreeId = runtime.pulseGetSession(sessionId)?.worktreeId ?? null
      if (!worktreeId || !runHqReopenChatOnDesktop(sessionId, worktreeId).ok) {
        return false
      }
      for (let tries = 0; tries < REOPEN_TRIES; tries += 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, 1_000))
        if (await deliverToNativeChat(sessionId, prompt, SENDER)) {
          return true
        }
      }
      return false
    },
    freePercent: () => {
      const settings = store.getSettings()
      return claudeActiveFreePercent(
        rateLimits.usageReading('claude'),
        settings.activeClaudeManagedAccountIdsByRuntime?.host ??
          settings.activeClaudeManagedAccountId ??
          null
      )
    },
    now: Date.now,
    log: (message) => console.log('[hq-routing]', message)
  })
  // Custom build (hq-plus-person-replies): `person.reply` — answers to the chat that asked, or a card.
  const replies = createHqReplyRouting({
    listWaitings: () =>
      runtime
        .pulseListWaitings({ direction: 'on-them' })
        .filter((w) => !holdWaiting(w) && (!w.replyTs || hqAnswerMayForward(w))),
    everyWaiting: () => runtime.pulseListWaitings({ direction: 'on-them' }),
    changed: emitPulseChanged,
    judge: async (prompt) => {
      const hq = hqPath()
      if (!hq) {
        return null
      }
      const result = await generateHqText(
        prompt,
        { emptyResultName: 'reply verdict', operation: 'hq-reply-routing', model: 'haiku' },
        {
          settings: store.getSettings(),
          cwd: hq,
          getAgentEnvResolvers: () => runtime.getCommitMessageAgentEnvironmentResolvers()
        }
      )
      return result.ok ? result.text : null
    },
    pass: (waitingId, replyTs, prompt) =>
      passHqWaitingReply(
        {
          listOpen: () => runtime.pulseListWaitings({ status: 'open' }),
          ...hqAutomaticReplyDelivery,
          answerTarget: (id: string, ts: string) => runtime.pulseRouter().answerTarget(id, ts),
          // Router v3 T3: handoffs and Lead handovers (plan, reassign) followed.
          liveChat: (sessionId: string) => runtime.pulseRouter().liveChat(sessionId),
          markDelivered: (id, ts, skipped, to) =>
            void hqMarkAnswerDelivered(runtime, id, ts, skipped, to),
          // Owner 09.12: an answer the router already sent to a chat by itself is not passed again.
          routerSent: hqWaitingRouterSent((channel, ts) =>
            runtime.pulseRouter().sentMessage(channel, ts)
          ),
          log: (message) => console.log('[hq-routing]', message)
        },
        waitingId,
        replyTs,
        prompt
      ),
    // Custom build (pulse-wake, C2; T14c): the chat closed to wait — the one delivery order: reopen it,
    // its open Lead, the project's chat, a new chat from its handoff last.
    wake: hqDeliverToClosedAsker(runtime),
    // Custom build (hq-reply-owner-talk, owner 09.11): a thanks is handled as the card's Skip would.
    skip: (waitingId, replyTs, delivered, to) =>
      void (
        !holdAnswer(waitingId, replyTs) &&
        hqMarkAnswerDelivered(runtime, waitingId, replyTs, !delivered, to)
      ),
    address: (sessionId) => runtime.pulseGetSession(sessionId)?.address ?? null,
    asked: (personId) => {
      const person = runtime.pulseListPeople().find((entry) => entry.id === personId)
      return person
        ? { slackUserId: person.slackUserId, clickupUserId: person.clickupUserId }
        : null
    },
    roomOf: async (project) => {
      const journal = getHqJournalService()
      return journal ? hqPlaceOf(await journal.sources(), { project }).room : HQ_JOURNAL_UNASSIGNED
    },
    personName: (id) => runtime.pulseListPeople().find((person) => person.id === id)?.name ?? null,
    pulse: {
      list: (query) => runtime.pulseListJournal(query),
      record: (inputs) => runtime.pulseRecordJournal(inputs)
    },
    now: Date.now,
    log: (message) => console.log('[hq-routing]', message)
  })
  provideHqReplyRouting(replies)
  provideHqLadderReport((since) =>
    hqLadderReport(
      {
        hqPath,
        readText,
        list: (query) => runtime.pulseListJournal(query),
        countBySource: (kind, from) => runtime.pulseCountJournalBySource(kind, from)
      },
      since
    )
  )
  const routeReplies = async (dryRun: boolean, since?: number) => {
    const hq = hqPath()
    // Custom build (hq-feed-mechanical): answers go to their chats as they land, no model sorts them.
    if (
      !hq ||
      store.getSettings().hqPlusJournalEnabled === false ||
      incomingManual() ||
      !hqRouterMayForward() ||
      hqFeedMechanical(store.getSettings())
    ) {
      return { actions: [], problems: [] as string[] }
    }
    const rules = parseHqRouting(await readText(join(hq, HQ_ROUTING_FILE)))
    const actions = await replies.route(rules.replies, { dryRun, since })
    // Why: an answer the bell held while it was judged must show once the hold is over.
    if (!dryRun && actions.some((action) => action.kind === 'wait')) {
      setTimeout(emitPulseChanged, HQ_REPLY_HOLD_MS).unref?.()
    }
    return { actions, problems: rules.problems }
  }
  // T18: routing's own pass is off in the mechanical feed, and its lines outlived their questions.
  const settleReplies = (): unknown =>
    store.getSettings().hqPlusJournalEnabled !== false && replies.settle()
  let replying: Promise<unknown> | null = null
  const replyPass = (): void => {
    if (replying) {
      return
    }
    replying = routeReplies(false)
      .catch((error: unknown) => console.warn('[hq-routing] replies failed:', error))
      .finally(() => {
        replying = null
      })
  }
  // Custom build (hq-fix-now-all): a slot a chat never gave back frees itself after half an hour.
  provideHqMergeSlots(createHqMergeSlots({ now: Date.now, holdMs: 30 * 60_000 }))
  provideHqRouting({
    run: async (options = {}) => {
      const result = await routing.run(options)
      if (options.report) {
        return result
      }
      const answered = await routeReplies(options.dryRun === true, options.since)
      return {
        ...result,
        replies: answered.actions,
        problems: [...new Set([...result.problems, ...answered.problems])]
      }
    }
  })
  // Custom build (hq-dm-default-project): routing.yaml's DM projects, in the ledger before its next read.
  const syncDmRules = async (): Promise<void> => {
    const hq = hqPath()
    if (!hq || store.getSettings().hqPlusJournalEnabled === false) {
      return
    }
    const routing = parseHqRouting(await readText(join(hq, HQ_ROUTING_FILE)))
    // Why: a file caught half-saved would wipe every DM rule until the next pass.
    if (routing.problems.some((problem) => problem.startsWith('routing.yaml'))) {
      return
    }
    const { rules, unknown } = resolveHqDmProjectRules(
      routing.dmProjects,
      runtime.pulseListPeople()
    )
    if (runtime.pulseReplaceLedgerDmRules(rules) && unknown.length > 0) {
      console.warn(`[hq-routing] intake.project: no Slack id for ${unknown.join(', ')}`)
    }
  }
  void syncDmRules().catch((error: unknown) => console.warn('[hq-routing] DM rules failed:', error))
  const tick = (): void => {
    void syncDmRules().catch((error: unknown) =>
      console.warn('[hq-routing] DM rules failed:', error)
    )
    settleReplies()
    if (!claudeBackgroundAllows('HQ routing')) {
      return
    }
    void routing.run().catch((error: unknown) => console.warn('[hq-routing] run failed:', error))
    replyPass()
  }
  const timer = setInterval(tick, EVERY_MS)
  timer.unref?.()
  let soon: ReturnType<typeof setTimeout> | null = null
  onPulseChanged(() => {
    if (soon) {
      clearTimeout(soon)
    }
    soon = setTimeout(() => {
      soon = null
      settleReplies()
      if (claudeBackgroundAllows('HQ routing')) {
        replyPass()
      }
    }, REPLY_DEBOUNCE_MS)
    soon.unref?.()
  })
}
