import { withIncomingOrigin } from './hq-incoming-origin'
import { incomingSlackAccount } from './hq-incoming-source-account'
import { holdAnswer } from './hq-incoming-hold'
// Custom build (hq-waiting-replies, slack-reply-reader, hq-reply-approve): everything between a
// question a chat asked and the answer reaching it — the scout's files, Orca+'s own Slack reads, and
// the owner's Pass / Skip on each answer.
import { join } from 'node:path'
import { ipcMain } from 'electron'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { HqWaitingReplyPassResult } from '../../shared/hq-waiting-reply-bell'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import { onPulseChanged } from '../orca-plus/pulse/pulse-change-events'
import { waitingReplyDelivery } from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { createSlackReadApi, createSlackReaderCache } from '../slack/slack-reader-api'
import { getSlackReaderStatus, withSlackReader } from '../slack/slack-reader'
import {
  hqReplyPickPrompt,
  hqReplyRelevancePrompt,
  parseHqReplyPick,
  parseHqReplyRelevance,
  startHqSlackWaitingReplies
} from './hq-slack-waiting-replies'
import { hqDmTalkFiles } from './hq-dm-owner-talk-store'
import { hqAnswersNoneModel } from './hq-one-case-model'
import { hqLetGoFile, type HqLetGo } from './hq-waiting-let-go'
import { hqMessageCards, hqSlackAccount } from './hq-waiting-message-card'
import { generateHqText } from './hq-task-questions'
import { startHqWaitingReplyRelay } from './hq-waiting-reply-relay'
import {
  hqWaitingRouterSent,
  passHqWaitingReply,
  skipHqWaitingReply
} from './hq-waiting-reply-pass'
import { routerScopeReader } from './hq-router-source'
import { hqWaitingReviews } from './hq-waiting-review'
import { registerHqSlackIntake } from './register-hq-slack-intake'
import { hqForwardingRecordReply } from './register-hq-reply-forward'
import { hqDmRequestsOn } from '../../shared/hq-dm-requests-on'
import { hqFeedMechanical } from '../../shared/hq-feed-mode'
import { hqWaitingAgreeReactions } from '../../shared/hq-waiting-replies'
import { passHqMarkedAnswer } from './hq-router-answer-by-hand'
import { hqPassableWaitings } from './hq-held-answers'
import { hqRouterAnswerFeedback } from './hq-router-feedback'
import { hqRouterFeedbackDeps, startHqRouterDoneFeedback } from './hq-router-feedback-deps'
import { hqMarkAnswerDelivered, startHqAiMarks } from './hq-ai-marks-deps'

/** The small model's two checks on a person's messages: whether they answer a question, and which of
 *  several open questions they answer. Shared by the reply reader and the ledger's answers. */
export function hqReplyJudges(
  store: Store,
  runtime: OrcaRuntimeService
): {
  isAnswer: (question: string, said: string) => Promise<boolean>
  pickAnswer: (questions: readonly string[], said: string) => Promise<number | null>
} {
  return {
    isAnswer: async (question, said) => {
      const hqPath = store.getSettings().hqPath
      if (!hqPath) {
        return true
      }
      const result = await generateHqText(
        hqReplyRelevancePrompt(question, said),
        { emptyResultName: 'reply check', operation: 'hq-slack-intake', model: 'haiku' },
        {
          settings: store.getSettings(),
          cwd: hqPath,
          getAgentEnvResolvers: () => runtime.parts.host.accounts.getCommitMessageAgentEnvironment()
        }
      )
      return result.ok ? parseHqReplyRelevance(result.text) : true
    },
    pickAnswer: async (questions, said) => {
      const hqPath = store.getSettings().hqPath
      if (!hqPath) {
        return null
      }
      const result = await generateHqText(
        hqReplyPickPrompt(questions, said),
        { emptyResultName: 'reply pick', operation: 'hq-slack-intake', model: 'haiku' },
        {
          settings: store.getSettings(),
          cwd: hqPath,
          getAgentEnvResolvers: () => runtime.parts.host.accounts.getCommitMessageAgentEnvironment()
        }
      )
      return result.ok ? parseHqReplyPick(result.text, questions.length) : null
    }
  }
}

