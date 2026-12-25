// Custom build (hq-dispatcher-cleanup, A5): the sweep's own close of a chat it found finished — checked
// again right before the tab closes, then written to the journal with its real reason (hq-smart-close, 07.12).
import { HQ_JOURNAL_KIND } from '../../shared/hq-journal'
import {
  HQ_CLEANUP_STALE_MS,
  type HqLiveSession,
  type HqSweepAction
} from '../../shared/hq-sessions'
import {
  HQ_OWNER_CLOSE_AFTER_MS,
  HQ_REPORT_GRACE_MS,
  hqCoordinators,
  hqFreedByHandoff,
  hqLastWordsHold,
  hqLeadHoldWhy,
  hqSaidItCanClose,
  hqSaysCanClose,
  notClosableWhy,
  TOO_FRESH_WHY,
  UNSEEN_WHY,
  READING_WHY
} from './hq-session-cleanup'
import { hqCloseCheck, hqRecordClose } from './hq-session-close'
import { hqOwnerHolds } from './hq-owner-unseen'
import type { HqSessionJournal, HqSessionsDeps } from './hq-session-journal'
import { hqCleanupReportStatus, tellLeadNoReport } from './hq-session-no-report'

/** Why: nobody can take what waits in its queue for hours; looked at every sweep, five such chats would use up
 *  the sweep's closes. A turn of its own, or the owner leaving its tab, still has it looked at at once. */
const QUEUE_HELD_MS = 10 * 60_000

/** What changed since the sweep picked the chat; null when it can still close. */
function inUseWhy(
  now: HqLiveSession | undefined,
  action: Extract<HqSweepAction, { kind: 'cleanup' }>,
  at: number,
  saidSo: boolean
): string | null {
  if (!now?.tabOpen) {
    return 'its tab is gone'
  }
  if (
    now.midTurn ||
    (now.state !== 'done' && !(action.reason === 'stale' && now.state === 'closed'))
  ) {
    return 'working: a turn started'
  }
  if (now.worktreeId !== action.worktreeId) {
    return 'it moved to another worktree'
  }
  if (action.reason === 'owner' && !action.reported && now.role !== null && now.role !== 'lead') {
    return `role ${now.role} with no plan row or launch`
  }
  return notClosableWhy(now, at, saidSo)
}

/** Custom build (hq-dispatcher-cleanup, A5): report mode writes «Would close …»; on closes the tab — the
 *  same check `mayClose` asks first, the journal row only once the tab is closed. */
