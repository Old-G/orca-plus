import { isIncomingReview } from '../../shared/hq-incoming-review'
import {
  deliverLegacyRoute,
  holdingRows,
  legacyChoice,
  legacyFold,
  primaryLegacySender,
  settleSharedTurns,
  startLegacyRoute,
  type LegacyCheck
} from './hq-legacy-route'
import type { LegacyRows } from './hq-legacy-turn'
import { takenBy } from './hq-taken-words'
import { OGE_FOLDS } from './oge-folds'
import { ogeViewWasOn } from './oge-view-source'
import type { IntakeTurn } from '../orca-plus/pulse/pulse-intake-turns'
import { sameHqIntakeContent } from '../../shared/hq-intake-content'
import { incomingSlackAccount } from './hq-incoming-source-account'
import { holdIntake, incomingManual, protectIncoming, legacyPromptHeld } from './hq-incoming-hold'
// Custom build (hq-slack-intake): the 👾 watch and the «To work» card's buttons, wired to Orca+.
/* eslint-disable max-lines -- Why: custom build (X1) adds the cancel branch to a file that was past the limit already; split it when it next grows */
import { hqIsExternalChannel } from '../../shared/hq-intake-external'
import { hqFeedMechanical } from '../../shared/hq-feed-mode'
import { ipcMain } from 'electron'
import { hqDmTalkFiles } from './hq-dm-owner-talk-store'
import {
  HQ_INTAKE_KIND,
  HQ_NOTE_CARD_KEY_PREFIX,
  hqIntakeBellItem,
  hqIntakeKey,
  hqRouterNewMarkName,
  readHqIntake,
  type HqIntake,
  type HqIntakeSelection
} from '../../shared/hq-slack-intake'
import { INBOX_GONE_ACTION } from '../orca-plus/pulse/pulse-inbox'
import { HQ_JOURNAL_ALL_ROOMS } from '../../shared/hq-journal'
import { hqJobRow } from '../hq-journal/hq-journal-jobs'
import { isHqReactionReply, parseSlackThreadRef } from '../../shared/hq-waiting-replies'
import { hqDmParts, hqJoinDm } from '../../shared/hq-dm-burst-parts'
import type { PulseInboxItem } from '../../shared/pulse-types'
import type { RouterEngineEntry } from '../orca-plus/pulse/pulse-router-engine-log'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hqRouterGuessContext } from './hq-router-guess'
import {
  guardedIntake,
  hqRouterAdmission,
  requireCurrentRoute,
  type RouterAdmission,
  manualHqPrompt,
  manualRouterPrompt
} from './hq-router-guard'
import { hqCaseModel } from './hq-one-case-model'
import { hqIntakeLaunchMark } from './hq-intake-light-launch'
import { launchHqBackgroundChat, limitHqChatToAuto } from './hq-background-chat'
import {
  logEngineAction,
  messageIds,
  rowMovedOn,
  rowUnnamed,
  rowsAsShown,
  shownCard,
  withEveryLine,
  withEveryLink,
  type ShownCard,
  type ShownRow
} from './oge-actions'
import { intakeTurn, showTurnBadges } from './hq-intake-turn'
import { checkOwnerDelivery, ownerDeliveries } from './hq-intake-delivery'
import { projectReceiptPass } from './hq-project-receipts'
import { hqRouterNote } from './hq-router-note'
import { startHqSlackVoice } from './hq-slack-voice'
import { routerRepo } from './hq-router-scope'
import { cardToProjectActions } from './hq-card-to-project'
import { provideHqCardToProject } from './hq-card-to-project-registry'
import { deliverToNativeChat } from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { hqOwnerNames } from './hq-owner-names'
import { getSlackReaderMetadata } from '../slack/slack-reader-token-store'
import { hqSlackAccount } from './hq-waiting-message-card'
import type { SlackSearchState } from '../slack/slack-intake-search'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { withSlackReader } from '../slack/slack-reader'
import {
  createSlackIntakeApi,
  createSlackReadApi,
  type SlackReaderCache
} from '../slack/slack-reader-api'
import {
  closeHqIntake,
  keepFoldedInNotes,
  keepHqIntakeInNotes,
  type HqIntakeActionDeps
} from './hq-slack-intake-actions'
import {
  guessHqIntake,
  hqIntakeFallbackSummary,
  type HqIntakeDraft
} from './hq-slack-intake-suggest'
import { hqAnswerThreadOf, hqMarkSightings } from './hq-intake-answers'
import {
  hqIntakeOwnerHandled,
  hqIntakeLegacyRouterClose,
  hqIntakeRouterClosed,
  type HqSlackIntakeDeps
} from './hq-slack-intake'
import {
  hqIntakeOwnerPushes,
  startHqSlackIntake,
  type HqSlackIntakeRouter
} from './hq-slack-intake-watch'
import { generateHqText } from './hq-task-questions'
import { hqIntakeOfConversation, hqLedgerCardReady } from './hq-ledger-cards'
import { hqIntakeThreadOf, withWholeThread } from './hq-intake-thread'
import { threadWordsSent } from './hq-thread-words-sent'
import { createSlackLedgerApi } from '../slack/slack-ledger-api'
import { hqDmRequestsOn } from '../../shared/hq-dm-requests-on'
import { hqLedgerReplacesScout } from './hq-ledger-cutover'
import { hqRouterIntakeDeps, registerHqRouterLink } from './register-hq-router'
import {
  closeHqExternalIntake,
  hqIntakeCloseAction,
  sameIntakeUpdate,
  sentBeforeGrowth,
  hqIntakeCloseRoute,
  hqIntakeFollowUpsLeft,
  hqIntakeSentCancel,
  hqIntakeSentClose,
  hqRouterLogKey
} from './hq-intake-close-route'
import { hqSweepDraftOf, startHqRouterSweep } from './hq-router-sweep'
import { hqRouterTakenOf } from './hq-router-card-state-deps'
import { hqIntakeMessages, hqRouterSeriesMs } from './hq-router-taken'
import { hqAiAlreadyLine, hqAiMarks } from './hq-ai-marks'
import { reopenHqIntakes } from './hq-intake-reopen'
import { hqBurstDecisions } from './hq-intake-decided-burst'
import { hqNoteRaisedKeys, hqNotesInConversations, startHqNoteCards } from './hq-note-cards'
import { HQ_SLACK_REQUEST_BELL_KIND } from '../../shared/hq-slack-request-bell'
import { hqIntakeAlreadyWith, routedCardInPrompt } from './hq-router-taken'

const RAISED_LOOKBACK_MS = 8 * 24 * 60 * 60_000
const ERROR_REPEAT_MS = 60 * 60_000
let lastError: { key: string; at: number } | null = null
// Why: routing a message is a small judgement; HQ's main text model would be slow and dear here.
const INTAKE_MODEL = 'haiku'

const CARD_CHANGED = 'The request changed. Check the updated card before acting.'

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** Router v4 T2: the marked message's words kept on its chat event (local log, 60 days, as the inbox card). */
const HQ_MARK_TEXT_MAX = 2000

