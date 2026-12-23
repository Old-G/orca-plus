// Custom build (hq-lead-handover, T2): what the sweep's Lead handover reads and does in the running app —
// the plans' Lead lines, who launched a chat, `orca hq reassign`, and closing a chat's tab.
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hqLeadReportsHeld } from '../hq-journal/register-hq-lead-batch'
import { closeHqNativeChat } from '../ipc/claude-handoff'
import { hqReadPlanLeadRefs } from '../hq-journal/hq-lead-plan-line'
import { getHqLeadReassign } from '../hq-journal/hq-lead-reassign'
import { hqOnPlanRowNow } from '../hq-journal/hq-lead-reassign-quiet'
import { hqReadDoneRowChats, hqReadDoneRowNote } from './hq-done-rows'
import type { HqSessionsDeps } from './hq-session-journal'
import { hqSameTaskAddress } from '../../shared/hq-chat-chain'

export function hqLeadHandoverDeps(
  runtime: OrcaRuntimeService,
  hqPath: () => string | null
): Pick<
  HqSessionsDeps,
  | 'planLeads'
  | 'launchedBy'
  | 'reassignLead'
  | 'closeChat'
  | 'launchOf'
  | 'liveSessionOf'
  | 'threadExists'
  | 'wentOn'
  | 'planRowChats'
  | 'doneRowChats'
  | 'doneRowNote'
> {
  // Custom build (hq-sweep-main-stall, P2 28.11): the sweep's cleanup asks every finished chat who
  // launched it, and each `list()` rebuilds the whole chat tree (~25 ms on the owner's file, 2.3–2.8 s a
  // sweep). One snapshot of the launch links alone serves the rest of the same synchronous run; the next
  // run reads afresh, so a link written after an await is always seen.
  let launches: Map<string, { by: string; at: number }> | null = null
  const launchSnapshot = (): Map<string, { by: string; at: number }> => {
    if (!launches) {
      const built = new Map<string, { by: string; at: number }>()
      for (const link of runtime.pulseChats().launchLinks()) {
        // Why (hq-smart-close, 07.12): a chat that only sent another one a message did not launch it.
        if (link.via !== 'launch') {
          continue
        }
        // Why first only: a chat's first launch link is the one that counts, as `list()`'s find() took it.
        if (!built.has(link.sessionId)) {
          built.set(link.sessionId, { by: link.parentSessionId, at: link.at })
        }
      }
      launches = built
      queueMicrotask(() => {
        launches = null
      })
    }
    return launches
  }
  const threadExists = (address: string): boolean =>
    runtime.pulseListSessionsByAddress(address).length > 0
  const addressOf = (sessionId: string): string | null =>
    runtime.pulseGetSession(sessionId)?.address ?? null
  return {
    planLeads: async () => {
      const hq = hqPath()
      return hq ? hqReadPlanLeadRefs(hq) : []
    },
    // Custom build (c6b-cpu): from the same snapshot — the Lead handover asks it per open Lead pair, and a
    // full `list()` each time was 2.8 s of the main thread a minute with several Leads open (30.11).
    launchedBy: (sessionId) => launchSnapshot().get(sessionId)?.by ?? null,
    // Custom build (hq-dispatcher-cleanup, A5): who launched a chat and when, and which chats hold a plan row.
    launchOf: (sessionId) => launchSnapshot().get(sessionId) ?? null,
    liveSessionOf: (sessionId) => runtime.pulseLiveSessionOf(sessionId),
    threadExists,
    wentOn: (sessionId) => {
      if (runtime.pulseLiveSessionOf(sessionId) !== sessionId) {
        return true
      }
      const children = [...launchSnapshot()].filter(([, launch]) => launch.by === sessionId)
      const own = children.length > 0 ? addressOf(sessionId) : null
      return (
        !!own &&
        children.some(([child]) => {
          const address = addressOf(child)
          return !!address && hqSameTaskAddress(address, own, { launchedByIt: true, threadExists })
        })
      )
    },
    planRowChats: () =>
      hqOnPlanRowNow(
        () => runtime.pulseChats().taskLockHolders(),
        (sessionId) => runtime.pulseLiveSessionOf(sessionId)
      ),
    // Custom build (hq-organism, B1): chats whose every plan row is DONE close as soon as their turn ends.
    doneRowChats: async () => {
      const hq = hqPath()
      if (!hq) {
        return null
      }
      return hqReadDoneRowChats(hq, runtime.pulseChats().taskLocks(), (sessionId) =>
        runtime.pulseLiveSessionOf(sessionId)
      )
    },
    doneRowNote: async (sessionId) => {
      const hq = hqPath()
      if (!hq) {
        return null
      }
      return hqReadDoneRowNote(
        hq,
        runtime.pulseChats().taskLocks(),
        (id) => runtime.pulseLiveSessionOf(id),
        sessionId
      )
    },
    reassignLead: async (from, to, chats, quietOldLead) => {
      const reassign = getHqLeadReassign()
      if (!reassign) {
        return {
          ok: false,
          error: 'Lead handover is not available on this host.'
        }
      }
      try {
        // Why keepOld: the sweep closes the old Lead itself, after its grace (T4).
        const result = await reassign.reassign(
          { cwd: hqPath() },
          {
            from,
            to,
            ...(chats ? { chats } : {}),
            ...(quietOldLead ? { quietOldLead, keepOld: true } : {})
          }
        )
        return { ok: true, moved: result.moved.length }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    },
    closeChat: async (sessionId, worktreeId, options) => {
      if (!worktreeId) {
        return false
      }
      // Custom build (chat-kept-while-shown): the sweep's closes leave a chat in sight open.
      return closeHqNativeChat(runtime, sessionId, worktreeId, {
        unlessShown: true,
        // Why (T15): a report held for a Lead while the sweep closes it would find no open tab.
        ...(options?.recorded
          ? {
              unrecorded: true,
              keepIf: () => hqLeadReportsHeld({ sessionId, address: null }) === true
            }
          : {})
      })
    }
  }
}
