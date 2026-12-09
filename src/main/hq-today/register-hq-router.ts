// Custom build (hq-router, plan router T1, owner 26.11): the 👾 router wired to Orca+ — open chats from
// the journal, crumbs and bound threads from Orca+'s records, Jev with the key from Orca+'s environment
// (or the env file the settings name), the small Claude model as the fallback.
/* eslint-disable max-lines -- Why: router v3 T1 adds the 🤖 and the series to a file at the limit; T2–T4 edit it in parallel, so it splits after they land */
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
import type { HqAnchorHint } from '../orca-plus/pulse/pulse-router-anchor-hint'
import {
  HQ_ROUTER_DISPATCH_HOWS,
  hqRouterAnchorRecheck,
  hqRouterDispatchRoute,
  hqIntakeWithSlackText
} from './hq-router-dispatch'
import { hqRouterSendFirstDeps } from './hq-router-send-first-deps'
import { hqRouterSeriesMs, hqRouterTakenDeps } from './hq-router-taken-deps'
import { gateAndLogRoute } from './hq-router-auto-gate'
import { readHqRoute } from '../../shared/hq-router-model'
import { hqChatTabIds } from '../hq-sessions/hq-session-live'
import {
  hqRouterChatsNow,
  hqRouterChatsWithPlans,
  hqRouterRunsDir,
  type HqRouterPlanScan
} from './hq-router-chats'
import { hqRouterLogKey } from './hq-intake-close-route'
import { startHqNewMarkChat } from './hq-new-mark-chat'
import { newMarkChatDeps } from './hq-new-mark-chat-deps'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { deliverToNativeChat } from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { withSlackReader } from '../slack/slack-reader'
import {
  createSlackReadApi,
  slackTextLinks,
  type SlackReaderCache
} from '../slack/slack-reader-api'
import { createSlackLedgerApi } from '../slack/slack-ledger-api'
import {
  HQ_ROUTER_FALLBACK_MODEL,
  hqRouterJevCall,
  hqRouterKey,
  hqRouterMarkLine,
  hqRouterTextDraft,
  routeHqIntake
} from './hq-router'
import { HQ_INTAKE_SETTLED_ACTION, type HqSlackIntakeDeps } from './hq-slack-intake'
import { hqIntakeFallbackSummary, type HqIntakeDraft } from './hq-slack-intake-suggest'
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

/** Router v4 T3b (owner 08.12 «давай А»): the anchor resolver's chat and «why here» for a 👾, logged as a
 *  hint beside the route; it never changes the route, and a failure only warns. */