export function registerHqSlackIntake(
  store: Store,
  runtime: OrcaRuntimeService,
  cache: SlackReaderCache,
  passAnswer?: HqSlackIntakeDeps['passAnswer'],
  ownerTalk = hqDmTalkFiles(getAppEnvironment().getPath('userData'))
): void {
  const people = () => runtime.pulseListPeople()
  // Why not once: with the old switch off there is no router, and Auto or Manual must turn it on at once.
  let routerOn: ReturnType<typeof hqRouterIntakeDeps> = {}
  const routerDeps = () =>
    routerOn.route ? routerOn : (routerOn = hqRouterIntakeDeps(store, runtime, cache))
  startHqSlackVoice(store, getAppEnvironment().getPath('userData'), (key, outcome) =>
    routerDeps().noteMark?.(key, outcome)
  )
  const intakeAnswers = () =>
    runtime.pulseListWaitings({ direction: 'on-them' }).flatMap((waiting) => {
      // Why (hq-waiting-reactions): a reaction answer is no one's message; its ts is the owner's question.
      if (isHqReactionReply(waiting)) {
        return []
      }
      const thread =
        parseSlackThreadRef(waiting.replyLink) ?? parseSlackThreadRef(waiting.sourceRef)
      const at = waiting.replyTs ? Math.round(Number(waiting.replyTs) * 1000) : 0
      // Why (T7): a question recorded with no place still has its answer's own ts, which ties it.
      return at > Date.now() - RAISED_LOOKBACK_MS
        ? [
            {
              channel: thread?.channel ?? null,
              authorSlackId: waiting.replyAuthorId ?? null,
              at,
              ts: waiting.replyTs,
              parts: [...(waiting.replyParts ?? []), ...(waiting.replyClaims ?? [])],
              waitingId: waiting.id,
              threadTs: hqAnswerThreadOf(waiting.replyLink)
            }
          ]
        : []
    })
  const directEnabled = () => hqDmRequestsOn(store.getSettings())
  const reportError = (message: string) => {
    const key = message.slice(0, 120)
    if (lastError?.key === key && Date.now() - lastError.at < ERROR_REPEAT_MS) {
      return
    }
    lastError = { key, at: Date.now() }
    runtime.pulseRecordJournal([
      hqJobRow(
        { job: 'slack-intake', found: `Slack intake: ${key}` },
        { room: HQ_JOURNAL_ALL_ROOMS, project: null, firm: false },
        Date.now()
      )
    ])
  }
  const search: SlackSearchState = {
    windows: new Map(),
    partial: () => reportError('Slack search was incomplete. Some requests will be retried.'),
    ours: (message) => runtime.pulseRouter().ourSend(message)
  }
  let account: string | null = null
  const sightings = hqMarkSightings((key, at) => runtime.pulseRouter().recordMarkTakenOff(key, at))
  let cardsStarted = false
  const startRouterCards = (): void => {
    if (cardsStarted) {
      return
    }
    cardsStarted = true
    // Custom build (hq-router T7): the scout's Slack and ClickUp requests get the router's «→ chat» too.
    const router = routerDeps()
    if (router.route && router.cardRoute && router.saveCardRoute) {
      startHqRouterSweep({
        // Custom build (hq-feed-mechanical): no model routes the request cards; they are hidden there too.
        cards: () =>
          hqFeedMechanical(store.getSettings())
            ? []
            : runtime.pulseListInbox(false, { kind: HQ_SLACK_REQUEST_BELL_KIND }),
        draftOf: hqSweepDraftOf,
        route: router.route,
        cardRoute: router.cardRoute,
        saveCardRoute: router.saveCardRoute,
        setBody: (id, body) => runtime.pulseSetInboxBody(id, body),
        now: Date.now,
        noteCard: router.noteMark
      })
    }

    // Custom build (hq-router T7b): a Notes line that asks for work becomes one «To work» card with a route.
    if (router.route && router.cardRoute && router.saveCardRoute) {
      startHqNoteCards({
        notes: () => runtime.pulseListWaitings({ status: 'open', direction: 'on-me' }),
        carried: () =>
          hqNotesInConversations(runtime.pulseListLedgerFeed(Date.now() - RAISED_LOOKBACK_MS)),
        personName: (personId) => people().find((person) => person.id === personId)?.name ?? null,
        raised: () =>
          hqNoteRaisedKeys(
            runtime.pulseListInbox(true, {
              kind: HQ_INTAKE_KIND,
              since: Date.now() - RAISED_LOOKBACK_MS
            })
          ),
        openCards: () =>
          runtime
            .pulseListInbox(false, { kind: HQ_INTAKE_KIND })
            .flatMap((item) =>
              item.dedupeKey?.startsWith(HQ_NOTE_CARD_KEY_PREFIX)
                ? [{ id: item.id, dedupeKey: item.dedupeKey }]
                : []
            ),
        addCard: (intake) =>
          void runtime.pulseAddInboxItem({ ...hqIntakeBellItem(intake), kind: HQ_INTAKE_KIND }),
        closeCard: (id, action) => void runtime.pulseMarkInboxDone(id, action),
        route: router.route,
        cardRoute: router.cardRoute,
        saveCardRoute: router.saveCardRoute,
        now: Date.now,
        noteMark: router.noteMark
      })
    }
  }
  let part: HqSlackIntakeRouter | null = null
  const routerPart = (): HqSlackIntakeRouter => {
    const deps = routerDeps()
    if (part && deps.route) {
      return part
    }
    const next = {
      ...deps,
      // Router v3 T2: a 👾 on a message a chat already has raises «Already in work».
      inWork: hqRouterTakenOf(
        runtime,
        deps.sendFirst,
        intakeAnswers,
        () => hqRouterSeriesMs(store.getSettings()),
        // Owner 09.12: not sent again — the bell names the chat that has it and whether it finished.
        (draft, taken, done) =>
          void runtime.pulseRecordJournal([
            hqAiAlreadyLine(draft, { chat: taken.chat, title: taken.title, done })
          ])
      ),
      // Why (Codex r2): only with the «Already in work» check on (the router on) — off, answers pass as before.
      ...(deps.sendFirst
        ? {
            aiHas: (draft: HqIntakeDraft) =>
              runtime.pulseRouter().aiHasMessage(draft.channel, draft.ts)
          }
        : {})
    }
    if (deps.route) {
      part = next
      startRouterCards()
    }
    return next
  }
  startHqSlackIntake({
    read: (run) =>
      withSlackReader((token, owner) => {
        const metadata = getSlackReaderMetadata()
        const key = JSON.stringify([metadata?.teamId, owner, metadata?.updatedAt])
        if (key !== account || !directEnabled()) {
          search.windows.clear()
          search.talk?.clear()
          account = key
        }
        const names = createSlackReadApi(token, owner, cache)
        const name = async (userId: string) =>
          people().find((person) => person.slackUserId === userId)?.name ??
          (await names.userName(userId))
        let known: Set<string | null | undefined> | undefined
        const allowDirect = (user: string) => {
          if (!directEnabled()) {
            return false
          }
          known ??= new Set(people().map((p) => p.slackUserId))
          return known.has(user)
        }
        const accountProof = incomingSlackAccount()
        const api = createSlackIntakeApi(
          token,
          owner,
          name,
          (userId) => names.isBot(userId),
          hqRouterNewMarkName(store.getSettings()),
          directEnabled() ? allowDirect : undefined,
          directEnabled() ? search : undefined,
          hqOwnerNames(owner, store.getSettings().notifications?.ownerNames, people())
        )
        const capture = (d: HqIntakeDraft) =>
          incomingManual() && accountProof && accountProof === incomingSlackAccount()
            ? { ...d, sourceAccount: accountProof }
            : d
        return run({
          marked: async (opts) => {
            const result = await api.marked(opts)
            return { ...result, drafts: result.drafts.map(capture) }
          },
          mentioned: async (since) => (await api.mentioned(since)).map(capture)
        })
      }),
    raised: () =>
      new Map(
        [
          ...runtime.pulseListInbox(true, {
            kind: HQ_INTAKE_KIND,
            since: Date.now() - RAISED_LOOKBACK_MS
          }),
          // Why last: an open card older than the look back still counts, and wins over a closed one.
          ...runtime.pulseListInbox(false, { kind: HQ_INTAKE_KIND })
        ].flatMap((item) => {
          if (
            !item.dedupeKey ||
            (item.doneAction === INBOX_GONE_ACTION && readHqIntake(item.refId)?.directRequest)
          ) {
            return []
          }
          return [[item.dedupeKey, item.refId] as const]
        })
      ),
    reopen: (marks) => reopenHqIntakes(runtime, Date.now() - RAISED_LOOKBACK_MS, marks),
    handled: () =>
      hqIntakeOwnerHandled(
        runtime.pulseListInbox(true, {
          kind: HQ_INTAKE_KIND,
          since: Date.now() - RAISED_LOOKBACK_MS
        })
      ),
    routerClosed: () =>
      hqIntakeRouterClosed(
        runtime.pulseListInbox(true, {
          kind: HQ_INTAKE_KIND,
          since: Date.now() - RAISED_LOOKBACK_MS
        }),
        (item) =>
          hqIntakeLegacyRouterClose(
            readHqIntake(item.refId),
            (key) => runtime.pulseRouter().autoSettled(key),
            (key, chat) => runtime.pulseRouter().endedElsewhere(key, chat)
          )
      ),
    answers: intakeAnswers,
    guess: async (draft) => {
      const where = store.getSettings().hqPath
      const context = await hqRouterGuessContext(runtime, where, draft, draft, false).catch(
        () => null
      )
      if (!context || context.fixed) {
        return {
          repoId: context?.repoId ?? null,
          project: context?.project ?? null,
          summary: hqIntakeFallbackSummary(draft.text)
        }
      }
      return guessHqIntake(draft, {
        pages: context.pages,
        channelProject: context.channelProject,
        authorProjects: context.authorProjects,
        generate: async (prompt) => {
          const hqPath = store.getSettings().hqPath
          return hqPath && where === hqPath && (await context.current())
            ? generateHqText(
                prompt,
                {
                  emptyResultName: 'intake route',
                  operation: 'hq-slack-intake',
                  model: INTAKE_MODEL
                },
                {
                  settings: store.getSettings(),
                  cwd: hqPath,
                  getAgentEnvResolvers: () => runtime.getCommitMessageAgentEnvironmentResolvers()
                }
              )
            : { ok: false, error: 'No HQ folder is set.' }
        }
      })
    },
    // Custom build (hq-request-ledger): switched on, the ledger's conversations are the cards.
    ledgerCards: () =>
      hqLedgerReplacesScout(store.getSettings())
        ? runtime.pulseListLedgerCards(Date.now() - RAISED_LOOKBACK_MS).flatMap((row) => {
            const draft = runtime.pulseAttribution().drafts.of(row.id)
            // Why (owner 09.11): a thanks must not pop as a card and vanish once the model reads it.
            return hqLedgerCardReady(row, draft, Date.now())
              ? (hqIntakeOfConversation(row, draft) ?? [])
              : []
          })
        : null,
    localRequests: directEnabled,
    threadState: (input) => runtime.pulseRouter().threadState(input),
    sameCase: hqCaseModel(store, runtime),
    ownerTalk,
    slackAccount: hqSlackAccount,
    pendingTurn: (card) => !!runtime.pulseIntake().turns.lookup(card),
    ownerChoice: (card) => runtime.pulseRouter().ownerChoice(hqRouterLogKey(card)),
    dmWaitings: () => {
      const authors = new Map(people().map((person) => [person.id, person.slackUserId]))
      return runtime.pulseListWaitings({ direction: 'on-them', status: 'open' }).map((waiting) => ({
        sourceRef: waiting.sourceRef,
        sentMessageId: waiting.sentMessageId,
        createdAt: waiting.createdAt,
        title: waiting.title,
        detail: waiting.detail,
        author: waiting.personId ? (authors.get(waiting.personId) ?? null) : null
      }))
    },
    addDirect: (card) =>
      void runtime.pulseAddInboxItem({ ...hqIntakeBellItem(card), kind: HQ_INTAKE_KIND }),
    skipMentions: () => hqFeedMechanical(store.getSettings()) && !directEnabled(),
    open: () =>
      new Map(
        runtime
          .pulseListInbox(false, { kind: HQ_INTAKE_KIND })
          .flatMap((item) => (item.dedupeKey ? [[item.dedupeKey, item.refId] as const] : []))
      ),
    sync: (kind, items, seen) => {
      void runtime.pulseSyncInboxKind(kind, items, seen)
      // T0 (router v2): a card the bell just closed by itself (gone) gets its outcome now.
      if (kind === HQ_INTAKE_KIND) {
        showTurnBadges(runtime)
        runtime.pulseRouter().reconcileOutcomes(Date.now())
      }
    },
    now: Date.now,
    // Custom build (hq-router): where each new mark goes and why; the trial sends only a bound thread.
    router: routerPart,
    // Router v2 T7: the owner's 👾 / 🆕 pushed over Socket Mode starts a quick pass at once.
    pushes: hqIntakeOwnerPushes(
      store,
      (key, outcome) => routerDeps().noteMark?.(key, outcome),
      sightings
    ),
    passAnswer,
    markSeen: (draft) =>
      runtime
        .pulseRouter()
        .markSeen(
          hqIntakeKey(draft),
          Date.now(),
          draft.newMark ? 'new' : 'intake',
          draft.threadTs,
          {
            author: draft.author,
            authorId: draft.authorSlackId,
            venue: draft.venue,
            msgAt: draft.at,
            text: draft.text.slice(0, HQ_MARK_TEXT_MAX)
          }
        ),
    answerMarks: {
      of: (key) => runtime.pulseRouter().answerMark(key),
      mark: (key, state) => runtime.pulseRouter().recordAnswerMark(key, state, Date.now()),
      correct: (key) => runtime.pulseRouter().correctAnswerMark(key, Date.now()),
      started: () => runtime.pulseRouter().answerMarksStarted(),
      start: () => runtime.pulseRouter().startAnswerMarks(Date.now())
    },
    sightings,
    // Why by the time closed: a burst decided this week may have begun long before it.
    burstDecisions: () =>
      hqBurstDecisions([
        ...runtime.pulseListInbox(true, {
          kind: HQ_INTAKE_KIND,
          doneSince: Date.now() - RAISED_LOOKBACK_MS
        }),
        ...runtime.pulseListInbox(false, { kind: HQ_INTAKE_KIND })
      ]),
    aiDoneAt: (draft) => runtime.pulseRouter().aiDoneAt(draft.channel, draft.ts),
    markFirstSeen: (draft) => runtime.pulseRouter().markFirstSeen(hqIntakeKey(draft)),
    // Why: a failing poll used to leave cards stale with no word anywhere the owner looks (26.10).
    onError: reportError,
    searchFailed: () =>
      reportError(
        'Could not read Slack mentions. Check the reader connection and search:read permission.'
      )
  })

  const deps: HqIntakeActionDeps = {
    openItems: () => runtime.pulseListInbox(false, { kind: HQ_INTAKE_KIND }),
    people,
    addPerson: (name, slackUserId) => runtime.pulseUpsertPerson({ name, slackUserId }),
    openWaitings: () => runtime.pulseListWaitings({ status: 'open' }),
    addWaiting: (input) => runtime.pulseAddWaiting(input),
    closeWaiting: (id, resolution) => void runtime.pulseCloseWaiting(id, 'resolved', resolution),
    markRead: (itemId) => void runtime.pulseMarkInboxRead(itemId),
    markDone: (itemId, action) => void runtime.pulseMarkInboxDone(itemId, action)
  }
  const threadWords = threadWordsSent()
  const recordOwnerSend = (intake: HqIntake, chat: string) => {
    const router = runtime.pulseRouter()
    hqIntakeCloseRoute(intake, chat, {
      setConversationChat: (conversationKey, target) =>
        runtime.pulseSetConversationChat(conversationKey, target),
      bindChoice: (input) => router.bindChoice(input),
      logChoice: (logKey, target, at) => router.logChoice(logKey, target, at),
      now: Date.now()
    })
    hqAiMarks()?.take(hqIntakeMessages(intake), chat, 'owner')
  }
  const finishDirect = (
    id: string,
    card: HqIntake,
    chat: string,
    admission: Pick<RouterAdmission, 'scope'>
  ) => {
    if (!card.directRequest || card.venue !== 'dm' || card.sent || card.taken || card.aiVia) {
      return
    }
    const got = threadWords.withHeard(id, card, readHqIntake(readItem(id)?.refId ?? null))
    const admitted = { ...got, deliveryPending: undefined, sourceScope: admission.scope }
    closeHqIntake(
      {
        ...deps,
        markDone: () => {
          if (runtime.pulseIntake().finishDirectSend(id, admitted)) {
            recordOwnerSend(admitted, chat)
          }
        }
      },
      id,
      { action: 'sent', resolution: 'Sent to the selected chat' }
    )
  }
  // Custom build (oge-actions): the rows of the card the owner pressed, when OGE's view drew it.
  const readItem = (id: string) => runtime.pulseGetInboxItem(id)
  const chosenRows = (chosen: HqIntakeSelection): ShownRow[] | null => {
    const shown = shownCard(chosen.id, chosen.refId)
    return shown && rowsAsShown(shown.members, readItem)
  }
  const currentCard = (chosen: HqIntakeSelection) => {
    if (shownCard(chosen.id, chosen.refId)) {
      const card = chosenRows(chosen) && readHqIntake(chosen.refId)
      return card && runtime.pulseIntake().turns.lookup(card)
        ? { ...card, deliveryPending: true as const }
        : card
    }
    const item = deps.openItems().find((row) => row.id === chosen.id)
    if (protectIncoming(item)) {
      return null
    }
    // A badge or the Manual stamp can arrive while this very submission runs.
    return item && sameHqIntakeContent(item.refId, chosen.refId) ? readHqIntake(item.refId) : null
  }
  const deliveries = ownerDeliveries()
  const settleRouter = projectReceiptPass(runtime, () => store.getSettings().hqPath, {
    // Why only on: `unmarkReturned` below takes the 🤖 off, whoever settled it.
    taken: (card, on) => on && routerDeps().taken?.(card, on),
    note: hqRouterNote
  })
  /** Only for a turn of several cards; one card's turn settles as with Old. */
  const carried = () =>
    OGE_FOLDS && ogeViewWasOn()
      ? ({ chat, operation, message }: IntakeTurn) => takenBy(chat, operation, message)
      : undefined
  /** Cards whose send is logged; the window's own close of the same card follows it. */
  const sentLogged = new Set<string>()
  const logAction = (
    item: PulseInboxItem | null,
    shown: ShownCard | null,
    action: RouterEngineEntry['action'],
    chat: string | null
  ) => {
    if (item) {
      logEngineAction((entry) => runtime.pulseRouter().logEngine(entry), {
        item,
        shown,
        action,
        chosen: chat
      })
    }
  }
  /** An open row that took messages after the owner pressed it. */
  const grewSince = (id: string, refId: string | null | undefined): boolean => {
    const item = readItem(id)
    return (
      item?.doneAt === null &&
      !!sentBeforeGrowth(readHqIntake(item.refId), readHqIntake(refId ?? null))
    )
  }
  /** A chat took the card: every row whose words it got closes, a row it did not get stays. */
  const finishSend = async (
    action: 'send' | 'start',
    chosen: HqIntakeSelection,
    card: HqIntake,
    taken: { admitted: HqIntake; sessionId: string; recovered?: boolean },
    admission: Pick<RouterAdmission, 'scope'>
  ) => {
    const { admitted, sessionId: chat } = taken
    const shown = shownCard(chosen.id, chosen.refId)
    const got = new Set(messageIds(admitted))
    const pressed = shown?.members.map(({ id }) => id) ?? [chosen.id]
    threadWords.accepted(chosen.id, pressed, !!taken.recovered)
    // Why: a repeat must not answer «taken» for a line the chat never got.
    if (!shown || shown.members.length < 2 || messageIds(card).every((ts) => got.has(ts))) {
      deliveries.note(chosen.id, card, chat)
    }
    sentLogged.add(chosen.id)
    logAction(readItem(chosen.id), shown, action, chat)
    if (!shown) {
      finishDirect(chosen.id, admitted, chat, admission)
      return
    }
    for (const { id, refId } of shown.members) {
      const intake = readHqIntake(refId)
      const parts = intake
        ? hqDmParts(intake).filter((part) => messageIds(part).every((ts) => got.has(ts)))
        : []
      if (!intake || parts.length === 0) {
        continue
      }
      finishDirect(id, hqJoinDm(parts), chat, admission)
      const whole = messageIds(intake).every((ts) => got.has(ts))
      if (
        shown.members.length > 1 &&
        whole &&
        (rowsAsShown([{ id, refId }], readItem) || grewSince(id, refId))
      ) {
        await closeOne(id, 'sent', 'Sent to the selected chat', chat, refId).catch(
          (error: unknown) => {
            // Why: left open it is a card of its own, and this chat already has its words.
            deliveries.note(id, intake, chat)
            console.warn('[oge-actions] a sent row stays open:', error)
          }
        )
      }
    }
  }
  /** The router marks a message its chat only queued; a chat that gives it back loses the 🤖. */
  const unmarkReturned = (card: HqIntake, state: string | undefined) => {
    if (state === 'rejected' && card.deliveryPending && !card.sent && !card.taken) {
      routerDeps().taken?.(card, false)
    }
  }
  /** What the card's earlier send came to; undefined when this call is free to send. */
  const earlierDelivery = async (
    chosen: HqIntakeSelection,
    card: HqIntake,
    action: 'send' | 'start'
  ) => {
    const taken = deliveries.takenBy(chosen.id, card)
    if (taken) {
      return { state: 'accepted' as const, sessionId: taken }
    }
    if (!chosen.check) {
      return undefined
    }
    const result = await checkOwnerDelivery(runtime, card, undefined, settleRouter, carried())
    unmarkReturned(card, result?.state)
    if (result?.state === 'accepted') {
      // Why caught: the chat has the message, and a throw would read as a send that failed.
      await finishSend(action, chosen, card, result, { scope: result.scope }).catch(
        (error: unknown) => console.warn('[hq-router] a card its chat has was not closed:', error)
      )
    }
    return result
  }
  /** Why only links over `text`: the owner had the whole of it before him and edited it. */
  const everyLine = (prompt: string, chosen: HqIntakeSelection, card: HqIntake): string => {
    const rows = chosenRows(chosen) ?? []
    const whole =
      chosen.text === undefined ? withEveryLine(prompt, card, rows) : withEveryLink(prompt, rows)
    threadWords.going(chosen.id, card, whole)
    return whole
  }
  /** A folded GitLab card: it has no room or receipt of its own, so it goes the way a single one does. */
  const foldedLegacy = (chosen: HqIntakeSelection, starting = false) =>
    legacyFold(runtime, chosen, shownCard(chosen.id, chosen.refId)?.members ?? [], starting)
  const legacyTaken = (
    action: 'send' | 'start',
    chosen: HqIntakeSelection,
    sessionId: string,
    rows: LegacyRows
  ) => {
    const card = readHqIntake(chosen.refId)
    const parts = rows.flatMap(({ refId }) => {
      const intake = readHqIntake(refId)
      return intake ? hqDmParts(intake) : []
    })
    return (
      card &&
      parts.length > 0 &&
      finishSend(action, chosen, card, { admitted: hqJoinDm(parts), sessionId }, { scope: '' })
    )
  }
  /** A GitLab line still waiting in a chat under an earlier fold: it settles there before this card goes. */
  const sharedTurn = async (check: LegacyCheck) => {
    const earlier = await settleSharedTurns(check)
    if (earlier?.state === 'accepted') {
      // That chat has only the lines it was sent: they close, and the card comes back without them.
      for (const row of earlier.rows) {
        if (rowsAsShown([row], readItem)) {
          await closeOne(row.id, 'sent', 'Sent to the selected chat', earlier.sessionId, row.refId)
        }
      }
    }
    return earlier && { ...earlier, pending: earlier.state === 'pending' }
  }
  type Waiting = { pending: boolean; sessionId?: string }
  const notStarted = ({ pending, sessionId }: Waiting) =>
    pending ? { status: 'pending', waitingFor: sessionId } : null
  const notSent = ({ pending, sessionId }: Waiting) =>
    pending
      ? { ok: false, reason: 'no-chat', intakeStatus: 'pending', waitingFor: sessionId }
      : { ok: false, reason: 'gone' }
  /** The address the card suggested, not a chat the owner picked: his own pick may be in any room. */
  const suggested = (chosen: HqIntakeSelection, sessionId: string): boolean =>
    chosen.note === undefined && shownCard(chosen.id, chosen.refId)?.route === sessionId
  /** OGE's own address passes the room check; the router's was checked when it was made, for the first row. */
  const ogeAddress = (chosen: HqIntakeSelection, sessionId: string): boolean =>
    suggested(chosen, sessionId) &&
    readHqIntake(readItem(chosen.id)?.refId ?? null)?.route?.target !== sessionId
  /** The other rows of a folded card: each may come from a thread of another room, so each is asked about. */
  const otherAdmissions = async (
    chosen: HqIntakeSelection,
    admit: (card: HqIntake) => Promise<RouterAdmission | null>
  ): Promise<RouterAdmission[] | null> => {
    const others = (chosenRows(chosen) ?? []).filter(({ id }) => id !== chosen.id)
    const admissions = await Promise.all(
      others.flatMap(({ intake }) => (guardedIntake(intake) ? [admit(intake)] : []))
    )
    const admitted = admissions.filter((admission) => admission !== null)
    return admitted.length === admissions.length ? admitted : null
  }
  ipcMain.handle(
    'hqIntake:prepareStart',
    async (event, worktreeId: unknown, prompt: unknown, chosen: HqIntakeSelection) => {
      if (
        !chosen ||
        typeof worktreeId !== 'string' ||
        typeof prompt !== 'string' ||
        !prompt ||
        (chosen.note !== undefined && typeof chosen.note !== 'string') ||
        (chosen.text !== undefined && typeof chosen.text !== 'string')
      ) {
        return null
      }
      const picked = legacyChoice(runtime, chosen, true)
      if (picked) {
        // Why: the older path has no receipt-only read; a repeat there can open a chat and send.
        if (chosen.check) {
          return { status: 'pending' }
        }
        const trusted = primaryLegacySender(event, picked)
        const started = await holdingRows(trusted.rows, async () => {
          const earlier = await sharedTurn(trusted)
          return earlier
            ? { result: notStarted(earlier) }
            : { result: await startLegacyRoute(runtime, store, worktreeId, prompt, trusted) }
        })
        return started ? started.result : { status: 'pending' }
      }
      const card = currentCard(chosen)
      if (!card) {
        return null
      }
      const fold = foldedLegacy(chosen, true)
      if (fold) {
        if (chosen.check) {
          return { status: 'pending' }
        }
        const trusted = primaryLegacySender(event, fold)
        const whole = everyLine(prompt, chosen, card)
        const given = await holdingRows(trusted.rows, async () => {
          const earlier = await sharedTurn(trusted)
          if (earlier) {
            return { result: notStarted(earlier) }
          }
          const started = await startLegacyRoute(runtime, store, worktreeId, whole, trusted)
          if (started && 'sessionId' in started && started.sessionId) {
            await legacyTaken('start', chosen, started.sessionId, fold.took?.rows ?? [])
          }
          return { result: started }
        })
        return given ? given.result : { status: 'pending' }
      }
      if (!guardedIntake(card)) {
        return { prompt }
      }
      const earlier = await earlierDelivery(chosen, card, 'start')
      if (earlier !== undefined) {
        return !earlier || earlier.state === 'refused'
          ? null
          : earlier.state === 'accepted'
            ? { sessionId: earlier.sessionId, recovered: true }
            : { status: earlier.state, waitingFor: earlier.sessionId, canCheck: true }
      }
      const path = () => store.getSettings().hqPath
      const repo = routerRepo(worktreeId)
      const selected = repo ? store.getRepo(repo) : null
      if (!selected) {
        return null
      }
      if (selected.connectionId) {
        return { status: 'remote' }
      }
      const hq = !!path() && selected.path === path()
      const current = () => {
        const live = store.getRepo(selected.id)
        return !!currentCard(chosen) && !!live && !live.connectionId && live.path === selected.path
      }
      const admit = (one: HqIntake) =>
        hqRouterAdmission(
          runtime,
          path,
          one,
          'manual-start',
          undefined,
          hq ? null : selected.id,
          true
        )
      const admission = await admit(card)
      const others = admission && (await otherAdmissions(chosen, admit))
      if (!admission || !others || !current()) {
        return null
      }
      const result = await intakeTurn(runtime, {
        card,
        scope: admission.scope,
        owner: true,
        carried: carried(),
        prompt: everyLine(
          hq ? manualHqPrompt(card, chosen) : manualRouterPrompt(prompt, card),
          chosen,
          card
        ),
        validate: () => {
          for (const one of [admission, ...others]) {
            requireCurrentRoute(one, current)
          }
        },
        target: async () => {
          const start = await launchHqBackgroundChat(
            runtime,
            { kind: 'existing', worktreeId },
            {
              intakeMark: hqIntakeLaunchMark(store, worktreeId)
            }
          )
          if (
            !start.ok ||
            start.worktreeId !== worktreeId ||
            !(await limitHqChatToAuto(start.sessionId, 'hq-slack-intake'))
          ) {
            return null
          }
          return { sessionId: start.sessionId, tabId: start.tabId }
        }
      }).catch(() => null)
      if (!result) {
        return null
      }
      unmarkReturned(card, result.state)
      if (result.state !== 'accepted') {
        return result.state === 'pending'
          ? {
              status: 'pending',
              canCheck: true,
              ...(result.sessionId ? { waitingFor: result.sessionId } : {})
            }
          : { status: 'rejected' }
      }
      await finishSend('start', chosen, card, result, admission)
      return { sessionId: result.sessionId, tabId: result.tabId, recovered: result.recovered }
    }
  )
  ipcMain.handle(
    'hqIntake:sendToSession',
    async (event, sessionId: unknown, prompt: unknown, chosen?: HqIntakeSelection) => {
      if (typeof sessionId !== 'string' || !text(prompt)) {
        return { ok: false, reason: 'gone' }
      }
      // Why (router v3 T1, 03.12 11:48): «Send» to the chat the router already gave this message is its «OK»,
      // not a second copy in that chat; the card's close that follows records it.
      const picked = chosen ? legacyChoice(runtime, chosen) : null
      if (picked) {
        if (chosen?.check) {
          return { ok: false, reason: 'no-chat', intakeStatus: 'pending' }
        }
        const trusted = primaryLegacySender(event, picked)
        const given = await holdingRows(trusted.rows, async () => {
          const earlier = await sharedTurn(trusted)
          return earlier ? notSent(earlier) : deliverLegacyRoute(sessionId, text(prompt), trusted)
        })
        return given ?? notSent({ pending: true })
      }
      const selected = chosen ? currentCard(chosen) : null
      if (chosen && !selected) {
        return { ok: false, reason: 'gone' }
      }
      const fold = chosen && selected ? foldedLegacy(chosen) : null
      if (chosen && selected && fold) {
        if (chosen.check) {
          return { ok: false, reason: 'no-chat', intakeStatus: 'pending' }
        }
        const trusted = primaryLegacySender(event, fold)
        const whole = everyLine(text(prompt), chosen, selected)
        const given = await holdingRows(trusted.rows, async () => {
          const earlier = await sharedTurn(trusted)
          if (earlier) {
            return notSent(earlier)
          }
          const sent = await deliverLegacyRoute(sessionId, whole, trusted)
          if (sent.ok) {
            const to = 'deliveredTo' in sent ? sent.deliveredTo : undefined
            await legacyTaken('send', chosen, to ?? sessionId, fold.took?.rows ?? [])
          }
          return sent
        })
        return given ?? notSent({ pending: true })
      }
      const earlier =
        chosen && selected ? await earlierDelivery(chosen, selected, 'send') : undefined
      if (earlier !== undefined) {
        return !earlier || earlier.state === 'refused'
          ? { ok: false, reason: 'gone' }
          : earlier.state === 'accepted'
            ? { ok: true, deliveredTo: earlier.sessionId }
            : {
                ok: false,
                reason: 'no-chat',
                intakeStatus: earlier.state,
                canCheck: true,
                waitingFor: earlier.sessionId
              }
      }
      const cards = deps.openItems().flatMap((item) => readHqIntake(item.refId) ?? [])
      const sends = (key: string) => runtime.pulseRouter().sends(key)
      const rows = (chosen && chosenRows(chosen)) ?? []
      // Why every row: a chat that has the first message still needs the ones folded under it.
      const already =
        rows.length > 1
          ? selected &&
            rows.every(({ intake }) =>
              sends(hqRouterLogKey(intake)).some(
                (send) => send.chat === sessionId && send.refusedAt === null
              )
            )
            ? selected
            : null
          : hqIntakeAlreadyWith(text(prompt), sessionId, selected ? [selected] : cards, sends)
      if (already) {
        console.info('[hq-router] send skipped: the chat already has', hqRouterLogKey(already))
        return { ok: true }
      }
      const routed = selected
        ? [selected].filter(guardedIntake)
        : cards.filter((card) => routedCardInPrompt(text(prompt), card))
      if (
        routed.some(holdIntake) ||
        (!chosen && legacyPromptHeld(text(prompt), runtime.pulseListInbox(false)))
      ) {
        return { ok: false, reason: 'gone' }
      }
      // Why: it closed after the card was shown, and a send would open it again.
      if (
        chosen &&
        ogeAddress(chosen, sessionId) &&
        runtime.pulseChats().isOpen(sessionId) === false
      ) {
        return { ok: false, reason: 'gone' }
      }
      let forward = text(prompt)
      const admissions: RouterAdmission[] = []
      const admit = (card: HqIntake, ownerPicked: boolean) =>
        hqRouterAdmission(
          runtime,
          () => store.getSettings().hqPath,
          card,
          'manual',
          sessionId,
          undefined,
          ownerPicked
        )
      for (const card of routed) {
        const admission = await admit(card, !!chosen && !ogeAddress(chosen, sessionId))
        if (!admission) {
          return { ok: false, reason: 'no-chat' }
        }
        admissions.push(admission)
        if (!card.route?.scope || card.route.target !== sessionId) {
          forward = manualRouterPrompt(forward, card)
        }
      }
      if (chosen && selected) {
        const others = await otherAdmissions(chosen, (card) =>
          admit(card, !suggested(chosen, sessionId))
        )
        if (!others) {
          return { ok: false, reason: 'no-chat' }
        }
        admissions.push(...others)
        forward = everyLine(forward, chosen, selected)
      }
      const current = () =>
        !routed.some(holdIntake) &&
        (chosen
          ? !!currentCard(chosen)
          : !legacyPromptHeld(text(prompt), runtime.pulseListInbox(false)))
      if (!current()) {
        return { ok: false, reason: 'gone' }
      }
      let denied = false
      const validate = () => {
        try {
          if (!current()) {
            throw new Error('Review the incoming message in Feed Approve.')
          }
          for (const admission of admissions) {
            requireCurrentRoute(admission, current)
          }
        } catch (error) {
          denied = true
          throw error
        }
      }
      const [accepted] = admissions
      const [source] = routed
      if (!accepted || !source) {
        return deliverLegacyRoute(sessionId, forward, current)
      }
      const result = await intakeTurn(runtime, {
        card: source,
        scope: accepted.scope,
        owner: true,
        carried: carried(),
        target: sessionId,
        prompt: forward,
        validate
      }).catch(() => null)
      if (!result || result.state === 'refused') {
        return { ok: false, reason: denied ? 'no-chat' : 'chat-closed' }
      }
      unmarkReturned(source, result.state)
      if (result.state !== 'accepted') {
        return {
          ok: false,
          reason: 'no-chat',
          intakeStatus: result.state,
          canCheck: true,
          ...(result.state === 'pending' && result.sessionId
            ? { waitingFor: result.sessionId }
            : {})
        }
      }
      if (chosen && selected) {
        await finishSend('send', chosen, selected, result, accepted)
      }
      return { ok: true, deliveredTo: result.sessionId }
    }
  )
  registerHqRouterLink(store, runtime, cache)
  ipcMain.handle(
    'hqIntake:later',
    (_event, itemId: unknown, project: unknown, note: unknown, confirmedRef?: unknown) => {
      const item = readItem(text(itemId))
      const shown = shownCard(text(itemId), text(confirmedRef))
      if (rowMovedOn(item, text(confirmedRef))) {
        return { ok: false, error: CARD_CHANGED }
      }
      const choice = { project: text(project) || null, note: text(note) }
      const folded = shown && shown.members.length > 1 ? shown : null
      const kept = folded
        ? keepFoldedInNotes(deps, folded, readItem, choice)
        : keepHqIntakeInNotes(deps, text(itemId), choice)
      if (kept.ok) {
        logAction(item, shown, 'later', null)
      }
      return kept
    }
  )
  // Custom build (hq-intake-thread, owner 03.11): the thread whole for «To work», read when it opens.
  const readIntakeThread = async (where: string, root: string, own: readonly string[]) =>
    withSlackReader(async (token, owner) => {
      const names = createSlackReadApi(token, owner, cache)
      const name = async (userId: string) =>
        people().find((person) => person.slackUserId === userId)?.name ??
        (await names.userName(userId))
      const api = createSlackLedgerApi(token, owner, name, (userId) => names.isBot(userId))
      const messages = (await api.thread?.(where, root, where.startsWith('D'))) ?? []
      // Why null: a page without the card's own message must not stand in for its words.
      return own.every((id) => messages.some(({ ts }) => ts === id))
        ? hqIntakeThreadOf(messages, owner, name, own, (lines) =>
            threadWords.read(where, root, lines)
          )
        : null
    }).catch((error: unknown) => {
      console.warn('[hq-intake-thread] thread not read', error)
      return null
    })
  ipcMain.handle(
    'hqIntake:thread',
    async (_event, channel: unknown, threadTs: unknown, ids: unknown) => {
      const where = text(channel)
      const root = text(threadTs)
      const own = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []
      return where && root ? readIntakeThread(where, root, own) : null
    }
  )
  /** Cards whose chat is being told to drop them: each wait ends when that chat takes the turn. */
  const withdrawing = new Set<string>()
  /** Why the record goes last: a close that failed leaves the card, and its chat still has the message. */
  const closeOne = async (...args: Parameters<typeof closeRow>) => {
    const closed = await closeRow(...args)
    deliveries.forget(text(args[0]))
    threadWords.forget(text(args[0]))
    return closed
  }
  const closeRow = async (
    itemId: unknown,
    asked: unknown,
    said: unknown,
    sessionId: unknown,
    confirmedRef?: unknown
  ) => {
    const item = runtime
      .pulseListInbox(true, { kind: HQ_INTAKE_KIND })
      .find((i) => i.id === text(itemId))
    // Why (T8): a skip sends nothing, so a hold on the message does not keep its Router card open.
    if (asked === 'skipped' ? isIncomingReview(item) : protectIncoming(item)) {
      throw new Error('Review this incoming request in Feed.')
    }
    const liveIntake = item ? readHqIntake(item.refId) : null
    const sentCard = asked === 'sent' ? readHqIntake(text(confirmedRef)) : null
    const sentPart =
      sentCard && item?.doneAt === null
        ? sentBeforeGrowth(liveIntake, threadWords.withHeard(item.id, sentCard, liveIntake))
        : null
    const readIntake = sentPart ?? liveIntake
    if (
      (asked === 'sent' || asked === 'ok' || asked === 'skipped') &&
      !sameIntakeUpdate(readIntake, readHqIntake(text(confirmedRef)))
    ) {
      throw new Error(CARD_CHANGED)
    }
    if (asked === 'sent' && item?.doneAt != null && readIntake?.directRequest) {
      return
    }
    // Why: the page may still show a card a Withdraw has closed; its Close must not bind the thread again.
    if (asked === 'ok' && item?.doneAt != null) {
      return
    }
    // Custom build (hq-request-ledger): the thread taken into a chat stays with that chat. Router v3 T9:
    // «Close» (`ok`) on a sent card takes the chat that has it now, so it never sends anything.
    const closing = hqIntakeCloseAction(
      asked,
      text(sessionId),
      readIntake,
      readIntake && asked === 'ok' ? runtime.pulseRouter().sends(hqRouterLogKey(readIntake)) : [],
      withdrawing.has(text(itemId))
    )
    // Owner 10.12: a ClickUp / mail / GitLab card — no Slack message, no router log, no 🤖 to move.
    if (readIntake && hqIsExternalChannel(readIntake.channel)) {
      return closeHqExternalIntake(
        readIntake,
        { ...closing, resolution: closing.resolution ?? (text(said) || null) },
        {
          deliver: (chatId, prompt) => deliverToNativeChat(chatId, prompt, 'hq-router'),
          close: (input) => closeHqIntake(deps, text(itemId), input)
        }
      )
    }
    // Why (Codex 04.12): the chat the router's record names, not the card's stale one.
    const intake = readIntake && closing.sent ? { ...readIntake, sent: closing.sent } : readIntake
    const { action, chat } = closing
    const resolution = closing.resolution ?? said
    const key = intake ? `slack:${intake.channel}:${intake.threadTs ?? intake.ts}` : null
    // X1: «Cancel» on a card the router sent by itself — the chat is told not to do it, the log says
    // `cancelled` (not ok, not wrong: it must not teach the router), the card closes. A chat that
    // could not take the turn leaves the card open and the error reaches the owner.
    if (action === 'cancelled') {
      const router = runtime.pulseRouter()
      withdrawing.add(text(itemId))
      const result = intake
        ? await hqIntakeSentCancel(intake, {
            deliver: (chatId, prompt) => deliverToNativeChat(chatId, prompt, 'hq-router'),
            cancelOutcome: (logKey, at) => router.cancelAutoOutcome(logKey, at),
            now: Date.now()
          }).finally(() => withdrawing.delete(text(itemId)))
        : null
      if (result !== 'cancelled') {
        throw new Error(
          result === 'undelivered'
            ? 'The chat could not take the cancel — it is closed or not running. The card stays open.'
            : 'Only a card the router sent by itself can be cancelled.'
        )
      }
      if (key) {
        runtime.pulseNoteAttributionSkip(key)
      }
      // Router v3 T1: no chat has it now — the 🤖 comes off.
      if (intake) {
        routerDeps().taken?.(intake, false)
        hqIntakeFollowUpsLeft(intake, 'cancelled', (logKey, had, why) =>
          runtime.pulseRouter().recordRefusal(logKey, had, Date.now(), why)
        )
      }
      return closeHqIntake(deps, text(itemId), {
        action: 'skipped',
        resolution: text(resolution) || 'Cancelled'
      })
    }
    // Custom build (hq-request-ledger, hq-router graph 26.11): the owner's choice keeps the thread with
    // that chat, binds it to the task and goes into the router's log — the week's evidence.
    if (action === 'sent' && chat && intake) {
      recordOwnerSend(intake, chat)
    }
    // Router v2 T5: a card the router had sent by itself — «OK» or «Wrong chat» (a new chat comes with
    // no session id); the chat that had it ignores it, and the owner's chat is the outcome.
    if (action === 'sent' && intake?.sent) {
      const router = runtime.pulseRouter()
      if ((chat || 'new') !== intake.sent.chat) {
        hqIntakeFollowUpsLeft(intake, 'wrong-chat', (logKey, had, why) =>
          router.recordRefusal(logKey, had, Date.now(), why)
        )
      }
      void hqIntakeSentClose(intake, chat || 'new', {
        deliver: (wrong, prompt) => deliverToNativeChat(wrong, prompt, 'hq-router'),
        rewriteOutcome: (logKey, input) => router.rewriteAutoOutcome(logKey, input),
        now: Date.now()
      }).catch((error: unknown) => console.warn('[hq-router] sent card close not handled', error))
    }
    // T0 (router v2): a card closed with no chat ends in the router's log too.
    if (intake && !(action === 'sent' && chat)) {
      runtime.pulseRouter().logOutcome(hqRouterLogKey(intake), {
        outcome: action === 'sent' ? 'sent' : 'skipped',
        at: Date.now(),
        reason: action === 'sent' ? 'closed-without-chat' : 'skipped'
      })
    }
    // Custom build (hq-attribution-log): a skipped card says nothing about its guesses.
    if (action !== 'sent' && key) {
      runtime.pulseNoteAttributionSkip(key)
    }
    // Why: a message that joined after the send never reached the chat, so it stays open on its own card.
    const closeWith = sentPart
      ? {
          ...deps,
          markDone: () => void runtime.pulseIntake().finishDirectSend(text(itemId), sentPart)
        }
      : deps
    return closeHqIntake(closeWith, text(itemId), {
      action: action === 'sent' ? 'sent' : 'skipped',
      resolution: text(resolution) || 'Handled'
    })
  }
  const cardToProject = cardToProjectActions(runtime, store, {
    current: currentCard,
    legacy: (one) => !!legacyChoice(runtime, one) || !!foldedLegacy(one),
    takenBy: (one, card) => deliveries.takenBy(one.id, card),
    earlier: (one, card) => earlierDelivery(one, card, 'send'),
    others: otherAdmissions,
    everyLine,
    carried,
    finish: finishSend,
    has: (one, card, chat) => {
      const router = runtime.pulseRouter()
      const rows = chosenRows(one)?.map(({ intake }) => intake) ?? [card]
      // Why every message: a line folded into a card after the router's send may not have gone with it.
      return rows.every((row) => {
        const ids = [...new Set([...messageIds(row), ...(row.lastTs ? [row.lastTs] : [])])]
        // Why: a ledger card names its root and newest reply; no receipt can tell of a line between them.
        if (row.conversationId && row.text.split('\n').length > ids.length) {
          return false
        }
        const sends = ids.map((ts) => router.sends(hqRouterLogKey({ channel: row.channel, ts })))
        // A card from before that record names its chat itself.
        return ids.length === 1 && sends[0].length === 0
          ? row.sent?.chat === chat && !row.notMine?.some((no) => no.chat === chat)
          : sends.every((all) => all.some((send) => send.chat === chat && send.refusedAt === null))
      })
    },
    closeHad: async (one, chat) => {
      const item = readItem(one.id)
      const shown = shownCard(one.id, one.refId)
      if (item?.doneAt !== null) {
        return
      }
      for (const { id, refId } of chosenRows(one) ?? [one]) {
        await closeOne(id, 'sent', 'Sent to the project lead', chat, refId).catch(
          (error: unknown) => console.warn('[hq-router] a sent card stays open:', error)
        )
      }
      logAction(item, shown, 'send', chat)
    },
    close: async (one, card, chat) => {
      const whole = deliveries.takenBy(one.id, card) === chat
      // Why: no window close follows this send, so nothing is left for it to skip.
      sentLogged.delete(one.id)
      if (whole && readItem(one.id)?.doneAt === null) {
        await closeOne(one.id, 'sent', 'Sent to the project lead', chat, one.refId).catch(
          (error: unknown) => console.warn('[hq-router] a sent card stays open:', error)
        )
      }
    },
    returned: (card) => unmarkReturned(card, 'rejected'),
    thread: (card) => withWholeThread(card, readIntakeThread),
    rows: (one) => (chosenRows(one) ?? [one]).map(({ id }) => id),
    rowState: (id) => {
      const item = readItem(id)
      return item?.doneAt === null ? 'open' : item?.doneAction === 'sent' ? 'sent' : 'closed'
    }
  })
  provideHqCardToProject(cardToProject)
  ipcMain.handle('hqIntake:sendToProject', (_event, slug: unknown, chosen: unknown) =>
    cardToProject.send(slug, chosen)
  )
  ipcMain.handle('hqIntake:projectLeadStates', (_event, slugs: unknown, chosen: unknown) =>
    cardToProject.states(slugs, chosen)
  )
  ipcMain.handle(
    'hqIntake:close',
    async (
      _event,
      itemId: unknown,
      asked: unknown,
      said: unknown,
      sessionId: unknown,
      confirmedRef?: unknown
    ) => {
      const id = text(itemId)
      const item = readItem(id)
      const shown = shownCard(id, text(confirmedRef))
      const logged = asked === 'sent' && sentLogged.delete(id)
      const seen = text(confirmedRef)
      if (asked !== 'cancelled' && (rowMovedOn(item, seen) || rowUnnamed(item, seen))) {
        // Why: the send is done; its chat's words close here, and what joined the row since stays open.
        if (logged) {
          if (grewSince(id, seen)) {
            await closeOne(id, 'sent', said, sessionId, seen)
          }
          return
        }
        throw new Error(CARD_CHANGED)
      }
      if (shown && shown.members.length > 1 && asked !== 'cancelled') {
        // Why: the send closed the rows its chat got; one that changed since is not this card's any more.
        if (logged) {
          return
        }
        const rows = rowsAsShown(shown.members, readItem, asked === 'skipped')
        if (!rows) {
          throw new Error(CARD_CHANGED)
        }
        if (asked === 'ok') {
          // It throws for a message its chat gave back: before any row closes, not between two.
          for (const { intake } of rows) {
            hqIntakeCloseAction(
              asked,
              '',
              intake,
              runtime.pulseRouter().sends(hqRouterLogKey(intake))
            )
          }
        }
        for (const row of rows) {
          await closeOne(row.id, asked, said, sessionId, row.refId)
        }
      } else {
        await closeOne(itemId, asked, said, sessionId, confirmedRef)
      }
      if (!logged && item?.doneAt === null) {
        const action =
          asked === 'sent'
            ? 'send'
            : asked === 'ok'
              ? 'ok'
              : asked === 'cancelled'
                ? 'cancel'
                : 'skip'
        logAction(item, shown, action, asked === 'sent' ? text(sessionId) || null : null)
      }
    }
  )
}
