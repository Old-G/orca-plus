// Custom build (hq-router, plan router T1/T4): the open chats a routed message may go to, as the router
// reads them — with whether each is open, done or closed (owner 26.11: open chats first).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { hqRouterChatState, type HqRouterChat } from '../../shared/hq-router'
import {
  hqPlanHeadLeadRefs,
  hqPlanLeadPassedOn,
  hqPlanLeadRefsOf,
  hqReadPlanLeadRefs,
  hqReadPlanTexts,
  type HqPlanLeadRef
} from '../hq-journal/hq-lead-plan-line'
import { hqDoneRowChatsOf, hqReadDoneRowChats } from '../hq-sessions/hq-done-rows'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** Why a month: a chat left open a week is still where its thread's answer belongs (as the ledger). */
const CHATS_WINDOW_MS = 30 * 24 * 60 * 60_000
const REPORTS_PER_CHAT = 2

const ROLES = new Set(['lead', 'sublead', 'worker', 'review'])

export function hqRouterChats(
  runtime: OrcaRuntimeService,
  now: number,
  /** Chats with a tab open; null when the workspace session could not be read. */
  tabs: ReadonlySet<string> | null,
  /** Chats whose every plan row is DONE (hqReadDoneRowChats); null when the plans could not be read. */
  finished: ReadonlySet<string> | null = null,
  /** The plans' `Lead chat:` lines (hqReadPlanLeadRefs); null when the plans could not be read. */
  planLeads: readonly HqPlanLeadRef[] | null = null
): HqRouterChat[] {
  const since = now - CHATS_WINDOW_MS
  const reports = new Map<string, string[]>()
  for (const entry of runtime.pulseListJournal({ kind: 'chat.report', since, limit: 300 })) {
    const held = entry.sessionId ? (reports.get(entry.sessionId) ?? []) : null
    if (entry.sessionId && held && held.length < REPORTS_PER_CHAT) {
      reports.set(entry.sessionId, [...held, entry.title])
    }
  }
  const router = runtime.pulseRouter()
  const open = runtime.pulseListRecentSessions(since).filter(
    (session) =>
      session.closedAt === null &&
      session.state !== 'closed' &&
      // Why: a chat that handed off sends its messages on; its successor is the one to offer.
      // Router v3 T3: nor a Lead whose plan or team went to another Lead.
      router.liveChat(session.sessionId) === session.sessionId &&
      // Why (02.12): a Lead whose plan names another Lead now answers every message «не моё».
      !(planLeads && hqPlanLeadPassedOn(planLeads, session))
  )
  const ids = new Set(open.map((session) => session.sessionId))
  return open.map((session) => {
    const role = router.roleOf(session.sessionId)
    const lead = router.leadOf(session.sessionId)
    return {
      sessionId: session.sessionId,
      title:
        runtime.openedAgentSessionRecordStore()?.getRecord(session.sessionId)?.conversationName ||
        session.address ||
        session.sessionId,
      project: session.project,
      repoId: session.worktreeId?.split('::')[0] || null,
      worktreeId: session.worktreeId || null,
      role: role && ROLES.has(role) ? (role as HqRouterChat['role']) : null,
      leadId: lead && ids.has(lead) && lead !== session.sessionId ? lead : null,
      taskRef: session.taskRef,
      lastReport: reports.get(session.sessionId)?.join(' / ') ?? null,
      waitsOnAuthor: [],
      lastActivityAt: session.lastActivityAt,
      finished: finished?.has(session.sessionId) ?? false,
      state: hqRouterChatState(session.state, tabs ? tabs.has(session.sessionId) : null)
    }
  })
}

/** The router's chats with what the HQ plans say: a worker whose plan rows are all DONE (C2 bug 9) and a
 *  Lead whose plan names another Lead now (02.12) are not offered a message. */
