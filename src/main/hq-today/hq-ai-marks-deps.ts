// Custom build (owner 09.12): the 🤖 / ✅ record wired to Orca+ — pulse's slack_ai_marks, the owner's own
// Slack token (a bot is not in his DMs), the emoji name and the switch from the router's settings.
import { hqRouterOff } from '../../shared/hq-router-mode'
import type { PulseWaiting } from '../../shared/pulse-types'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { slackOwnerAck, slackOwnerReaction } from '../slack/slack-owner-actions'
import { createSlackReaderCache, type SlackReaderCache } from '../slack/slack-reader-api'
import { HQ_INTAKE_KIND } from '../../shared/hq-slack-intake'
import {
  hqAiTakenCard,
  hqAnswerCardDraft,
  hqCloseFinishedCards,
  type HqAiCardDeps
} from './hq-ai-marks-card'
import { hqOwnMessageFor } from './hq-own-message-deps'
import { HQ_INTAKE_SETTLED_ACTION, hqIntakeOwnerHandled } from './hq-slack-intake'
import { readHqSlackMessageDraft } from './hq-slack-message-draft'
import { hqAiPickWorth, type HqAiWorthDeps } from './hq-ai-marks-worth'
import { generateHqText } from './hq-task-questions'
import {
  createHqAiMarks,
  hqAiMarks,
  hqWaitingAnswerChat,
  hqWaitingAnswerMessages,
  installHqAiMarks,
  type HqAiMarks
} from './hq-ai-marks'
import { logHqRouterSlackOwner } from './hq-router-log'
import { hqExternalAnswerCard, installHqExternalCards } from './hq-external-card-deps'
import { hqRouterTakenMarkName } from './hq-router-taken'

const DONE_CHECK_MS = 60_000
const DECIDED_SINCE_MS = 8 * 24 * 60 * 60_000
// Why a day: a chat closed while Orca+ was off still gets its ✅; a ✅ Slack refused for a day is dropped.
const DONE_SINCE_MS = 24 * 60 * 60_000

/** Owner 10.12: the Router card of a message a chat took by itself — only while the router is on. */
export function hqAiCardDeps(
  store: Store,
  runtime: OrcaRuntimeService,
  cache: SlackReaderCache
): HqAiCardDeps {
  return {
    openCards: () => runtime.pulseListInbox(false, { kind: HQ_INTAKE_KIND }),
    add: (item) => void runtime.pulseAddInboxItem({ ...item, kind: HQ_INTAKE_KIND }),
    rewrite: (id, item) =>
      runtime.pulseSetInboxCard(id, {
        title: item.title,
        body: item.body ?? null,
        refId: item.refId ?? null
      }),
    chatTitle: (chat) => runtime.pulseRouter().chatName(chat),
    readDraft: (message, threadTs) => readHqSlackMessageDraft(cache, { ...message, threadTs }),
    own: hqOwnMessageFor(store, runtime),
    decided: (key) =>
      hqIntakeOwnerHandled(
        runtime.pulseListInbox(true, { kind: HQ_INTAKE_KIND, since: Date.now() - DECIDED_SINCE_MS })
      ).has(key),
    now: Date.now,
    warn: (message) => console.warn(message)
  }
}

/** Owner 10.12: the small model that tells a message giving the chat work from «привет» / «сделаем». */
export function hqAiWorthDeps(
  store: Store,
  runtime: OrcaRuntimeService,
  cache: SlackReaderCache
): HqAiWorthDeps {
  const own = hqOwnMessageFor(store, runtime)
  return {
    readText: async (message, threadTs) => {
      const draft = await readHqSlackMessageDraft(cache, { ...message, threadTs })
      const said = { channel: message.channel, ts: [message.ts] }
      // Router T1b: our own words give the chat no work — no 🤖.
      return draft && !(await own({ ...said, authorId: draft.authorSlackId })) ? draft.text : null
    },
    ask: async (prompt) => {
      const hqPath = store.getSettings().hqPath
      if (!hqPath) {
        return null
      }
      const result = await generateHqText(
        prompt,
        { emptyResultName: 'work check', operation: 'hq-slack-intake', model: 'haiku' },
        {
          settings: store.getSettings(),
          cwd: hqPath,
          getAgentEnvResolvers: () => runtime.parts.host.accounts.getCommitMessageAgentEnvironment()
        }
      )
      return result.ok ? result.text : null
    },
    warn: (message) => console.warn(message)
  }
}