const anchorLookup = (draft: HqIntakeDraft) => ({
  channel: draft.channel,
  ts: draft.ts,
  threadTs: draft.threadTs,
  venue: draft.venue,
  authorId: draft.authorSlackId,
  at: draft.at
})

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
  if (!hint?.ok || !HQ_ROUTER_DISPATCH_HOWS.has(routed.how)) {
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

/** A Slack thread's messages, read with the owner's token — as the router reads them; null with no reader. */
function readHqThread(
  cache: SlackReaderCache,
  channel: string,
  threadTs: string
): Promise<string[] | null> {
  return withSlackReader(async (token, owner) => {
    const names = createSlackReadApi(token, owner, cache)
    const api = createSlackLedgerApi(
      token,
      owner,
      async (userId) => names.userName(userId),
      (userId) => names.isBot(userId)
    )
    const dm = channel.startsWith('D')
    return ((await api.thread?.(channel, threadTs, dm)) ?? []).map((message) => message.text)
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

/** The dispatcher's target re-read right before its send: fresh chats and tabs, and the message with its
 *  thread read again (Codex 09.12) — the text the dispatch checked; a failure sends nothing. */
async function anchorStillTakes(
  runtime: OrcaRuntimeService,
  store: Store,
  cache: SlackReaderCache,
  intake: HqIntake,
  target: string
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
      return hqRouterChatsWithPlans(runtime, at, hqChatTabIds(store), hqPath, true, (texts) => {
        scanned = { texts, at, runs }
      })
    },
    chatsNow: (chat, tabs) => {
      // Why (ship review 09.12 r5): HQ's folder changed during the reads — the plans checked are not the
      // ones that decide now.
      if (store.getSettings().hqPath !== hqPath) {
        throw new Error('the HQ folder changed during the recheck')
      }
      return hqRouterChatsNow(runtime, tabs, hqPath, chat, scanned)
    },
    // Why the dispatcher again (Codex ship review): another chat on the task may have woken meanwhile.
    dispatched: () => {
      const call = runtime
        .pulseRouterAnchor()
        // Why fresh (Codex 09.12): the hint kept from the mark predates sends made during the guess.
        .dispatch(runtime.pulseRouterAnchor().fresh(anchorLookup(intake), Date.now()), {
          at: intake.at,
          venue: intake.venue
        })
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
function withAnchorHint(route: HqRoute, hint: HqAnchorHint | null): HqRoute {
  return hint?.why
    ? { ...route, anchor: { target: hint.ok ? hint.target : null, why: hint.why } }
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
  const on = (): boolean => (store.getSettings().hqRouter ?? 'trial') !== 'off'
  if (!on()) {
    return {}
  }
  const route = (draft: HqIntakeDraft, opts?: { mark?: boolean }): Promise<HqRoute | null> => {
    const settings = store.getSettings()
    if ((settings.hqRouter ?? 'trial') === 'off') {
      return Promise.resolve(null)
    }
    const key = hqRouterKey(process.env, hqRouterKeyFilePath(settings.hqRouterKeyFile), readText)
    const router = runtime.pulseRouter()
    const hint = opts?.mark === true && !draft.newMark ? noteAnchorHint(runtime, draft) : null
    let chatList: Promise<HqRouterChat[]> | null = null
    // Why kept: the dispatcher checks the target against the same text the router read.
    let threadText: string[] = []
    // Why once: the router's own reads share one list; the dispatcher takes a fresh one (freshChats).
    const chats = (): Promise<HqRouterChat[]> =>
      (chatList ??= hqRouterChatsWithPlans(
        runtime,
        Date.now(),
        hqChatTabIds(store),
        store.getSettings().hqPath
      ))
    const freshChats = (): Promise<HqRouterChat[]> =>
      hqRouterChatsWithPlans(
        runtime,
        Date.now(),
        hqChatTabIds(store),
        store.getSettings().hqPath,
        true
      )
    const routed = routeHqIntake(draft, {
      chats,
      binding: (lookup) => router.binding(lookup),
      leadOf: (sessionId) => router.leadOf(sessionId),
      workTarget: (work) => router.workTarget(work),
      crumb: (lookup) => router.crumb(lookup),
      boundChat: (conversationKey) => router.boundChat(conversationKey),
      history: (slackUserId) => router.authorHistory(slackUserId),
      topics: (lookup) => router.topics(lookup),
      thread: async (channel, threadTs) => {
        const read = await readHqThread(cache, channel, threadTs)
        threadText = read ?? []
        return read
      },
      waitsOn: (slackUserId) => {
        const person = runtime.pulseListPeople().find((entry) => entry.slackUserId === slackUserId)
        const out = new Map<string, string[]>()
        if (!person) {
          return out
        }
        for (const waiting of runtime.pulseListWaitings({ status: 'open', direction: 'on-them' })) {
          if (waiting.personId === person.id && waiting.agentSessionId) {
            // Router v3 T3: a waiting follows its chat's handoffs and Lead handovers.
            const chat = runtime.pulseRouter().liveChat(waiting.agentSessionId)
            out.set(chat, [...(out.get(chat) ?? []), waiting.title])
          }
        }
        return out
      },
      jev: key ? hqRouterJevCall(key) : null,
      fallback: async (prompt) => {
        const hqPath = store.getSettings().hqPath
        return hqPath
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
          : { ok: false, error: 'No HQ folder is set.' }
      },
      crumbs: settings.hqRouterCrumbs !== false,
      now: Date.now
    })
    return routed
      .then((done) =>
        hint ? dispatchByAnchor(runtime, store, draft, hint, done, freshChats, threadText) : done
      )
      .then((done) =>
        gateAndLogRoute(withAnchorHint(done, hint), {
          mark: opts?.mark === true,
          settings,
          router,
          key: hqRouterLogKey(draft),
          threadTs: draft.threadTs
        })
      )
  }
  const taken = hqRouterTakenDeps(() => store.getSettings())
  return {
    route,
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
      return kept ? { route: readHqRoute(kept.route), at: kept.at, tries: kept.tries } : null
    },
    saveCardRoute: (key, routed, at) => runtime.pulseRouter().saveCardRoute(key, routed, at),
    noteMark: (key, outcome) => hqRouterMarkLine(key, outcome, writeHqRouterLog, Date.now()),
    routerPreTrial: (current) => {
      const settings = store.getSettings()
      if ((settings.hqRouter ?? 'trial') === 'off') {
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
      if (route?.auto !== true) {
        return false
      }
      if (route.how === 'new-mark') {
        return startHqNewMarkChat(intake, newMarkChatDeps(store, runtime))
      }
      if (route.target === 'new') {
        return false
      }
      // Why again (Codex 08.12): a new 👾 card's guess runs a model after the dispatch; the anchor's
      // target may have handed over or gone DONE meanwhile — then no send, the card stays.
      const sent =
        route.how === 'anchor'
          ? await anchorStillTakes(runtime, store, cache, intake, route.target)
          : intake
      if (!sent) {
        return false
      }
      // Why the time before the send (Codex 09.12): a turn that ends while the tab is revealed still
      // comes after the send, so the card's done and «не моё» see it.
      const at = Date.now()
      const went = await deliverToNativeChat(
        route.target,
        hqIntakePrompt(sent, { projectName: route.project, note: '' }),
        'hq-router'
      )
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
        runtime.pulseMarkInboxDone(item.id, HQ_INTAKE_SETTLED_ACTION)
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
    const read = await withSlackReader(async (token, owner) => {
      const names = createSlackReadApi(token, owner, cache)
      const api = createSlackLedgerApi(
        token,
        owner,
        async (userId) => names.userName(userId),
        (userId) => names.isBot(userId)
      )
      const root = link.threadTs ?? link.ts
      const messages = (await api.thread?.(link.channel, root, link.channel.startsWith('D'))) ?? []
      const message = messages.find((entry) => entry.ts === link.ts)
      return message
        ? { message, author: message.user ? await names.userName(message.user) : null }
        : null
    }).catch(() => null)
    if (!read) {
      return { ok: false, error: 'The message could not be read' }
    }
    const { message } = read
    const draft: HqIntakeDraft = {
      channel: message.channel,
      ts: message.ts,
      threadTs: message.threadTs,
      author: read.author ?? 'Someone',
      authorSlackId: message.user,
      venue: message.dm ? (message.channel.startsWith('G') ? 'group' : 'dm') : 'channel',
      text: message.text,
      links: slackTextLinks(message.rawText),
      files: [],
      permalink: message.permalink,
      at: Math.round(Number(message.ts) * 1000)
    }
    const routed = route ? await route(draft).catch(() => null) : null
    return raiseRouterCard(runtime, draft, routed)
  })
}