export async function carryOutHqCleanup(
  deps: HqSessionsDeps,
  journal: HqSessionJournal,
  action: Extract<HqSweepAction, { kind: 'cleanup' }>,
  act: boolean
): Promise<void> {
  const label = action.address ?? action.sessionId
  const stay = (why: string): void => {
    deps.log(`sweep: ${label} stays open: ${why}`)
    deps.held?.(action.sessionId, label, why)
  }
  if (!act) {
    await journal.plan(
      `close ${label} to History: ${action.why}`,
      action.address?.split('/')[0] ?? null,
      action.address,
      `${HQ_JOURNAL_KIND.sessionPlan}:cleanup:${action.sessionId}:${action.reason}`
    )
    return
  }
  // Why (C5 review 02.12): a DONE row's chat is queued with or without a turn report; asking for one here
  // kept it open for good.
  // Why (owner 19.12): a stale close writes its own words, as a DONE row's does; it needs no turn report.
  const stale = action.reason === 'stale'
  const reason =
    action.reason === 'parked'
      ? 'handoff'
      : action.reason === 'quiet'
        ? 'cleanup'
        : action.reason === 'stale'
          ? 'done'
          : action.reason
  // Why (Codex 02.12): a DONE the chat sent while its row is open is checked as a quiet chat's report is.
  const checked = await hqCloseCheck(
    deps,
    journal,
    action.sessionId,
    action.reported ? 'cleanup' : reason
  )
  if (!checked.ok) {
    stay(checked.why)
    return
  }
  // Why: a newer reply since the snapshot («Не закрывай: жду …») or a new prompt keeps the chat open. Read
  // before the live state below (Codex 07.12): a turn that starts while the journal is read is seen there.
  // undefined: the journal could not be read, or its tail does not reach the last prompt.
  const words = deps.lastReply
    ? await deps.lastReply(action.sessionId).then(
        (reply) => reply,
        () => undefined
      )
    : undefined
  // Custom build (T23): the reply read just now may be newer than the one the sweep checked.
  const ownerHolds =
    (stale || (action.reason === 'owner' && !action.reported)) && words
      ? await hqOwnerHolds(deps, [{ sessionId: action.sessionId, ...words, saidSo: !stale }])
      : null
  // Why (Codex 07.12): a plan may name the chat as its Lead since the sweep read the plans. Read before the
  // live state, so a turn that starts meanwhile is seen there.
  const plans = await deps.planLeads().catch(() => null)
  // Custom build (hq-close-keeps-messages, T2c 22.12): before the live state too — a turn that takes the
  // message meanwhile is seen there.
  const waits = (await deps.queueHold?.(action.sessionId)) ?? null
  // Why: the sweep's snapshot may be minutes old by now; a chat the owner opened or that started a turn stays.
  const fresh = await deps.live()
  const now = fresh.find((chat) => chat.sessionId === action.sessionId)
  const freedByNext = !!now && hqFreedByHandoff(now, fresh, plans, deps.liveSessionOf)
  if (now && !freedByNext) {
    if (!plans) {
      stay('the plans could not be read')
      return
    }
    const lead = hqLeadHoldWhy(now, stale || hqSaidItCanClose(now, words), {
      ...deps,
      planLeads: plans
    })
    if (lead) {
      stay(lead)
      return
    }
    // Why (Codex 07.12, r2): a chat it launched may have opened since the sweep's snapshot.
    const runs = deps.launchOf
      ? hqCoordinators(
          fresh,
          deps.launchOf,
          deps.reportLeadOf,
          plans,
          deps.liveSessionOf,
          deps.threadExists
        ).get(action.sessionId)
      : undefined
    if (runs) {
      stay(`coordinates: it launched ${runs}, still open`)
      return
    }
  }
  let latest: { text: string; at: number } | null | undefined
  if (action.reason === 'owner') {
    latest = words
    if (
      !latest ||
      !hqSaysCanClose(latest.text) ||
      (now && latest.at < now.lastActivityAt - HQ_REPORT_GRACE_MS)
    ) {
      stay('its last reply no longer says it can close')
      return
    }
    if (ownerHolds?.unseen.has(action.sessionId) && now?.role !== 'lead') {
      stay(UNSEEN_WHY)
      return
    }
  } else if (deps.lastReply && !freedByNext) {
    // Custom build (hq-smart-close, 07.12): any chat's newest words that wait for the owner keep it; words
    // not read keep even a launch that looks unused (Codex 07.12, r2).
    if (words === undefined) {
      stay('its last reply could not be read')
      return
    }
    const hold = hqLastWordsHold(words?.text)
    if (hold) {
      stay(hold)
      return
    }
  }
  if (ownerHolds?.reading.has(action.sessionId) && now?.role !== 'lead') {
    stay(READING_WHY)
    return
  }
  // Why (T1): the reply read just now may be a newer turn's; its Stop hooks get their time too — every
  // chat's but a handoff's (Codex 07.12), whose successor already runs.
  const tooFresh =
    action.reason !== 'parked' &&
    deps.now() - Math.max(latest?.at ?? words?.at ?? 0, now?.lastActivityAt ?? 0) <
      (stale ? HQ_CLEANUP_STALE_MS : HQ_OWNER_CLOSE_AFTER_MS)
  const inUse =
    inUseWhy(now, action, deps.now(), !!now && hqSaidItCanClose(now, words)) ??
    (tooFresh ? TOO_FRESH_WHY : null)
  if (!now || inUse) {
    stay(inUse ?? 'its tab is gone')
    return
  }
  // Why (Codex 02.12): a NEEDS DECISION / BLOCKED that reached the journal since the sweep's read (the close
  // check synced) keeps the chat open for the owner, whatever freed it.
  // Why not once a live chat goes on with it (T29): that question is the successor's now.
  if (!freedByNext && hqCleanupReportStatus(deps, journal, [now])(action.sessionId) === 'waiting') {
    stay('waiting: it reported NEEDS DECISION or BLOCKED, or its report is not with its Lead yet')
    return
  }
  // Why (Codex 07.12): the owner may have switched the cleanup to report / off while this sweep ran.
  if (deps.cleanupMode && deps.cleanupMode() !== 'on') {
    stay('the cleanup is no longer on')
    return
  }
  if (waits) {
    journal.queueHeldUntil.set(action.sessionId, deps.now() + QUEUE_HELD_MS)
    stay(waits)
    return
  }
  journal.queueHeldUntil.delete(action.sessionId)
  // Why (hq-smart-close, 07.12): the close writes its own row with the real reason below; the tab close must
  // not write «a new chat took … over» first, which made every sweep close read as a handoff.
  if (!(await deps.closeChat(action.sessionId, action.worktreeId, { recorded: true }))) {
    deps.log(`sweep: ${label} could not be closed`)
    return
  }
  hqRecordClose(deps, journal, action.sessionId, reason, checked.session, action.why)
  if (action.reason === 'owner') {
    // Why: S1 finds the build that carries this close by this line; it is a log string, never minified.
    deps.log(`hq-owner-autoclose: closed ${label} to History: ${action.why}`)
  }
  if (action.noReport) {
    await tellLeadNoReport(deps, journal, action.sessionId, label)
  }
}
