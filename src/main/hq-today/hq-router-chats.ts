// Custom build (hq-router, plan router T1/T4): the open chats a routed message may go to, as the router
// reads them — with whether each is open, done or closed (owner 26.11: open chats first).
import { readFileSync } from 'node:fs'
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
        runtime.parts.host.openedAgentSessionRecordStore()?.getRecord(session.sessionId)
          ?.conversationName ||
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

/** Lead lines as words only: a change in the plan's prose is not a change of its Lead. */
function leadWords(name: string, text: string | undefined): string {
  return JSON.stringify(
    text === undefined ? null : hqPlanHeadLeadRefs(name, text).map((ref) => [ref.current, ref.was])
  )
}

/**
 * Ship review 09.12: the target's plans read again after the scan of every plan. The scan reads the files
 * one by one, so a row that went DONE or a Lead line rewritten after its file was read is not in `scanned`.
 * Only the target's evidence is read: the plans it holds rows of and the plans whose Lead lines name it.
 * true when they still say what the scan read; a read that fails throws.
 */
export function hqRouterTargetPlansHold(
  runtime: OrcaRuntimeService,
  hqPath: string | null | undefined,
  target: string,
  scanned: ReadonlyMap<string, string> | null
): boolean {
  if (!hqPath) {
    return true
  }
  if (!scanned) {
    return false
  }
  const liveSessionOf = (id: string): string => runtime.pulseLiveSessionOf(id)
  const locks = runtime
    .pulseChats()
    .taskLocks()
    .filter((lock) => liveSessionOf(lock.sessionId) === target)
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
  // Why two rules: a lock's plan name is turned into a path only in the dated shape (hq-done-rows); a Lead
  // plan's name came from the runs/ listing itself, so any plan the scan read is read again.
  const names = new Set([
    ...locks
      .map((lock) => `${lock.plan}.md`)
      .filter((name) => /^[0-9]{4}-[0-9]{2}-[0-9]{2}-[A-Za-z0-9._-]{1,120}\.md$/.test(name)),
    ...leadFiles
  ])
  const fresh = new Map<string, string>()
  for (const name of names) {
    // Why sync (Codex r3 on #166): nothing may run between this read and the send's last checks.
    fresh.set(name, readFileSync(join(hqPath, 'runs', name), 'utf8'))
  }
  if (hqDoneRowChatsOf(locks, fresh, liveSessionOf).has(target)) {
    return false
  }
  return leadFiles.every(
    (name) => leadWords(name, scanned.get(name)) === leadWords(name, fresh.get(name))
  )
}
