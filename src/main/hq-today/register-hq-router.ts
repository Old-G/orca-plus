import { holdIntake } from './hq-incoming-hold'
// Custom build (hq-router, plan router T1, owner 26.11): the 👾 router wired to Orca+ — open chats from
// the journal, crumbs and bound threads from Orca+'s records, Jev with the key from Orca+'s environment
// (or the env file the settings name), the small Claude model as the fallback.
/* eslint-disable max-lines -- Why: router v3 T1 adds the 🤖 and the series to a file at the limit; T2–T4 edit it in parallel, so it splits after they land */
import { hqRouterMaySend } from './hq-router-mode'
import { hqRouterOff } from '../../shared/hq-router-mode'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ipcMain } from 'electron'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  hqIntakeKey,
  hqIntakePrompt,
  type HqIntake
} from '../../shared/hq-slack-intake'
import type { HqRoute, HqRouterChat } from '../../shared/hq-router'
import { HQ_ANCHOR_OUTSIDE } from '../../shared/hq-router-anchor'
import type { HqAnchorHint } from '../orca-plus/pulse/pulse-router-anchor-hint'
import {
  hqRouterDispatchable,
  hqRouterAnchorRecheck,
  hqRouterDispatchRoute,
  hqIntakeWithSlackText,
  withDmWriter
} from './hq-router-dispatch'
import { hqRouterSendFirstDeps } from './hq-router-send-first-deps'
import { hqRouterSeriesMs, hqRouterTakenDeps } from './hq-router-taken-deps'
import { anchorProofTarget, gateAndLogRoute } from './hq-router-auto-gate'
import { hqLoopQuestion } from '../../shared/hq-open-loop-text'
import { readHqRoute } from '../../shared/hq-router-model'
import { hqChatTabIds } from '../hq-sessions/hq-session-live'
import {
  hqRouterChatsNow,
  hqRouterChatsWithPlans,
  hqRouterRunsDir,
  routerWorkSession,
  type HqRouterPlanScan
} from './hq-router-chats'
import { hqRouterLogKey } from './hq-intake-close-route'
import { startHqNewMarkChat } from './hq-new-mark-chat'
import { newMarkChatDeps } from './hq-new-mark-chat-deps'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { intakeTurn } from './hq-intake-turn'
import { withSlackReader } from '../slack/slack-reader'
import { createSlackReadApi, type SlackReaderCache } from '../slack/slack-reader-api'
import { createSlackLedgerApi } from '../slack/slack-ledger-api'
import { observeRouter } from './hq-router-observe'
import {
  anchorLookup,
  heldForLink,
  threadAddress,
  withExact,
  withThreadAddress,
  answerNamesTask,
  askerChoice,
  withAskerKept
} from './hq-router-thread-address'
import { hqRouterContext, choiceOutranksAnchor, scopedAnchor } from './hq-router-context'
import { readHqRouterScope } from './hq-router-source'
import { scopedPage, type HqRouterScope } from './hq-router-scope'
import { readBoardLabels } from './hq-board-labels'
import {
  hqRouterProjectDeps,
  hqRouterProjectList,
  noteRouteProjects,
  reviewWithProjects,
  withProjects
} from './hq-router-route-projects'
import { hqProjectLeads, hqRouterReview, hqRouterWork, taskProjects } from './hq-router-work'
import {
  cardBinding,
  guessedHqChat,
  hqChatOfBinding,
  hqChatSession,
  hqTargetRoute
} from './hq-router-hq-chat'
import { HQ_JOURNAL_ALL_ROOMS } from '../../shared/hq-journal'
import { hqReadPlanTexts } from '../hq-journal/hq-lead-plan-line'
import {
  chatsStillScoped,
  hqRouterAllowed,
  hqRouterAdmission,
  requireCurrentRoute
} from './hq-router-guard'
import { listHqProjectPages } from '../hq-project-pages/hq-project-pages'
import { readHqSlackMessageDraft } from './hq-slack-message-draft'
import {
  HQ_ROUTER_FALLBACK_MODEL,
  hqRouterJevCall,
  hqRouterKey,
  hqRouterMarkLine,
  hqRouterTextDraft,
  routeHqIntake,
  type HqRouterDeps
} from './hq-router'
import { HQ_INTAKE_SETTLED_ACTION, type HqSlackIntakeDeps } from './hq-slack-intake'
import {
  hqIntakeFallbackSummary,
  hqIntakeNamedProject,
  type HqIntakeDraft
} from './hq-slack-intake-suggest'
import { generateHqText } from './hq-task-questions'
import { writeHqRouterLog } from './hq-router-log'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'

