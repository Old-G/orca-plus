// Custom build (hq-router, plan router T1/T4): the open chats a routed message may go to, as the router
// reads them — with whether each is open, done or closed (owner 26.11: open chats first).
import { hqRouterChatState, type HqRouterChat } from '../../shared/hq-router'
import {
  hqPlanLeadPassedOn,
  hqReadPlanLeadRefs,
  type HqPlanLeadRef
} from '../hq-journal/hq-lead-plan-line'
import { hqReadDoneRowChats } from '../hq-sessions/hq-done-rows'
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
  strict = false
): Promise<HqRouterChat[]> {
  if (!hqPath) {
    return hqRouterChats(runtime, now, tabs, null, null)
  }
  const { finished, planLeads } = await hqRouterPlanReads(
    () =>
      hqReadDoneRowChats(
        hqPath,
        runtime.pulseChats().taskLocks(),
        (id) => runtime.pulseLiveSessionOf(id),
        strict
      ),
    () => hqReadPlanLeadRefs(hqPath),
    strict
  )
  return hqRouterChats(runtime, now, tabs, finished, planLeads)
}

/** The DONE chats and the Lead lines, read one after the other. Strict (an automatic send): a read that
 *  fails throws, and both are read twice (Codex 09.12) — a row that went DONE or a `Lead chat:` line that
 *  changed during the other scan throws too, so no send rests on a snapshot older than the plans. */
export async function hqRouterPlanReads(
  readFinished: () => Promise<Set<string>>,
  readLeads: () => Promise<HqPlanLeadRef[]>,
  strict: boolean
): Promise<{ finished: Set<string> | null; planLeads: HqPlanLeadRef[] | null }> {
  if (!strict) {
    return {
      finished: await readFinished().catch(() => null),
      planLeads: await readLeads().catch(() => null)
    }
  }
  const finishedBefore = await readFinished()
  const leadsBefore = await readLeads()
  const finished = await readFinished()
  const planLeads = await readLeads()
  if (
    finished.size !== finishedBefore.size ||
    [...finished].some((id) => !finishedBefore.has(id)) ||
    JSON.stringify(planLeads) !== JSON.stringify(leadsBefore)
  ) {
    throw new Error('HQ plans changed while the router read them')
  }
  return { finished, planLeads }
}
