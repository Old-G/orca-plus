// Custom build (hq-dispatcher-cleanup, A5): the sweep's own close of a chat it found finished — checked
// again right before the tab closes, then written to the journal with its real reason (hq-smart-close, 07.12).
import { HQ_JOURNAL_KIND } from '../../shared/hq-journal'
import { HQ_CLEANUP_STALE_MS, hqChatInSight, type HqSweepAction } from '../../shared/hq-sessions'
import {
  HQ_OWNER_CLOSE_AFTER_MS,
  HQ_REPORT_GRACE_MS,
  hqCoordinators,
  hqHandedToLive,
  hqLeadsAPlan,
  hqKeepsOpen,
  hqSaysCanClose,
  hqSaysWaiting
} from './hq-session-cleanup'
import { hqCloseCheck, hqRecordClose } from './hq-session-close'
import { hqOwnerIn } from './hq-session-decide'
import type { HqSessionJournal, HqSessionsDeps } from './hq-session-journal'
import { hqCleanupReportStatus, tellLeadNoReport } from './hq-session-no-report'

/** Custom build (hq-dispatcher-cleanup, A5): report mode writes «Would close …»; on closes the tab — the
 *  same check `mayClose` asks first, the journal row only once the tab is closed. */
export async function carryOutHqCleanup(
  deps: HqSessionsDeps,
  journal: HqSessionJournal,
  action: Extract<HqSweepAction, { kind: 'cleanup' }>,
  act: boolean
): Promise<void> {
  const label = action.address ?? action.sessionId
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
    deps.log(`sweep: ${label} stays open: ${checked.why}`)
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
  // Why (Codex 07.12): a plan may name the chat as its Lead since the sweep read the plans. Read before the
  // live state, so a turn that starts meanwhile is seen there.
  const plans = await deps.planLeads().catch(() => null)
  // Why: the sweep's snapshot may be minutes old by now; a chat the owner opened or that started a turn stays.
  const fresh = await deps.live()
  const now = fresh.find((chat) => chat.sessionId === action.sessionId)
  if (now && !hqHandedToLive(now, fresh)) {
    // Why (owner 19.12): a finished plan keeps its Lead line for good; a stale Lead closes, --revive returns it.
    if (!plans || (!stale && hqLeadsAPlan(plans, now, deps.liveSessionOf))) {
      deps.log(
        `sweep: ${label} stays open: a plan names it as its Lead, or the plans could not be read`
      )
      return
    }
    // Why (Codex 07.12, r2): a chat it launched may have opened since the sweep's snapshot.
    if (
      deps.launchOf &&
      hqCoordinators(fresh, deps.launchOf, plans, deps.liveSessionOf).has(action.sessionId)
    ) {
      deps.log(`sweep: ${label} stays open: it coordinates chats it launched`)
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
      deps.log(`sweep: ${label} stays open: its last reply no longer says it can close`)
      return
    }
  } else if (deps.lastReply && !(now && hqHandedToLive(now, fresh))) {
    // Custom build (hq-smart-close, 07.12): any chat's newest words that wait for the owner keep it; words
    // not read keep even a launch that looks unused (Codex 07.12, r2).
    if (words === undefined) {
      deps.log(`sweep: ${label} stays open: its last reply could not be read`)
      return
    }
    if (hqKeepsOpen(words?.text) || hqSaysWaiting(words?.text)) {
      deps.log(`sweep: ${label} stays open: its last reply waits for the owner`)
      return
    }
  }
  // Why (T1): the reply read just now may be a newer turn's; its Stop hooks get their time too — every
  // chat's but a handoff's (Codex 07.12), whose successor already runs.
  const tooFresh =
    action.reason !== 'parked' &&
    deps.now() - Math.max(latest?.at ?? words?.at ?? 0, now?.lastActivityAt ?? 0) <
      (stale ? HQ_CLEANUP_STALE_MS : HQ_OWNER_CLOSE_AFTER_MS)
  if (
    !now ||
    (now.state !== 'done' && !(stale && now.state === 'closed')) ||
    now.midTurn ||
    now.pinned ||
    hqChatInSight(now) ||
    !now.tabOpen ||
    now.role === 'lead' ||
    now.worktreeId !== action.worktreeId ||
    (action.reason === 'owner' && !action.reported && now.role !== null) ||
    hqOwnerIn(now, deps.now()) ||
    tooFresh
  ) {
    deps.log(`sweep: ${label} stays open: it is in use again`)
    return
  }
  // Why (Codex 02.12): a NEEDS DECISION / BLOCKED that reached the journal since the sweep's read (the close
  // check synced) keeps the chat open for the owner, whatever freed it.
  if (hqCleanupReportStatus(deps, journal, [now])(action.sessionId) === 'waiting') {
    deps.log(`sweep: ${label} stays open: it waits for the owner`)
    return
  }
  // Why (Codex 07.12): the owner may have switched the cleanup to report / off while this sweep ran.
  if (deps.cleanupMode && deps.cleanupMode() !== 'on') {
    deps.log(`sweep: ${label} stays open: the cleanup is no longer on`)
    return
  }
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
    await tellLeadNoReport(deps, action.sessionId, label)
  }
}