/** T0 (router v2): the settings' env file, else `hq-router.env` in Orca+'s settings folder. */
export function hqRouterKeyFilePath(configured: string | null | undefined): string {
  return configured?.trim() || join(getAppEnvironment().getPath('userData'), 'hq-router.env')
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf-8')
  } catch {
    return null
  }
}

export function hqRouterSavedKey(store: Store): string | null {
  return hqRouterKey(
    process.env,
    hqRouterKeyFilePath(store.getSettings().hqRouterKeyFile),
    readText
  )
}

/** Router v4 T3b (owner 08.12 «давай А»): the anchor resolver's chat and «why here» for a 👾, logged as a
 *  hint beside the route; it never changes the route, and a failure only warns. */
function noteAnchorHint(runtime: OrcaRuntimeService, draft: HqIntakeDraft): HqAnchorHint | null {
  try {
    return runtime.pulseRouterAnchor().hint(anchorLookup(draft), Date.now())
  } catch (error) {
    console.warn('[hq-router] anchor hint failed', error)
    return null
  }
}

/** Router v4 T4: a guessed route replaced by the dispatcher's send by the anchor, when its evidence holds;
 *  a failure keeps the guess (the card). */
async function dispatchByAnchor(
  runtime: OrcaRuntimeService,
  store: Store,
  draft: HqIntakeDraft,
  hint: HqAnchorHint | null,
  routed: HqRoute,
  chats: () => Promise<HqRouterChat[]>,
  thread: readonly string[]
): Promise<HqRoute> {
  if (!hint?.ok || !hqRouterDispatchable(routed) || hqLoopQuestion(draft.text) === 'own') {
    return routed
  }
  try {
    const call = runtime.pulseRouterAnchor().dispatch(hint, { at: draft.at, venue: draft.venue })
    // Why the tabs and the chats again (Codex 08.12): while the model was thinking the owner may have
    // closed the target's tab, its plan row may have gone DONE or its Lead handed over — a fresh list.
    return call.auto
      ? hqRouterDispatchRoute(
          routed,
          call,
          await chats(),
          [draft.text, ...thread].join('\n'),
          hqChatTabIds(store)
        )
      : routed
  } catch (error) {
    console.warn('[hq-router] dispatch failed', error)
    return routed
  }
}

type HqThreadLine = { ts: string; text: string; mine: boolean }

/** A Slack thread's messages, read with the owner's token — as the router reads them; null with no reader. */
function readHqThread(
  cache: SlackReaderCache,
  channel: string,
  threadTs: string
): Promise<HqThreadLine[] | null> {
  return withSlackReader(async (token, owner) => {
    const names = createSlackReadApi(token, owner, cache)
    const api = createSlackLedgerApi(
      token,
      owner,
      async (userId) => names.userName(userId),
      (userId) => names.isBot(userId)
    )
    const dm = channel.startsWith('D')
    return ((await api.thread?.(channel, threadTs, dm)) ?? []).map(({ ts, text, user }) => ({
      ts,
      text,
      mine: user === owner
    }))
  })
}

/** The send-time recheck's read: the whole thread in one snapshot and the card's own messages in it, as
 *  Slack has them now; null when it runs past one page, lacks a message, or there is no reader. */