export function registerHqWaitingReplies(store: Store, runtime: OrcaRuntimeService): void {
  const listOpen = () => runtime.pulseListWaitings({ status: 'open' })
  const people = () => runtime.pulseListPeople()
  // Custom build (hq-feed-mechanical): in the mechanical feed each answer goes to its chat as it lands.
  const recordReply = hqForwardingRecordReply(store, runtime)
  const readsSlackItself = (): boolean => {
    const reader = getSlackReaderStatus()
    return reader.connected && !reader.error
  }

  startHqWaitingReplyRelay({
    hqPath: () => store.getSettings().hqPath ?? null,
    listOpen,
    personName: (id) => people().find((person) => person.id === id)?.name ?? null,
    recordReply,
    readsSlackItself,
    onChanged: onPulseChanged
  })

  const cache = createSlackReaderCache()
  const userData = getAppEnvironment().getPath('userData')
  const ownerTalk = hqDmTalkFiles(userData)
  const letGo: HqLetGo = {
    answersNone: hqAnswersNoneModel(store),
    cards: () => hqMessageCards(runtime, ownerTalk(hqSlackAccount()).read(), Date.now()),
    store: hqLetGoFile(join(userData, 'hq-waiting-let-go.json'))
  }
  startHqSlackWaitingReplies({
    reviews: (since) =>
      hqWaitingReviews(
        runtime,
        routerScopeReader(runtime, () => store.getSettings().hqPath),
        since
      ),
    listOpen,
    personSlackId: (id) => people().find((person) => person.id === id)?.slackUserId ?? null,
    knownName: (slackUserId) =>
      people().find((person) => person.slackUserId === slackUserId)?.name ?? null,
    read: (run) =>
      withSlackReader((token, owner) =>
        run(
          withIncomingOrigin(createSlackReadApi(token, owner, cache), {
            sourceAccount: incomingSlackAccount()
          })
        )
      ),
    recordReply,
    ...hqReplyJudges(store, runtime),
    letGo: () => (hqDmRequestsOn(store.getSettings()) ? letGo : undefined),
    mechanical: () => hqFeedMechanical(store.getSettings()),
    agreeReactions: () => hqWaitingAgreeReactions(store.getSettings()),
    // Why three days: a closed question keeps the answer it took while that answer is fresh.
    // Custom build (hq-plus-cards): an open one that already took an answer keeps it too (28.10: the
    // same message reached a second, older question after the owner had handled the first card).
    listTaken: () =>
      runtime
        .pulseListWaitings({ direction: 'on-them' })
        .filter((waiting) =>
          waiting.status === 'open'
            ? waiting.replyTs !== null
            : (waiting.resolvedAt ?? 0) > Date.now() - 3 * 86_400_000
        ),
    now: Date.now
  })
  const passDeps = {
    listOpen: () => hqPassableWaitings(runtime),
    ...waitingReplyDelivery,
    answerTarget: (id: string, ts: string) => runtime.pulseRouter().answerTarget(id, ts, true),
    answerEdited: (id: string, ts: string) => runtime.pulseRouter().answerEdited(id, ts),
    worktreeOf: (sessionId: string) => runtime.pulseGetSession(sessionId)?.worktreeId ?? null,
    // Router v3 T3: handoffs and Lead handovers (plan, reassign) followed.
    liveChat: (sessionId: string) => runtime.pulseRouter().liveChat(sessionId),
    markDelivered: (id: string, replyTs: string | undefined, skipped?: boolean, to?: string) =>
      void hqMarkAnswerDelivered(runtime, id, replyTs, skipped, to),
    // Owner 09.12: an answer the router already sent to a chat by itself is not passed again.
    routerSent: hqWaitingRouterSent((channel, ts) =>
      runtime.pulseRouter().sentMessage(channel, ts)
    ),
    log: (message: string) => console.log('[hq-waiting-replies]', message)
  }
  // Custom build (hq-slack-intake): 👾-marked messages, read with the same token and name cache; a 👾
  // on an answer passes it like the answer card's Pass (router v2 T7).
  // Custom build (router feedback R5a): each 👾 answer leaves a feed line, a passed one the ✅ and thanks.
  const feedback = hqRouterFeedbackDeps(runtime)
  registerHqSlackIntake(
    store,
    runtime,
    cache,
    async (waitingId, replyTs, place) => {
      // Why before passing: a passed waiting leaves the open list, and the line names what it asked.
      const waiting =
        runtime
          .pulseListWaitings({ direction: 'on-them' })
          .find((entry) => entry.id === waitingId) ?? null
      if (holdAnswer(waitingId, replyTs)) {
        return 'failed'
      }
      const outcome = await passHqMarkedAnswer(
        passDeps,
        waiting,
        waitingId,
        replyTs,
        place?.markedAfter ?? null
      )
      if (place && outcome !== 'by-hand' && !holdAnswer(waitingId, replyTs)) {
        await hqRouterAnswerFeedback(feedback, outcome, { waiting, place }).catch(
          (error: unknown) => console.warn('[hq-router] answer feedback failed:', error)
        )
      }
      return outcome
    },
    ownerTalk
  )
  startHqRouterDoneFeedback(runtime)
  // Owner 09.12: the 🤖 / ✅ on every Slack message a chat took, not only the router's own sends.
  startHqAiMarks(store, runtime, cache)
  const shownTs = (value: unknown): string | undefined =>
    typeof value === 'string' && value ? value : undefined
  ipcMain.handle(
    'hqWaitingReply:pass',
    async (
      _event,
      waitingId: unknown,
      replyTs: unknown,
      expectedSessionId?: unknown
    ): Promise<HqWaitingReplyPassResult> =>
      typeof waitingId === 'string' &&
      (expectedSessionId === undefined ||
        (typeof expectedSessionId === 'string' && !!expectedSessionId && !!shownTs(replyTs)))
        ? passHqWaitingReply({ ...passDeps, expectedSessionId }, waitingId, shownTs(replyTs))
        : { ok: false, reason: 'gone' }
  )
  ipcMain.handle(
    'hqWaitingReply:skip',
    (_event, waitingId: unknown, replyTs: unknown, delivered: unknown, to: unknown) => {
      if (typeof waitingId === 'string') {
        skipHqWaitingReply(
          passDeps,
          waitingId,
          shownTs(replyTs),
          delivered === true ? { to: typeof to === 'string' && to ? to : null } : false
        )
      }
    }
  )
}
