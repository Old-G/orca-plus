// Custom build (hq-autoclose-seconds, T2 22.12): the chats to close now — for the two-minute sweep over every
// chat, and for the look at a few chats seconds after their turn ended.
import type { HqLiveSession, HqSweepAction } from '../../shared/hq-sessions'
import {
  decideHqChatCleanup,
  hqHoldPasses,
  hqSaidItCanClose,
  hqSaysCanClose
} from './hq-session-cleanup'
import { hqOwnerHolds } from './hq-owner-unseen'
import { carryOutHqCleanup } from './hq-session-cleanup-close'
import { readOwnerReplies } from './hq-owner-replies'
import { hqReportStatus } from './hq-report-status'
import { hqCleanupReportStatus } from './hq-session-no-report'
import type { HqSessionJournal, HqSessionsDeps } from './hq-session-journal'

type HqCleanupAction = Extract<HqSweepAction, { kind: 'cleanup' }>

/** Why once per word (Codex 07.12, r2): every cleanup candidate asks every plan's Lead line, and each lookup
 *  is a SQLite read; an address (with «/») is never a session id. */
function onceEach(liveOf: (sessionId: string) => string): (word: string) => string {
  const seen = new Map<string, string>()
  return (word) => {
    if (word.includes('/')) {
      return word
    }
    const found = seen.get(word) ?? liveOf(word)
    seen.set(word, found)
    return found
  }
}

/** `only`: decide for these chats alone; who coordinates whom is still read from all of `live`. */
export async function hqCleanupActions(
  deps: HqSessionsDeps,
  journal: HqSessionJournal,
  live: readonly HqLiveSession[],
  now: number,
  only?: ReadonlySet<string>
): Promise<HqCleanupAction[]> {
  const launchOf = deps.launchOf
  if (!deps.planRowChats || !launchOf) {
    return []
  }
  const looked =
    only ??
    new Set(
      live
        .map((session) => session.sessionId)
        .filter((id) => (journal.queueHeldUntil.get(id) ?? 0) <= now)
    )
  const said = await readOwnerReplies(
    deps,
    live.filter((session) => looked.has(session.sessionId)),
    now
  )
  // Why (hq-smart-close): unread plans could name a chat as their Lead; the cleanup then closes nothing.
  const planLeads = await deps.planLeads().catch((error: unknown) => {
    deps.log(`sweep: cleanup skipped, the plans could not be read: ${String(error)}`)
    return null
  })
  const rows = deps.planRowChats()
  const ownerHolds = await hqOwnerHolds(
    deps,
    live.flatMap((session) => {
      const { sessionId } = session
      const reply = said.get(sessionId)
      const his = session.role !== 'lead' && !rows?.has(sessionId) && !launchOf(sessionId)
      return his && reply ? [{ sessionId, ...reply, saidSo: hqSaidItCanClose(session, reply) }] : []
    })
  )
  return decideHqChatCleanup({
    sessions: live,
    only: looked,
    onRow: deps.planRowChats(),
    doneRow: (await deps.doneRowChats?.().catch(() => null)) ?? null,
    launch: (sessionId) => launchOf(sessionId),
    leadOf: deps.reportLeadOf,
    hasReport: (sessionId, since = 0) => (journal.lastReport(sessionId)?.at ?? -1) >= since,
    reportStatus: hqCleanupReportStatus(deps, journal, live),
    // Why (hq-smart-close): without a reader nothing is held back by last words, as before.
    lastSaid: deps.lastReply ? (sessionId) => said.get(sessionId) : undefined,
    ...ownerHolds,
    planLeads,
    reportsHeld: deps.reportsHeld,
    liveSessionOf: deps.liveSessionOf ? onceEach(deps.liveSessionOf) : undefined,
    threadExists: deps.threadExists,
    held: deps.held,
    now
  })
}

/** Closes those of `ids` that say they are finished or whose work another chat goes on with; returns the ones only something passing keeps open.
 *  `retry`: the journal has synced by itself since the turn ended, so no pass of it is started here. */
export async function closeFinishedHqChats(
  deps: HqSessionsDeps,
  journal: HqSessionJournal,
  ids: ReadonlySet<string>,
  retry: boolean
): Promise<Set<string>> {
  const finished = new Set<string>()
  const held = new Set<string>()
  if (!deps.enabled() || deps.cleanupMode?.() !== 'on' || !deps.lastReply) {
    return held
  }
  let unreported = false
  // Why first: most turns end without the closing line, and the reads below are the main process's dear ones.
  for (const sessionId of ids) {
    const reply = await deps.lastReply(sessionId).catch(() => null)
    if (reply && (hqSaysCanClose(reply.text) || hqReportStatus(reply.text) === 'done')) {
      finished.add(sessionId)
      unreported ||= (journal.lastReport(sessionId)?.at ?? 0) < reply.at
    } else if (deps.wentOn?.(sessionId)) {
      // Why (T29): its next chat frees it, whatever its last words are.
      finished.add(sessionId)
    }
  }
  if (finished.size === 0) {
    return held
  }
  if (unreported && !retry) {
    await deps.sync().catch(() => undefined)
  }
  const noting: HqSessionsDeps = {
    ...deps,
    held: (sessionId, label, why) => {
      if (why !== null && hqHoldPasses(why)) {
        held.add(sessionId)
      }
      deps.held?.(sessionId, label, why)
    }
  }
  const live = await deps.live()
  for (const action of await hqCleanupActions(noting, journal, live, deps.now(), finished)) {
    try {
      await carryOutHqCleanup(noting, journal, action, true)
    } catch (error) {
      held.add(action.sessionId)
      deps.log(
        `close of ${action.sessionId} failed: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
  return held
}