function readHqThreadSnapshot(
  cache: SlackReaderCache,
  channel: string,
  threadTs: string,
  markedTs: readonly string[]
): Promise<{ texts: string[]; marked: string[] } | null> {
  return withSlackReader(async (token, owner) => {
    const names = createSlackReadApi(token, owner, cache)
    const api = createSlackLedgerApi(
      token,
      owner,
      async (userId) => names.userName(userId),
      (userId) => names.isBot(userId)
    )
    // Why the whole thread (ship review 09.12): a task named on a later page must count; a thread that
    // could not be read to its end sends nothing (null), as no reader does.
    return api.threadTextsComplete
      ? await api.threadTextsComplete(channel, threadTs, markedTs)
      : null
  })
}

/** The route with its thread's address, marked exact when proved; a failure leaves the route as it was. */
async function placeByThread(
  runtime: OrcaRuntimeService,
  scope: HqRouterScope,
  draft: HqIntakeDraft,
  /** Null when a plan could not be read: the route keeps its own chat. */
  plans: ReadonlyMap<string, string> | null,
  route: HqRoute,
  thread: () => Promise<HqThreadLine[] | null>
): Promise<HqRoute> {
  try {
    const address = plans && threadAddress(runtime, scope, draft, plans)
    const lines = address && (await thread().catch(() => null))
    const placed = heldForLink(
      runtime,
      draft,
      withThreadAddress(runtime, route, address, answerNamesTask(draft, lines))
    )
    // Why: the send log holds all of ours and the address rests on the newest, so a later line of his was
    // typed by hand and may be what they answer. A thread read without the answer itself was cut short.
    const typed = lines?.some(
      ({ mine, ts }) =>
        mine && Number(ts) > Number(address?.askedTs) && Number(ts) < Number(draft.ts)
    )
    const proved = !typed && lines?.some(({ ts }) => ts === draft.ts)
    return withExact(runtime, draft, placed, proved ? address : null)
  } catch (error) {
    console.warn('[hq-router] thread address failed', error)
    return route
  }
}

/** The dispatcher's target re-read right before its send: fresh chats and tabs, and the message with its
 *  thread read again (Codex 09.12) — the text the dispatch checked; a failure sends nothing. */
async function anchorStillTakes(
  runtime: OrcaRuntimeService,
  store: Store,
  cache: SlackReaderCache,
  intake: HqIntake,
  target: string,
  scope: HqRouterScope
): Promise<HqIntake | null> {
  const hqPath = store.getSettings().hqPath
  let scanned: HqRouterPlanScan | null = null
  // Why (Codex r2 on #172): the send forwards the card's messages as the recheck last read them, not the
  // card's older copy — an edit («proceed» → «cancel») that still routes here must not forward the old ask.
  let fresh: { texts: string[]; marked: string[] } | null = null
  const takes = await hqRouterAnchorRecheck(target, {
    text: intake.text,
    // Why the message's own ts without a thread (ship review 09.12 r4): a reply may come under a root
    // marked before it had one; Slack answers a root with no replies as a thread of one. Every message
    // of the card must be in it (r5): the check reads their text as it is now, not the card's copy.
    thread: async () => {
      if ((await readHqRouterScope(runtime, hqPath, intake))?.key !== scope.key) {
        return null
      }
      fresh = await readHqThreadSnapshot(cache, intake.channel, intake.threadTs ?? intake.ts, [
        intake.ts,
        ...(intake.more ?? [])
      ])
      return fresh?.texts ?? null
    },
    chats: () => {
      // Why the start time and folder: a plan written once the scan began, or runs/ leading elsewhere, is
      // read again (or sends nothing) before the send.
      const at = Date.now()
      const runs = hqPath ? hqRouterRunsDir(hqPath) : null
      return hqRouterChatsWithPlans(
        runtime,
        at,
        hqChatTabIds(store),
        hqPath,
        true,
        (texts) => {
          scanned = { texts, at, runs }
        },
        scope
      )
    },
    chatsNow: (chat, tabs) => {
      // Why (ship review 09.12 r5): HQ's folder changed during the reads — the plans checked are not the
      // ones that decide now.
      if (store.getSettings().hqPath !== hqPath) {
        throw new Error('the HQ folder changed during the recheck')
      }
      return hqRouterChatsNow(runtime, tabs, hqPath, chat, scanned, scope)
    },
    // Why the dispatcher again (Codex ship review): another chat on the task may have woken meanwhile.
    dispatched: () => {
      const anchor = runtime.pulseRouterAnchor()
      const hint = scopedAnchor(
        anchor.fresh(anchorLookup(intake), Date.now()),
        (id) => runtime.pulseGetSession(id)?.workspace === scope.room
      )
      const call = anchor.dispatch(hint, { at: intake.at, venue: intake.venue })
      return call.auto && call.target === target
    },
    tabs: () => hqChatTabIds(store),
    sent: () => hqIntakeWithSlackText(intake, fresh)?.text ?? null
  })
  return takes ? hqIntakeWithSlackText(intake, fresh) : null
}