export function hqAiMarksFor(
  store: Store,
  runtime: OrcaRuntimeService,
  cache: SlackReaderCache = createSlackReaderCache()
): HqAiMarks {
  const cardDeps = hqAiCardDeps(store, runtime, cache)
  const worthDeps = hqAiWorthDeps(store, runtime, cache)
  return createHqAiMarks({
    store: () => runtime.pulseRouter(),
    takenName: () => hqRouterTakenMarkName(store.getSettings()),
    react: (channel, ts, name, on) => slackOwnerReaction(channel, ts, name, on),
    ack: async (channel, ts) => {
      const result = await slackOwnerAck(channel, ts)
      logHqRouterSlackOwner('ack', result, { channel, ts })
      return result
    },
    now: Date.now,
    worth: (input) => hqAiPickWorth(worthDeps, input),
    closeCards: (mark, thanked) =>
      hqCloseFinishedCards(
        {
          openCards: cardDeps.openCards,
          close: (id) => runtime.pulseSettleInboxCard(id, HQ_INTAKE_SETTLED_ACTION),
          done: (channel, ts) =>
            thanked(channel, ts) && !!runtime.pulseRouter().aiMarkOf(channel, ts)?.doneAt,
          marked: (channel, ts) => runtime.pulseRouter().aiOwnerMarked(channel, ts)
        },
        mark
      ),
    card: (input) => {
      if (hqRouterOff(store.getSettings())) {
        return
      }
      void hqAiTakenCard(cardDeps, input).catch((error: unknown) =>
        console.warn('[hq-ai-marks] card not raised:', error)
      )
    }
  })
}

let slackCards: { store: Store; deps: HqAiCardDeps } | null = null

/** Owner 10.12: the Slack «✓ went to» card's deps for `orca chat send --source`; null while the router is
 *  off or before startup. */
export function hqAiSlackCards(): HqAiCardDeps | null {
  return slackCards && !hqRouterOff(slackCards.store.getSettings()) ? slackCards.deps : null
}

/** Installs the app's record and, once a minute, puts the ✅ on what the chats finished. */
export function startHqAiMarks(
  store: Store,
  runtime: OrcaRuntimeService,
  cache?: SlackReaderCache
): () => void {
  const marks = hqAiMarksFor(store, runtime, cache)
  installHqAiMarks(marks)
  const uninstallExternal = installHqExternalCards(store, runtime)
  slackCards = { store, deps: hqAiCardDeps(store, runtime, cache ?? createSlackReaderCache()) }
  let running = false
  const tick = (): void => {
    if (running) {
      return
    }
    running = true
    void marks
      .finish(Date.now() - DONE_SINCE_MS)
      .catch((error: unknown) => console.warn('[hq-ai-marks] done check failed:', error))
      .finally(() => {
        running = false
      })
  }
  const timer = setInterval(tick, DONE_CHECK_MS)
  timer.unref?.()
  return () => {
    clearInterval(timer)
    installHqAiMarks(null)
    uninstallExternal()
    slackCards = null
  }
}

/** A person's answer reached a chat: the 🤖 on its Slack messages. A skipped answer reached none. */
export function hqAiTakeAnswer(delivered: PulseWaiting | null): void {
  if (!delivered || delivered.replySkipped) {
    return
  }
  const chat = hqWaitingAnswerChat(delivered)
  const messages = hqWaitingAnswerMessages(delivered)
  // Owner 10.12: a ClickUp / GitLab / mail answer gets its own «✓ went to» card.
  if (chat && !messages[0]) {
    hqExternalAnswerCard(delivered, chat)
  }
  if (chat && messages[0]) {
    hqAiMarks()?.take(
      messages,
      chat,
      'answer',
      hqAnswerCardDraft(delivered, messages[0]),
      delivered.title
    )
  }
}

/** `pulseMarkWaitingReplyDelivered` with the 🤖 on what it delivered — every answer pass goes through it. */
export function hqMarkAnswerDelivered(
  runtime: Pick<OrcaRuntimeService, 'pulseMarkWaitingReplyDelivered'>,
  id: string,
  replyTs?: string,
  skipped?: boolean,
  to?: string
): PulseWaiting | null {
  const delivered = runtime.pulseMarkWaitingReplyDelivered(id, replyTs, skipped, to)
  hqAiTakeAnswer(delivered)
  return delivered
}