export async function hqRouterChatsWithPlans(
  runtime: OrcaRuntimeService,
  now: number,
  tabs: ReadonlySet<string> | null,
  hqPath: string | null | undefined,
  /** Codex 08.12: for an automatic send — a plan that could not be read throws, so no send rests on it. */
  strict = false,
  /** The plan texts a strict read used (hqRouterTargetPlansHold checks them again). */
  onTexts?: (texts: ReadonlyMap<string, string>) => void
): Promise<HqRouterChat[]> {
  if (!hqPath) {
    return hqRouterChats(runtime, now, tabs, null, null)
  }
  const locks = runtime.pulseChats().taskLocks()
  const liveSessionOf = (id: string): string => runtime.pulseLiveSessionOf(id)
  if (strict) {
    // Why one read (Codex 09.12): the DONE rows and the Lead lines come from the same file contents, so
    // neither is older than the other; a read that fails throws, so no send rests on it.
    const texts = await hqReadPlanTexts(hqPath)
    onTexts?.(texts)
    return hqRouterChats(
      runtime,
      now,
      tabs,
      hqDoneRowChatsOf(locks, texts, liveSessionOf),
      hqPlanLeadRefsOf(texts)
    )
  }
  const finished = await hqReadDoneRowChats(hqPath, locks, liveSessionOf).catch(() => null)
  const planLeads = await hqReadPlanLeadRefs(hqPath).catch(() => null)
  return hqRouterChats(runtime, now, tabs, finished, planLeads)
}

/**
 * Ship review 09.12 (r2): the router's chats as they are now, for the last check before an anchor's send —
 * synchronous, so nothing changes between it and the send. The chats' state comes from the runtime again
 * (a worker whose turn ended during the last Slack read is idle now); the plans are the scan's copy with the
 * target's own plans (its locked rows, the plans whose Lead lines name it) and any plan new since the scan
 * read again. A read that fails throws.
 */
export function hqRouterChatsNow(
  runtime: OrcaRuntimeService,
  tabs: ReadonlySet<string> | null,
  hqPath: string | null | undefined,
  target: string,
  scanned: ReadonlyMap<string, string> | null
): HqRouterChat[] {
  if (!hqPath) {
    return hqRouterChats(runtime, Date.now(), tabs, null, null)
  }
  if (!scanned) {
    throw new Error('no plan scan to recheck against')
  }
  const liveSessionOf = (id: string): string => runtime.pulseLiveSessionOf(id)
  const locks = runtime.pulseChats().taskLocks()
  const address =
    runtime
      .pulseListRecentSessions(Date.now() - CHATS_WINDOW_MS)
      .find((session) => session.sessionId === target)?.address ?? null
  const tokens = new Set([target, target.slice(0, 8), address].filter((token) => !!token))
  const leadFiles = [...scanned]
    .filter(([name, text]) =>
      hqPlanHeadLeadRefs(name, text).some((ref) =>
        [...ref.current, ...ref.was].some((word) => tokens.has(word))
      )
    )
    .map(([name]) => name)
  const runs = join(hqPath, 'runs')
  // Why every new plan (ship review 09.12 r2): one written after the scan may name the target as a former Lead.
  const added = readdirSync(runs).filter((name) => name.endsWith('.md') && !scanned.has(name))
  // Why two rules: a lock's plan name is turned into a path only in the dated shape (hq-done-rows); the other
  // names came from the runs/ listing itself.
  const names = new Set([
    ...locks
      .filter((lock) => liveSessionOf(lock.sessionId) === target)
      .map((lock) => `${lock.plan}.md`)
      .filter((name) => /^[0-9]{4}-[0-9]{2}-[0-9]{2}-[A-Za-z0-9._-]{1,120}\.md$/.test(name)),
    ...leadFiles,
    ...added
  ])
  const plans = new Map(scanned)
  for (const name of names) {
    plans.set(name, readFileSync(join(runs, name), 'utf8'))
  }
  return hqRouterChats(
    runtime,
    Date.now(),
    tabs,
    hqDoneRowChatsOf(locks, plans, liveSessionOf),
    hqPlanLeadRefsOf(plans)
  )
}
