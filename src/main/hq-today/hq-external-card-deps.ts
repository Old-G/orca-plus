// Custom build (owner 10.12): the ClickUp / mail / GitLab Router cards (hq-external-card) wired to Orca+ —
// pulse's inbox, the router's chat names, the small model — installed once while the app runs, only while
// the router is on.
import { hqRouterReview } from './hq-router-work'
import { routerWorkSession } from './hq-router-chats'
import type { HqRouterScope } from './hq-router-scope'
import { routerScopeReader } from './hq-router-source'
import { hqSessionClosed } from '../../shared/hq-sessions'
import type { PulseWaiting } from '../../shared/pulse-types'
import { hqSameExternalMessage } from '../../shared/hq-intake-external'
import { hqSourceService } from '../../shared/hq-source-link'
import { hqRouterNote } from './hq-router-note'
import { applyNoChat, hqRouterNoChatNow } from './hq-router-fallback'
import { HQ_INTAKE_KIND, hqIntakeKey } from '../../shared/hq-slack-intake'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { HqRoute } from '../../shared/hq-router'
import type { HqLedgerResult, HqLedgerSignal } from '../../shared/hq-ledger'
import { ASK_FRESH_MS } from './hq-gitlab-mr-notes'
import { hqExternalAskCard } from './hq-external-card'
import {
  hqExternalSentCard,
  type HqExternalCardDeps,
  type HqExternalCardOutcome
} from './hq-external-card'
import { logHqRouterReader, type HqRouterReaderSource } from './hq-router-reader-log'
import { HQ_CLICKUP_LEDGER_READER } from './hq-clickup-ledger-reader'
import { hqOwnMessageFor } from './hq-own-message-deps'
import { generateHqText } from './hq-task-questions'
import { hqGmailThreadLink } from './hq-mail-ledger-reader'
import { hqMailboxGeneration, hqMailCardsUntilDisconnect } from './hq-mail-forget'

let installed: { store: Store; deps: HqExternalCardDeps } | null = null

export function hqExternalCardDepsFor(
  store: Store,
  runtime: OrcaRuntimeService
): HqExternalCardDeps {
  return {
    triage: async (card, current) => {
      const key = hqIntakeKey(card)
      const cards = new Map([[key, card]])
      await applyNoChat(
        cards,
        new Map([[key, null]]),
        new Set(),
        hqRouterNoChatNow(),
        hqRouterNote,
        undefined,
        undefined,
        current
      )
      return cards.get(key) ?? null
    },
    scopeOf: routerScopeReader(runtime, () => store.getSettings().hqPath),
    cards: (includeDone) => runtime.pulseListInbox(includeDone, { kind: HQ_INTAKE_KIND }),
    add: (item) => void runtime.pulseAddInboxItem({ ...item, kind: HQ_INTAKE_KIND }),
    rewrite: (id, item) =>
      runtime.pulseSetInboxCard(id, {
        title: item.title,
        body: item.body ?? null,
        refId: item.refId ?? null
      }),
    retire: (id) => void runtime.pulseMarkInboxDone(id, 'joined-answer'),
    chatTitle: (chat) => runtime.pulseRouter().chatName(chat),
    noteCheck: (provider, key, reason) =>
      runtime.pulseIntake().externalCheck(provider, key, reason),
    ask: async (prompt) => {
      const hqPath = store.getSettings().hqPath
      if (!hqPath) {
        return null
      }
      const result = await generateHqText(
        prompt,
        // Why noTranscript: a letter's text must leave no Claude transcript the mailbox cleanup misses.
        {
          emptyResultName: 'work check',
          operation: 'hq-slack-intake',
          model: 'haiku',
          noTranscript: true
        },
        {
          settings: store.getSettings(),
          cwd: hqPath,
          getAgentEnvResolvers: () => runtime.getCommitMessageAgentEnvironmentResolvers()
        }
      )
      return result.ok ? result.text : null
    },
    own: hqOwnMessageFor(store, runtime),
    now: Date.now,
    warn: (message) => console.warn(message)
  }
}

export function installHqExternalCards(store: Store, runtime: OrcaRuntimeService): () => void {
  installed = { store, deps: hqExternalCardDepsFor(store, runtime) }
  return () => {
    installed = null
  }
}

/** The cards' deps while the router is on; null off or before install. */
export function hqExternalCards(): HqExternalCardDeps | null {
  return installed && installed.store.getSettings().hqRouter !== 'off' ? installed.deps : null
}

