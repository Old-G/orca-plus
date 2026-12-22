// Custom build (hq-lead-handover, T2): the old Lead of a plan closes itself. The sweep sees that a plan's
// `Lead chat:` names another live chat, does what `orca hq reassign --from <old> --to <new>` does (the
// chats and held messages go to the new Lead), and closes the old chat once the grace is over.
import { HQ_JOURNAL_ALL_ROOMS, HQ_JOURNAL_KIND, hqJournalTitle } from '../../shared/hq-journal'
import type { HqLiveSession, HqSweepAction } from '../../shared/hq-sessions'
import { decideHqLeadClose, decideHqLeadHandovers } from './hq-session-decide'
import type { HqSessionJournal, HqSessionsDeps } from './hq-session-journal'

type LeadHandoverAction = Extract<HqSweepAction, { kind: 'lead-handover' }>

/** The Lead handovers now: what the plans and the chats say. */
export async function findHqLeadHandovers(
  deps: Pick<HqSessionsDeps, 'planLeads' | 'launchedBy' | 'log'>,
  live: readonly HqLiveSession[]
): Promise<LeadHandoverAction[]> {
  const leads = live.filter(
    (session) => session.role === 'lead' && session.tabOpen && session.state !== 'closed'
  )
  // Why: one open Lead with no handoff has nobody to hand over to; the plans are not read for it.
  if (leads.length < 2 && !leads.some((session) => session.handedOffTo)) {
    return []
  }
  const plans = await deps.planLeads().catch((error: unknown) => {
    deps.log(`sweep: the plans' Lead lines were not read: ${String(error)}`)
    return []
  })
  return decideHqLeadHandovers({ sessions: live, plans, launchedBy: deps.launchedBy }).map(
    (found) => ({
      kind: 'lead-handover',
      from: found.from.sessionId,
      to: found.to.sessionId,
      sameThread: found.sameThread,
      why: found.why
    })
  )
}

/** What the old Lead is told once its chats moved. */
export function hqOldLeadStopPrompt(newLead: string): string {
  return [
    `Orca+ · you are no longer the Lead: ${newLead} leads this plan now and gets your chats' reports.`,
    'Stop: take no new reports, start no chats, send no work. Finish the sentence you are on and end this turn.',
    'Orca+ closes this chat in a few minutes; History keeps it.'
  ].join('\n')
}

export function hqLeadHandoverKey(action: LeadHandoverAction): string {
  return `${HQ_JOURNAL_KIND.sessionPlan}:lead-handover:${action.from}:${action.to}`
}

/** One step: move the old Lead's chats (the first sweep), close the old chat (a later one). */
export async function carryOutHqLeadHandover(
  deps: HqSessionsDeps,
  journal: HqSessionJournal,
  action: LeadHandoverAction,
  live: readonly HqLiveSession[]
): Promise<void> {
  // Why: reassign needs the journal; without it nothing is moved, so nothing is closed.
  if (!deps.enabled()) {
    return
  }
  const old = live.find((session) => session.sessionId === action.from)
  const next = live.find((session) => session.sessionId === action.to)
  if (!old || !next) {
    return
  }
  const key = hqLeadHandoverKey(action)
  const recorded = journal.recorded(key)
  // Why the later: a queue that holds the old Lead starts its time anew.
  const movedAt = Math.max(recorded?.at ?? 0, journal.movedAt.get(key) ?? 0) || undefined
  if (movedAt === undefined) {
    // Why: a handoff on the Lead's own address keeps its chats and messages there; nothing to move.
    if (!action.sameThread) {
      const result = await deps.reassignLead(old.sessionId, next.sessionId, undefined, true)
      if (!result.ok) {
        deps.log(
          `sweep: the Lead handover ${old.sessionId} → ${next.sessionId} failed: ${result.error}`
        )
        return
      }
      // Why: a Lead the old one started stays «under it» in a reassign; once it closes, that one leads alone.
      if (deps.launchedBy(next.sessionId) === old.sessionId) {
        await deps.reassignLead(old.sessionId, 'none', [next.sessionId], true)
      }
    }
    // Custom build (hq-handoff-once, owner 27.11): one plain «stop» instead of the reassign notices that
    // kept waking it. A chat whose turn has ended is not woken for it: it closes after the grace.
    if (old.midTurn) {
      const told = await deps
        .deliver(old.sessionId, hqOldLeadStopPrompt(next.address ?? next.sessionId))
        .catch(() => false)
      if (!told) {
        deps.log(`sweep: the old Lead ${old.sessionId} was not told to stop`)
      }
    }
    journal.movedAt.set(key, deps.now())
    deps.pulse.record([
      journal.row({
        workspace: old.project ? await deps.roomOf(old.project) : HQ_JOURNAL_ALL_ROOMS,
        kind: HQ_JOURNAL_KIND.sessionPlan,
        at: deps.now(),
        project: old.project,
        address: old.address,
        sessionId: old.sessionId,
        title: hqJournalTitle(
          `Lead handover: ${next.address ?? next.sessionId} leads now; ${old.address ?? old.sessionId} closes when its turn ends (10 min at most)`
        ),
        needs: 'nobody',
        status: 'done',
        refKind: 'session',
        refId: next.sessionId,
        dedupeKey: key
      })
    ])
    return
  }
  const verdict = decideHqLeadClose({ session: old, movedAt, now: deps.now() })
  if (!verdict.close) {
    return
  }
  // Custom build (hq-close-keeps-messages, T2c 22.12): its queue, then its turn again — a turn that takes the
  // message meanwhile is seen there, and the sweep's list may be minutes old.
  const waits = (await deps.queueHold?.(old.sessionId)) ?? null
  if (waits) {
    journal.movedAt.set(key, deps.now())
  }
  const now = (await deps.live()).find((session) => session.sessionId === old.sessionId)
  const closed =
    !waits &&
    now !== undefined &&
    decideHqLeadClose({ session: now, movedAt, now: deps.now() }).close &&
    (await deps.closeChat(old.sessionId, old.worktreeId))
  if (!closed) {
    deps.log(
      `sweep: the old Lead ${old.sessionId} did not close${waits ? ` (${waits})` : ''}; it is tried again next sweep`
    )
  }
}