/** Router v4 T5: the hint T3b logged for this 👾 rides on its route, so the card can say «why here». Only
 *  a note on the card — the pick, the class and what is sent stay as the router made them. No hint for a
 *  🆕 or a non-mark: noteAnchorHint is not asked then. */
function withAnchorHint(
  route: HqRoute,
  hint: HqAnchorHint | null,
  venue: HqIntakeDraft['venue']
): HqRoute {
  return hint?.why
    ? { ...route, anchor: { target: anchorProofTarget(hint, venue), why: hint.why } }
    : route
}

/** The router's part of the 👾 watch; empty while the router is off. */
export function hqRouterIntakeDeps(
  store: Store,
  runtime: OrcaRuntimeService,
  cache: SlackReaderCache
): Pick<
  HqSlackIntakeDeps,
  | 'route'
  | 'routeAllowed'
  | 'routerPreTrial'
  | 'newMarkPreTrial'
  | 'autoSend'
  | 'settle'
  | 'noteMark'
  | 'cardRoute'
  | 'saveCardRoute'
  | 'sendFirst'
  | 'taken'
  | 'seriesMs'
> {
  const on = (): boolean => !hqRouterOff(store.getSettings())
  if (!on()) {
    return {}
  }
  const path = () => store.getSettings().hqPath
  const pick = async (
    draft: HqIntakeDraft,
    opts?: { mark?: boolean; manual?: boolean }
  ): Promise<HqRoute | null> => {
    const settings = store.getSettings()
    if (!on()) {
      return null
    }
    const hqPath = settings.hqPath
    const review = () => hqRouterReview('Confirm the source room and work before choosing a chat')
    const scope = await readHqRouterScope(runtime, hqPath, draft).catch(() => null)
    if (!hqPath || !scope || path() !== hqPath) {
      return review()
    }
    const router = runtime.pulseRouter()
    let messages: ReturnType<typeof readHqThread> | undefined
    const thread = () =>
      (messages ??= draft.threadTs
        ? readHqThread(cache, draft.channel, draft.threadTs)
        : Promise.resolve(null))
    if (scope.hqTarget) {
      const raw = opts?.mark && !draft.newMark ? noteAnchorHint(runtime, draft) : null
      const inScope = (id: string) => {
        const session = runtime.pulseGetSession(id)
        return (
          !!session && (!!hqChatSession(runtime, id) || routerWorkSession(runtime, scope, session))
        )
      }
      const anchor = scopedAnchor(raw, inScope)
      const route = hqTargetRoute(runtime, draft, scope)
      // Why (20.12): an anchor outside the room still vetoes send-first, but its chat is not shown.
      const hidden: HqRoute =
        raw?.ok && !anchor
          ? {
              ...route,
              anchor: {
                target: HQ_ANCHOR_OUTSIDE,
                why: 'The reply anchors to a chat outside this room'
              }
            }
          : withAnchorHint(route, anchor, draft.venue)
      const texts = await hqReadPlanTexts(hqPath).catch(() => null)
      return gateAndLogRoute(
        await placeByThread(runtime, scope, draft, texts, hidden, thread),
        {
          mark: opts?.mark === true,
          direct: draft.directRequest === true,
          manual: opts?.manual === true,
          byHand: !hqRouterMaySend(draft),
          settings,
          router,
          key: hqRouterLogKey(draft),
          threadTs: draft.threadTs
        },
        Date.now()
      )
    }
    const waitings = draft.newMark
      ? []
      : router.roomWaitings(scope, draft.authorSlackId, Date.now())
    scope.focus = taskProjects(draft, waitings)
    const pages = draft.newMark
      ? []
      : (await listHqProjectPages(hqPath)).filter((page) => scopedPage(scope, page))
    const projects = hqRouterProjectDeps(
      draft,
      scope,
      hqRouterProjectList(pages, await readBoardLabels(hqPath, scope.room))
    )
    const binding = draft.newMark ? null : cardBinding(runtime, draft)
    const hqGuess = guessedHqChat(runtime, scope, binding)
    const hqBound = hqChatOfBinding(runtime, scope, binding) ?? hqGuess
    if (!draft.newMark && !scope.focus.tasks.length) {
      const named = hqIntakeNamedProject(draft, pages)?.slug.toLowerCase()
      if (!hqBound && scope.placeProject && named && scope.placeProject !== named) {
        return {
          ...withProjects(review(), projects, [scope.placeProject, named]),
          scope: scope.key
        }
      }
      const project = scope.placeProject ?? named
      if (project) {
        scope.focus.projects = [project]
      }
    }
    const key =
      // Why also for a named task: its chat never comes from a model, its project may.
      draft.newMark || scope.watchedLead
        ? null
        : hqRouterKey(process.env, hqRouterKeyFilePath(settings.hqRouterKeyFile), readText)
    const current = async () =>
      on() &&
      path() === hqPath &&
      (await readHqRouterScope(runtime, hqPath, draft))?.key === scope.key &&
      chatsStillScoped(runtime, scope, chats)
    let plans: ReadonlyMap<string, string> = new Map()
    const freshChats = (): Promise<HqRouterChat[]> =>
      hqRouterChatsWithPlans(
        runtime,
        Date.now(),
        hqChatTabIds(store),
        hqPath,
        true,
        (texts) => {
          plans = texts
        },
        scope
      )
    const chats = draft.newMark ? [] : await freshChats()
    const ids = new Set(chats.map((c) => c.sessionId))
    const initial = opts?.mark && !draft.newMark ? noteAnchorHint(runtime, draft) : null
    const scoped = scopedAnchor(
      initial,
      (id) =>
        ids.has(id) ||
        (!!hqBound && runtime.pulseGetSession(id)?.workspace === HQ_JOURNAL_ALL_ROOMS)
    )
    const chosen = choiceOutranksAnchor(draft, binding, initial)
    const jevCall = key ? hqRouterJevCall(key) : null
    const jev: HqRouterDeps['jev'] = jevCall
      ? async (body, signal) => ((await current()) ? jevCall(body, signal) : null)
      : null
    const addressed = async (from: HqRoute): Promise<HqRoute> => {
      const to = await placeByThread(runtime, scope, draft, plans, from, thread)
      return to.target === from.target ? to : withProjects(to, projects, [to.project])
    }
    if (initial && !scoped && !chosen) {
      const asked = await reviewWithProjects(draft, review(), { projects, jev }, () =>
        draft.threadTs ? thread().then((read) => read?.map(({ text }) => text) ?? null) : null
      )
      const placed = await addressed(asked)
      // Why: an open chat of the task they name goes on with the work; a closed one gives way to it.
      // Why the whole thread: Send forwards it, so a second task in it leaves the answer with who asked.
      const read = placed.reopen ? await thread().catch(() => null) : null
      const asker = placed.reopen ? runtime.pulseGetSession(placed.target) : null
      const work =
        read && asker && answerNamesTask(draft, read)
          ? hqRouterWork(
              { ...draft, text: [draft.text, ...read.map(({ text }) => text)].join('\n') },
              scope,
              waitings,
              chats,
              pages,
              (project) => hqProjectLeads(runtime, project, plans),
              []
            )
          : null
      const shown =
        asker && work && work.target !== 'new'
          ? {
              ...withAskerKept(work, askerChoice(runtime, asker)),
              manual: true,
              askFirst: true,
              waitsForSend: true,
              auto: false,
              autoClass: null
            }
          : placed
      return (await current()) ? { ...shown, scope: scope.key } : review()
    }
    // Why: a guess stands in for the closed chat the anchor names; an anchor to other work still conflicts.
    const closed = hqGuess ? binding?.chat : null
    const hint = chosen || (scoped?.ok && scoped.target === closed) ? null : scoped
    let threadText: string[] = []
    const observe = observeRouter()
    const routed = await routeHqIntake(draft, {
      ...hqRouterContext(
        runtime,
        scope,
        draft,
        chats,
        waitings,
        pages,
        plans,
        hint,
        observe?.candidates
      ),
      observe,
      thread: async (channel, threadTs) => {
        const read =
          channel === draft.channel && threadTs === draft.threadTs
            ? await thread()
            : await readHqThread(cache, channel, threadTs)
        threadText = read?.map((message) => message.text) ?? []
        return read && threadText
      },
      jev,
      projects,
      fallback: async (prompt) => {
        return (await current())
          ? generateHqText(
              prompt,
              {
                emptyResultName: 'router choice',
                operation: 'hq-slack-intake',
                model: HQ_ROUTER_FALLBACK_MODEL
              },
              {
                settings: store.getSettings(),
                cwd: hqPath,
                getAgentEnvResolvers: () => runtime.getCommitMessageAgentEnvironmentResolvers()
              }
            )
          : { ok: false, error: 'The source room changed.' }
      },
      crumbs: settings.hqRouterCrumbs !== false,
      now: Date.now
    })
    const sent = hint
      ? await dispatchByAnchor(runtime, store, draft, hint, routed, freshChats, threadText)
      : routed
    const done = sent === routed ? routed : withProjects(sent, projects, [sent.project])
    // Why: the owner's choice picks the chat; an anchor to another one keeps the card his until Send.
    const disputed =
      chosen && done.target !== 'new' && !(scoped?.ok && scoped.target === done.target)
    const linkedAsker =
      disputed && scoped?.ok && !scoped.revive ? runtime.pulseGetSession(scoped.target) : null
    const offered = withDmWriter(done, hint, chats)
    const shown = await addressed({
      ...withAnchorHint(
        linkedAsker ? withAskerKept(offered, askerChoice(runtime, linkedAsker)) : offered,
        chosen ? scoped : hint,
        draft.venue
      ),
      ...(disputed
        ? {
            askFirst: true,
            guessedChat: true,
            why: `${done.why} — check: the message it links came from another chat`
          }
        : {})
    })
    if (!(await current())) {
      return review()
    }
    const at = Date.now()
    const decision = gateAndLogRoute(
      { ...shown, scope: scope.key },
      {
        mark: opts?.mark === true,
        direct: draft.directRequest === true,
        manual: opts?.manual === true,
        byHand: !hqRouterMaySend(draft),
        settings,
        router,
        key: hqRouterLogKey(draft),
        threadTs: draft.threadTs
      },
      at
    )
    void observe?.record(hqRouterLogKey(draft), at, routed, decision)
    return decision
  }
  const route: typeof pick = async (draft, opts) =>
    noteRouteProjects(await pick(draft, opts), (offered) =>
      runtime.pulseRouter().logProjects(hqRouterLogKey(draft), offered, Date.now())
    )
  const taken = hqRouterTakenDeps(() => store.getSettings())
  return {
    route,
    routeAllowed: (card, target) =>
      hqRouterAllowed(runtime, path, card, target ? 'continue' : 'restore', target),
    // Router v3 T1 (03.12): the 🤖 and the series window, both from the settings.
    sendFirst: {
      ...hqRouterSendFirstDeps(runtime, () => store.getSettings().hqPath || null),
      taken
    },
    taken,
    seriesMs: () => hqRouterSeriesMs(store.getSettings()),
    // Why (T7): a To work card is routed once; the router keeps the answer by the card's key.
    cardRoute: (key) => {
      const kept = runtime.pulseRouter().cardRoute(key)
      const cached = kept ? readHqRoute(kept.route) : null
      return kept && (!cached || cached.scope)
        ? { route: cached, at: kept.at, tries: kept.tries }
        : null
    },
    saveCardRoute: (key, routed, at) => runtime.pulseRouter().saveCardRoute(key, routed, at),
    noteMark: (key, outcome) => hqRouterMarkLine(key, outcome, writeHqRouterLog, Date.now()),
    routerPreTrial: (current) => {
      const settings = store.getSettings()
      if (hqRouterOff(settings)) {
        return null
      }
      if (Array.isArray(settings.hqRouterPreTrial)) {
        return new Set(settings.hqRouterPreTrial)
      }
      store.updateSettings({ hqRouterPreTrial: [...current] })
      return new Set(current)
    },
    newMarkPreTrial: (current) => {
      const settings = store.getSettings()
      if (Array.isArray(settings.hqRouterNewPreTrial)) {
        return new Set(settings.hqRouterNewPreTrial)
      }
      store.updateSettings({ hqRouterNewPreTrial: [...current] })
      return new Set(current)
    },
    // Why only a thread his own «Send» bound (owner 26.11): the trial sends nothing else by itself —
    // and, since 28.11, a message he marked 🆕, which starts a new chat.
    autoSend: async (intake: HqIntake) => {
      const route = intake.route
      if (holdIntake(intake)) {
        return false
      }
      if (!on() || route?.auto !== true || !route.scope || route.manual || route.askFirst) {
        return false
      }
      if (route.how === 'new-mark') {
        const allowed = () =>
          hqRouterAdmission(runtime, path, intake, 'start', undefined, intake.repoId)
        if (!(await allowed())) {
          return false
        }
        const deps = newMarkChatDeps(store, runtime, intake)
        return startHqNewMarkChat(intake, {
          ...deps,
          deliver: async (id, prompt) => {
            const admission = await allowed()
            return !!admission && deps.deliver(id, prompt, () => requireCurrentRoute(admission, on))
          }
        })
      }
      if (route.target === 'new') {
        return false
      }
      // Why again (Codex 08.12): a new 👾 card's guess runs a model after the dispatch; the anchor's
      // target may have handed over or gone DONE meanwhile — then no send, the card stays.
      const admission = await hqRouterAdmission(runtime, path, intake, 'send', route.target)
      if (!admission) {
        return false
      }
      let sent = intake
      if (route.how === 'anchor') {
        const scope = await readHqRouterScope(runtime, path(), intake)
        const fresh =
          scope?.key === route.scope
            ? await anchorStillTakes(runtime, store, cache, intake, route.target, scope)
            : null
        if (!fresh) {
          return false
        }
        sent = fresh
      }
      // Why the time before the send (Codex 09.12): a turn that ends while the tab is revealed still
      // comes after the send, so the card's done and «не моё» see it.
      const at = Date.now()
      const outcome = await intakeTurn(runtime, {
        card: intake,
        settleReceipt: true,
        target: route.target,
        scope: admission.scope,
        prompt: hqIntakePrompt(sent, { projectName: route.project, note: '' }),
        validate: () => requireCurrentRoute(admission, on)
      })
      const went = outcome.state === 'accepted'
      // Router v4 T2: a full-auto send is in the chat event log as the send-first one is. Since its card
      // stays up (owner 09.12), it is in router_sends too — the card's OK, «не моё» and a waiting's
      // answer read who has the message there — and its outcome is `auto` at once, as the settle wrote it.
      if (went) {
        const key = hqRouterLogKey(intake)
        runtime.pulseRouter().recordSend(key, route.target, at)
        runtime.pulseRouter().logOutcome(key, { outcome: 'auto', at, chosen: route.target })
      }
      return went
    },
    settle: (dedupeKey) => {
      const item = runtime
        .pulseListInbox(false, { kind: 'hq-intake' })
        .find((entry) => entry.dedupeKey === dedupeKey)
      if (item) {
        runtime.pulseSettleInboxCard(item.id, HQ_INTAKE_SETTLED_ACTION)
        runtime.pulseRouter().reconcileOutcomes(Date.now())
      }
    }
  }
}

