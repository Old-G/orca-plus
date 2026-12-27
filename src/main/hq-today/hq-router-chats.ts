// Custom build (hq-router, plan router T1/T4): the open chats a routed message may go to, as the router
// reads them — with whether each is open, done or closed (owner 26.11: open chats first).
import { scopedSession, routerRepo, type HqRouterScope } from './hq-router-scope'
import { HQ_JOURNAL_ALL_ROOMS, type HqSession } from '../../shared/hq-journal'
import { hqSessionClosed } from '../../shared/hq-sessions'
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { hqRouterChatState, type HqRouterChat } from '../../shared/hq-router'
import {
  hqPlanHeadLeadRefs,
  hqPlanLeadPassedOn,
  hqPlanLeadRefsOf,
  hqPlanNamesSync,
  hqReadPlanLeadRefs,
  hqReadPlanTexts,
  type HqPlanLeadRef
} from '../hq-journal/hq-lead-plan-line'
import { hqDoneRowChatsOf, hqReadDoneRowChats } from '../hq-sessions/hq-done-rows'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

type Router = Pick<OrcaRuntimeService, 'pulseRouter'>

/** A chat nobody took over that takes messages itself. */
function takesItself(runtime: Router, session: HqSession): boolean {
  const router = runtime.pulseRouter()
  return (
    !router.serviceChat(session.sessionId) &&
    router.liveChat(session.sessionId) === session.sessionId
  )
}

/** An open chat of the room that takes messages itself. */
const openInScope = (runtime: Router, scope: HqRouterScope, session: HqSession): boolean =>
  scopedSession(scope, session) && !hqSessionClosed(session) && takesItself(runtime, session)

/** A closed chat of the room or of HQ the owner may bring back: only the address of a thread it asked in. */
export function routerReopenable(
  runtime: Router,
  scope: HqRouterScope,
  session: HqSession
): boolean {
  const here =
    session.workspace === HQ_JOURNAL_ALL_ROOMS
      ? !scope.watchedLead && (!session.project || session.project.toLowerCase() === 'hq')
      : scopedSession(scope, session)
  return (
    here &&
    hqSessionClosed(session) &&
    !!session.worktreeId &&
    runtime.pulseRouter().roleOf(session.sessionId) !== 'review' &&
    takesItself(runtime, session)
  )
}

/** Why a month: a chat left open a week is still where its thread's answer belongs (as the ledger). */
const CHATS_WINDOW_MS = 30 * 24 * 60 * 60_000
const REPORTS_PER_CHAT = 2

const ROLES = new Set(['lead', 'sublead', 'worker', 'review'])

export function routerWorkSession(
  runtime: Pick<OrcaRuntimeService, 'pulseRouter'>,
  scope: HqRouterScope,
  session: HqSession
): boolean {
  const role = runtime.pulseRouter().roleOf(session.sessionId)
  return (
    (role === 'lead' || role === 'sublead' || role === 'worker' || (!role && !!session.taskRef)) &&
    openInScope(runtime, scope, session)
  )
}

/** A chat with no role and no task: never a candidate, only the address of a thread it asked in. */
export function routerPlainSession(
  runtime: Pick<OrcaRuntimeService, 'pulseRouter'>,
  scope: HqRouterScope,
  session: HqSession
): boolean {
  return (
    !session.taskRef &&
    !runtime.pulseRouter().roleOf(session.sessionId) &&
    openInScope(runtime, scope, session)
  )
}