/** A ClickUp / GitLab / mail answer to a waiting reached its chat: «✓ went to <chat>». Slack answers have
 *  their own card (hq-ai-marks). */
export function hqExternalAnswerCard(waiting: PulseWaiting, chat: string): void {
  const live = hqExternalCards()
  const link = waiting.replyLink || waiting.sourceRef || ''
  const service = hqSourceService(link)
  const deps = live && service === 'gmail' ? hqMailCardsUntilDisconnect(live) : live
  if (!deps || !service || service === 'slack' || !waiting.reply) {
    return
  }
  void hqExternalSentCard(
    deps,
    {
      link,
      author: waiting.replyAuthor || 'Someone',
      authorId: waiting.replyAuthorId,
      linkIsQuestion: !waiting.replyLink,
      text: waiting.reply,
      label: waiting.title || null,
      at: waiting.repliedAt ?? 0
    },
    chat,
    { via: 'forward', question: waiting.title }
  ).catch((error: unknown) => console.warn('[hq-external-card] answer card not raised:', error))
}

/** A chat suggestion the code can tell without a model: the router's route shape, asked first. */
function hqMechanicalRoute(
  target: { chat: string; title: string | null; project: string | null },
  why: string
): HqRoute {
  return {
    target: target.chat,
    targetTitle: target.title,
    repoId: null,
    project: target.project,
    level: 'worker',
    how: 'ref',
    why,
    auto: false,
    askFirst: true,
    alternatives: [],
    confidence: null,
    model: null
  }
}

const RECENT_CHATS_MS = 14 * 24 * 60 * 60_000

/** Owner 10.12: the chat a «Where to?» card suggests, without a model — the chat that waits on the task,
 *  else a live chat that names it (its task, its address). Null when nothing names it. */
export function hqTaskChatRoute(
  runtime: Pick<
    OrcaRuntimeService,
    'pulseListWaitings' | 'pulseListRecentSessions' | 'pulseRouter' | 'pulseGetSession'
  >,
  link: string | null,
  taskIds: readonly string[],
  scope?: HqRouterScope
): HqRoute | null {
  // Why whole ids: DEV-12 must not pick the chat of DEV-123.
  const ids = taskIds.map(
    (id) =>
      new RegExp(`(^|[^a-z0-9])${id.toLowerCase().replace(/[^a-z0-9]/g, '\\$&')}($|[^a-z0-9])`)
  )
  const names = (value: string | null | undefined): boolean =>
    !!value && ids.some((id) => id.test(value.toLowerCase()))
  const prefixOf = (ref: string): boolean =>
    !!link && link.startsWith(ref) && !/^[a-z0-9]/i.test(link.slice(ref.length))
  const waitings = (
    scope
      ? runtime.pulseRouter().roomTaskWaitings(scope)
      : runtime.pulseListWaitings({ direction: 'on-them' })
  ).filter(
    (entry) =>
      entry.status === 'open' &&
      entry.agentSessionId &&
      ((entry.sourceRef && prefixOf(entry.sourceRef)) ||
        names(entry.sourceRef) ||
        names(entry.title))
  )
  const manual = () =>
    scope
      ? {
          ...hqRouterReview('Check the existing assignments before choosing a chat'),
          scope: scope.key
        }
      : null
  const route = (chat: string, why: string): HqRoute | null => {
    const session = runtime.pulseGetSession(chat)
    if (scope && (!session || !routerWorkSession(runtime, scope, session))) {
      return manual()
    }
    const choice = hqMechanicalRoute(
      { chat, title: runtime.pulseRouter().chatName(chat), project: session?.project ?? null },
      why
    )
    return scope ? { ...choice, scope: scope.key, worktreeId: session?.worktreeId } : choice
  }
  const waiting = waitings[0]
  if (waitings.some((w) => w.agentSessionId !== waiting?.agentSessionId)) {
    return manual()
  }
  if (waiting?.agentSessionId) {
    return route(waiting.agentSessionId, `it waits on this: «${waiting.title.slice(0, 80)}»`)
  }
  if (ids.length === 0) {
    return null
  }
  const since = Date.now() - RECENT_CHATS_MS
  const chats = (
    scope
      ? runtime.pulseRouter().roomSessions(scope.room, since)
      : runtime.pulseListRecentSessions(since)
  ).filter(
    (session) => !hqSessionClosed(session) && (names(session.taskRef) || names(session.address))
  )
  if (chats.length > 1) {
    return manual()
  }
  const chat = chats[0]
  return chat ? route(chat.sessionId, `the chat names ${taskIds[0]}`) : null
}