const PERMALINK = /\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})(?:\?[^#\s]*?thread_ts=(\d+\.\d+))?/

/** Channel, message ts and thread root of a Slack message link; null for anything else. */
export function parseHqRouterLink(
  url: string
): { channel: string; ts: string; threadTs: string | null } | null {
  const match = PERMALINK.exec(url)
  return match
    ? { channel: match[1], ts: `${match[2]}.${match[3]}`, threadTs: match[4] ?? null }
    : null
}

/** Custom build (hq-router T4): a routed card for what the owner pasted; one with a 👾 card stays that one. */
function raiseRouterCard(
  runtime: OrcaRuntimeService,
  draft: HqIntakeDraft,
  routed: HqRoute | null
): { ok: true; existing?: true } {
  // Why (proposal 26.11, point 5): a link to a message he already marked is the 👾 card, not a second one.
  const marked = hqIntakeKey({ channel: draft.channel, ts: draft.ts })
  if (
    runtime
      .pulseListInbox(false, { kind: HQ_INTAKE_KIND })
      .some((item) => item.dedupeKey === marked)
  ) {
    return { ok: true, existing: true }
  }
  const intake: HqIntake = {
    ...draft,
    // Why the paste time: the card lives a week from when he pasted it, not from the old message.
    at: Date.now(),
    pasted: true,
    repoId: routed?.repoId ?? null,
    project: routed?.project ?? null,
    summary: hqIntakeFallbackSummary(draft.text),
    ...(routed ? { route: routed } : {})
  }
  runtime.pulseAddInboxItem({ ...hqIntakeBellItem(intake), kind: HQ_INTAKE_KIND })
  return { ok: true }
}

let pastedTextSeq = 0

/**
 * Custom build (hq-router): `hqRouter:routeLink` — the Slack message a pasted link points to, read with
 * the owner's token and routed like a 👾 mark; its card's key is `router:<channel>:<ts>`.
 * T4: `hqRouter:routeText` — text pasted into «👾 Router», routed the same way; key `router:text:<ts>`.
 */
export function registerHqRouterLink(
  store: Store,
  runtime: OrcaRuntimeService,
  cache: SlackReaderCache
): void {
  ipcMain.handle('hqRouter:routeText', async (_event, raw: unknown) => {
    const text = typeof raw === 'string' ? raw.trim() : ''
    if (!text) {
      return { ok: false, error: 'Nothing to route' }
    }
    pastedTextSeq += 1
    const draft = hqRouterTextDraft(text, Date.now(), pastedTextSeq)
    const route = hqRouterIntakeDeps(store, runtime, cache).route
    const routed = route ? await route(draft).catch(() => null) : null
    return raiseRouterCard(runtime, draft, routed)
  })
  ipcMain.handle('hqRouter:routeLink', async (_event, url: unknown) => {
    const link = typeof url === 'string' ? parseHqRouterLink(url) : null
    if (!link) {
      return { ok: false, error: 'Not a Slack message link' }
    }
    const route = hqRouterIntakeDeps(store, runtime, cache).route
    const draft = await readHqSlackMessageDraft(cache, link)
    if (!draft) {
      return { ok: false, error: 'The message could not be read' }
    }
    const routed = route ? await route(draft).catch(() => null) : null
    return raiseRouterCard(runtime, draft, routed)
  })
}
