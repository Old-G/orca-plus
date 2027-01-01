// Custom build: what pulse still holds a chat for — shared by the worktree sweep and chat-retention.
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

export type ChatPulseHold = 'draft' | 'report' | 'waiting' | 'work'

type PulseReads = Pick<
  OrcaRuntimeService,
  'pulseListDrafts' | 'pulseListJournal' | 'pulseListWaitings' | 'pulseListWorks'
>

/** Why any of `sessionIds` (or a waiting on `worktreeId`) is still needed; a failed read throws. */
export function chatPulseHold(
  runtime: PulseReads,
  sessionIds: ReadonlySet<string>,
  worktreeId?: string
): ChatPulseHold | null {
  const belongs = (id: string) => sessionIds.has(id)
  if (
    runtime
      .pulseListDrafts('pending')
      .some((d) => d.call?.agentSessionId && belongs(d.call.agentSessionId))
  ) {
    return 'draft'
  }
  const open = { status: 'open', limit: 1 } as const
  for (const sessionId of sessionIds) {
    if (
      runtime.pulseListJournal({ ...open, sessionId, kind: 'chat.report-delivery' }).length ||
      runtime.pulseListJournal({ ...open, sessionId, kind: 'chat.report', needs: 'owner' })
        .length ||
      runtime.pulseListJournal({ ...open, refId: sessionId, kind: 'chat.report-delivery' }).length
    ) {
      return 'report'
    }
  }
  if (
    runtime
      .pulseListWaitings({ status: 'open' })
      .some(
        (w) =>
          (worktreeId !== undefined && w.worktreeId === worktreeId) ||
          (w.agentSessionId && belongs(w.agentSessionId))
      )
  ) {
    return 'waiting'
  }
  return runtime.pulseListWorks().some((work) => work.state !== 'done' && work.chats.some(belongs))
    ? 'work'
    : null
}