// Why `added: false`: a reader counts only what reached the ledger; a card is not that.
const NOT_INGESTED: HqLedgerResult = {
  conversationId: '',
  step: 'new',
  added: false,
  waitingIds: []
}

/** Owner 10.12 (mechanical feed): a fresh ClickUp comment or letter for the owner that no waiting took →
 *  «Where to?». Stands in for the ledger's ingest; reaches no ledger. */
export async function hqAskCardOfSignal(
  runtime: Pick<
    OrcaRuntimeService,
    | 'pulseListWaitings'
    | 'pulseListRecentSessions'
    | 'pulseRouter'
    | 'pulseGetSession'
    | 'pulseListWaitingReplyClaims'
  >,
  signal: HqLedgerSignal,
  judged: Set<string>,
  link: string | null,
  taskIds: readonly string[],
  parentText?: string,
  sourceAccount?: string,
  current?: () => boolean
): Promise<HqLedgerResult> {
  const source: HqRouterReaderSource =
    signal.reader === HQ_CLICKUP_LEDGER_READER ? 'clickup' : 'mail'
  // Why: a mail subject becomes an opaque `mail#…` id inside logHqRouterReader (T13).
  const subject = link ?? `${signal.key} ${signal.ts}`
  const skip = (why: string): HqLedgerResult => {
    logHqRouterReader(source, subject, `skip: ${why}`)
    return NOT_INGESTED
  }
  // Why (T13): a letter checked while its mailbox went writes no line back after the disconnect's cleanup.
  const mailbox = hqMailboxGeneration()
  const log = (decision: string): void => {
    if (source !== 'mail' || hqMailboxGeneration() === mailbox) {
      logHqRouterReader(source, subject, decision)
    }
  }
  const live = hqExternalCards()
  const cards =
    live && link && hqSourceService(link) === 'gmail' ? hqMailCardsUntilDisconnect(live) : live
  const now = Date.now()
  if (signal.fromOwner) {
    return skip('the owner’s own')
  }
  if (!signal.forOwner) {
    return skip('not for the owner')
  }
  const stale = now - signal.at > ASK_FRESH_MS
  if (stale && !(source === 'clickup' && current && sourceAccount)) {
    return skip('older than 12 h')
  }
  if (!link) {
    return skip('no link')
  }
  if (!cards) {
    return skip('router off or mailbox disconnected')
  }
  // Why: an answer a waiting took goes to its chat by itself and gets «✓ went to» there.
  if (
    runtime
      .pulseListWaitingReplyClaims(now - 2 * ASK_FRESH_MS)
      .some((claim) => hqSameExternalMessage(link, claim.link))
  ) {
    return skip('a waiting took it')
  }
  const outcome = await hqExternalAskCard(
    cards,
    {
      link,
      author: signal.author ?? 'Someone',
      authorId: signal.authorId,
      text: signal.text,
      label: signal.title,
      parentText,
      sourceAccount,
      current,
      at: signal.at
    },
    source === 'clickup'
      ? (scope) => hqTaskChatRoute(runtime, link.split('?')[0] ?? link, taskIds, scope)
      : hqTaskChatRoute(runtime, link.split('?')[0] ?? link, taskIds),
    judged,
    stale
  )
  log(HQ_ASK_OUTCOME[outcome])
  if (outcome === 'check-failed') {
    throw new Error('Work check unavailable')
  }
  return NOT_INGESTED
}

/** A «Where to?» outcome as a router-log decision. */
export const HQ_ASK_OUTCOME: Record<HqExternalCardOutcome, string> = {
  added: 'card: Where to?',
  updated: 'card: updated',
  kept: 'skip: a card exists or the model said no before',
  'not-work': 'skip: the model said not work',
  'check-failed': 'skip: the model check failed (asked again next pass)',
  unverified: 'skip: could not verify the original ClickUp event and account',
  own: 'skip: our own message',
  'no-ref': 'skip: no source link'
}

/** The mechanical feed's letter reader: a letter from a person → «Where to?», one card per letter (its id,
 *  not the thread's — a later letter is its own). */
export function hqAskCardOfLetter(
  runtime: Parameters<typeof hqAskCardOfSignal>[0],
  signal: HqLedgerSignal,
  judged: Set<string>,
  owner: string | null
): Promise<HqLedgerResult> {
  const link = owner ? hqGmailThreadLink(owner, signal.ts) : null
  return hqAskCardOfSignal(runtime, signal, judged, link, [])
}