export function hqRouterChats(
  runtime: OrcaRuntimeService,
  now: number,
  /** Chats with a tab open; null when the workspace session could not be read. */
  tabs: ReadonlySet<string> | null,
  /** Chats whose every plan row is DONE (hqReadDoneRowChats); null when the plans could not be read. */
  finished: ReadonlySet<string> | null = null,
  /** The plans' `Lead chat:` lines (hqReadPlanLeadRefs); null when the plans could not be read. */
  planLeads: readonly HqPlanLeadRef[] | null = null,
  scope?: HqRouterScope
): HqRouterChat[] {
  const since = now - CHATS_WINDOW_MS
  const router = runtime.pulseRouter()
  const sessions = scope
    ? router.roomSessions(scope.room, since, scope.focus)
    : runtime.pulseListRecentSessions(since)
  const open = sessions.filter(
    (session) =>
      (scope
        ? routerWorkSession(runtime, scope, session)
        : !hqSessionClosed(session) && router.liveChat(session.sessionId) === session.sessionId) &&
      // Why (02.12): a Lead whose plan names another Lead now answers every message «не моё».
      !(planLeads && hqPlanLeadPassedOn(planLeads, session))
  )
  const ids = new Set(open.map((session) => session.sessionId))
  const reports = new Map<string, string[]>()
  const entries = scope?.focus?.tasks.length
    ? []
    : scope
      ? router.roomReports(scope, since, [...ids])
      : runtime.pulseListJournal({ kind: 'chat.report', since, limit: 300 })
  for (const entry of entries) {
    const held = entry.sessionId ? (reports.get(entry.sessionId) ?? []) : null
    if (entry.sessionId && held && held.length < REPORTS_PER_CHAT) {
      reports.set(entry.sessionId, [...held, entry.title])
    }
  }
  return open.map((session) => {
    const role = router.roleOf(session.sessionId)
    const lead = router.leadOf(session.sessionId)
    return {
      sessionId: session.sessionId,
      address: session.address,
      title:
        runtime.parts.host.openedAgentSessionRecordStore()?.getRecord(session.sessionId)
          ?.conversationName ||
        session.address ||
        session.sessionId,
      project: session.project,
      repoId: routerRepo(session.worktreeId),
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
  /** The plan texts a strict read used (hqRouterChatsNow checks them again). */
  onTexts?: (texts: ReadonlyMap<string, string>) => void,
  scope?: HqRouterScope
): Promise<HqRouterChat[]> {
  if (!hqPath) {
    return hqRouterChats(runtime, now, tabs, null, null, scope)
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
      hqPlanLeadRefsOf(texts),
      scope
    )
  }
  const finished = await hqReadDoneRowChats(hqPath, locks, liveSessionOf).catch(() => null)
  const planLeads = await hqReadPlanLeadRefs(hqPath).catch(() => null)
  return hqRouterChats(runtime, now, tabs, finished, planLeads, scope)
}

/** A strict plan scan's texts, when it started and the folder runs/ resolved to then (hqRouterChatsNow reads
 *  again what changed after). */
export type HqRouterPlanScan = {
  texts: ReadonlyMap<string, string>
  at: number
  /** runs/ resolved through any symlinks at the scan's start; null when it did not exist. */
  runs: string | null
}

/** runs/ resolved through any symlinks; null when it does not exist. */
export function hqRouterRunsDir(hqPath: string): string | null {
  try {
    return realpathSync(join(hqPath, 'runs'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

// Why a second of slack: a write in the same second as the scan's start is read again, not trusted.
const CTIME_SLACK_MS = 1_000

/** Lead lines as words only: a change in the plan's prose is not a change of its Lead. */
function leadWords(name: string, text: string | undefined): string {
  return JSON.stringify(
    text === undefined ? null : hqPlanHeadLeadRefs(name, text).map((ref) => [ref.current, ref.was])
  )
}

/**
 * Ship review 09.12 (r2, r3): the router's chats as they are now, for the last check before an anchor's
 * send — synchronous, so nothing changes between it and the send. The chats' state comes from the runtime
 * again (a worker whose turn ended during the last Slack read is idle now). Plans read again: the target's
 * own (its locked rows, the plans whose Lead lines named it), any plan new since the scan and any plan
 * written after the scan began; the rest keep the scan's copy. When a plan read again changes a Lead line
 * that names the target — before or after — the target is left out: its Lead role moved during the reads,
 * so the message stays on the card. A read that fails throws.
 */
export function hqRouterChatsNow(
  runtime: OrcaRuntimeService,
  tabs: ReadonlySet<string> | null,
  hqPath: string | null | undefined,
  target: string,
  scan: HqRouterPlanScan | null,
  scope?: HqRouterScope
): HqRouterChat[] {
  if (!hqPath) {
    return hqRouterChats(runtime, Date.now(), tabs, null, null, scope)
  }
  if (!scan) {
    throw new Error('no plan scan to recheck against')
  }
  const scanned = scan.texts
  const liveSessionOf = (id: string): string => runtime.pulseLiveSessionOf(id)
  const locks = runtime.pulseChats().taskLocks()
  const address = scope
    ? (runtime.pulseGetSession(target)?.address ?? null)
    : (runtime
        .pulseListRecentSessions(Date.now() - CHATS_WINDOW_MS)
        .find((session) => session.sessionId === target)?.address ?? null)
  const tokens = new Set([target, target.slice(0, 8), address].filter((token) => !!token))
  const namesTarget = (name: string, text: string | undefined): boolean =>
    text !== undefined &&
    hqPlanHeadLeadRefs(name, text).some((ref) =>
      [...ref.current, ...ref.was].some((word) => tokens.has(word))
    )
  const runs = join(hqPath, 'runs')
  // Why ctime (ship review 09.12 r2, Codex r2 on #169): a plan written or replaced after the scan began —
  // even one that names the target only now — is read again. ctime, unlike mtime, no copy or sync tool can
  // set back. A stat is cheap, so the other plans are not read twice on the main thread.
  const cutoff = scan.at - CTIME_SLACK_MS
  // Why a symlink always (ship review 09.12 r4, r5): any link on a plan's chain may be retargeted at an
  // older file, and no ctime the check sees need change; such plans are rare, so they are read again. A
  // regular file needs one lstat.
  const touched = (path: string): boolean => {
    const own = lstatSync(path)
    return own.isSymbolicLink() || own.ctimeMs >= cutoff
  }
  // Why the resolved folder (Codex r1 on #170): runs/ reached through a symlink that now leads elsewhere is
  // a different set of plans altogether, however the link's own times read.
  if (hqRouterRunsDir(hqPath) !== scan.runs) {
    throw new Error('runs/ resolves to another folder than at the plan scan')
  }
  const changed = hqPlanNamesSync(hqPath).filter(
    (name) => !scanned.has(name) || touched(join(runs, name))
  )
  // Why two rules: a lock's plan name is turned into a path only in the dated shape (hq-done-rows); the other
  // names came from the runs/ listing itself.
  const names = new Set([
    ...locks
      .filter((lock) => liveSessionOf(lock.sessionId) === target)
      .map((lock) => `${lock.plan}.md`)
      .filter((name) => /^[0-9]{4}-[0-9]{2}-[0-9]{2}-[A-Za-z0-9._-]{1,120}\.md$/.test(name)),
    ...[...scanned].filter(([name, text]) => namesTarget(name, text)).map(([name]) => name),
    ...changed
  ])
  const plans = new Map(scanned)
  let leadMoved = false
  for (const name of names) {
    const path = join(runs, name)
    // Why a regular file only (ship review 09.12): a named pipe here would block the main process.
    if (!statSync(path).isFile()) {
      throw new Error(`plan ${name} is not a regular file`)
    }
    const text = readFileSync(path, 'utf8')
    const before = scanned.get(name)
    // Why per plan (Codex r1 on #169): a Lead line rewritten without «(was: …)», or a handover of one of
    // several plans, leaves hqPlanLeadPassedOn satisfied — the target's Lead role moved all the same.
    if (
      (namesTarget(name, before) || namesTarget(name, text)) &&
      leadWords(name, before) !== leadWords(name, text)
    ) {
      leadMoved = true
    }
    plans.set(name, text)
  }
  const chats = hqRouterChats(
    runtime,
    Date.now(),
    tabs,
    hqDoneRowChatsOf(locks, plans, liveSessionOf),
    hqPlanLeadRefsOf(plans),
    scope
  )
  return leadMoved ? chats.filter((chat) => chat.sessionId !== target) : chats
}
