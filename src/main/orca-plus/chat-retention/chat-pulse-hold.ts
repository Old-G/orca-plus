// Custom build: what still holds a chat — pulse (shared by the worktree sweep and chat-retention)
// and, for chat-retention, a question out to a paired computer.
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../shared/agent-session/identity/orca-session-address-prefix'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'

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

/** Deleting a chat withdraws its open question on the other computer; a failed read throws. */
export function chatQuestionHold(
  orchestration: Pick<RuntimeOrchestrationPart, 'getExistingOrchestrationDbForReceipts'>,
  sessionIds: readonly string[]
): 'question' | null {
  const askers = sessionIds.map((id) => `${ORCA_SESSION_ADDRESS_PREFIX}${id}`)
  const open = orchestration
    .getExistingOrchestrationDbForReceipts()
    ?.db.prepare(
      `SELECT 1 FROM peer_questions_out
       WHERE awaiting = 1 AND asker IN (SELECT value FROM json_each(?)) LIMIT 1`
    )
    .get(JSON.stringify(askers))
  return open === undefined ? null : 'question'
}
