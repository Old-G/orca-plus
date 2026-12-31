// Custom build (hq-fix-start-retry, owner 11.12): what a «Codex: починить» chat's journal says about its start
// and about the findings handed to it later.
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { isTextBlock } from '../../shared/native-chat/native-chat-types'

export type HqFixerStart = {
  state: 'started' | 'failed' | 'pending'
  /** The chat's first prompt — the task to hand it again. */
  prompt: string | null
  /** When the agent last produced output (assistant text, tool call); null before it. A follow-up counts as seen only after it. */
  lastAgentAt?: number | null
  /** Why (Codex 12.12): later user messages, each answered only by agent output in its own journal turn. */
  followUps?: { text: string; answered: boolean }[]
  /** The first message, answered the same way: a reply to another message is no start on the task. */
  firstAnswered?: boolean
}

function failureKind(body: AgentJournalRenderItem['body']): string | null {
  if (body.kind !== 'status') {
    return null
  }
  const failure = (body as { failure?: { kind?: unknown } }).failure
  return typeof failure?.kind === 'string' ? failure.kind : null
}

/** Both start failures of the native journal: Claude never reached the chat, or exited before it was ready. */
function isStartFailure(kind: string | null): boolean {
  return kind === 'startFailed' || kind === 'providerStartFailed'
}

/** Why (Codex 12.12): only what the model itself produced proves it worked on a message. A turn row opens on
 *  the message's echo and stays even when the turn fails (expired login, no start); system and reasoning
 *  rows, or an empty assistant message, are not work either. */
function isAgentOutput(body: AgentJournalRenderItem['body']): boolean {
  if (body.kind === 'tool-call') {
    return true
  }
  return (
    body.kind === 'message' &&
    body.role === 'assistant' &&
    body.blocks.some((block) => !isTextBlock(block) || block.text.trim() !== '')
  )
}

/** Whether a message hands over this finding: a task lists each one as `- <journal id> · <title>`. */
export function hqNamesFinding(text: string, id: string): boolean {
  return text.includes(`- ${id} ·`)
}

/** What links a turn to the messages it took, besides the rows themselves. */
export type HqFixerTurnLinks = {
  /** Turn records' `userItemId`s the journal keeps under another id (a Claude echo's provider id). */
  openerIds?: ReadonlyMap<string, string>
  /** The sends; one the provider took into a running turn says so in `answeredInTurn`. */
  submissions?: readonly AgentJournalSubmission[]
}

/** Started once the agent produced output; failed when a start failure is the last word after the last prompt. */
export function hqFixerStartOf(
  items: readonly AgentJournalRenderItem[],
  { openerIds = new Map(), submissions = [] }: HqFixerTurnLinks = {}
): HqFixerStart {
  const sorted = items.toSorted(
    (a, b) => a.sequence - b.sequence || (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0)
  )
  // Why (Codex P1 12.12): output answers only the message of its own journal turn. A turn record names the
  // message that opened it; a turn Claude opened by itself (a background task's resumed turn) names none of ours.
  const openerOf = new Map<string, string>()
  for (const { itemId, body } of sorted) {
    if (body.kind === 'turn' && body.userItemId) {
      openerOf.set(itemId, openerIds.get(body.userItemId) ?? body.userItemId)
    }
  }
  // Why (Codex P1 12.12): a steer is in a turn once the provider took it (answeredInTurn), as
  // journalTurnAnsweredMessages reads it; the host sets a message's turn scope at handover, before that.
  const steeredInto = new Map<string, string>()
  for (const submission of submissions) {
    if (submission.answeredInTurn?.via === 'steer') {
      steeredInto.set(
        agentJournalSubmissionKey(submission.clientMessageId),
        submission.answeredInTurn.turnItemId
      )
    }
  }
  let prompt: string | null = null
  let failedSinceLastPrompt = false
  let lastAgentAt: number | null = null
  const followUps: { text: string; answered: boolean }[] = []
  let first: { text: string; answered: boolean } | null = null
  /** Follow-ups by item id, with the running turn the provider took them into as a steer (null when none). */
  const byItem = new Map<
    string,
    { followUp: { text: string; answered: boolean }; joined: string | null }
  >()
  for (const item of sorted) {
    const { body } = item
    if (body.kind === 'message' && body.role === 'user') {
      const text = body.blocks
        .filter(isTextBlock)
        .map((block) => block.text)
        .join('\n')
      const followUp = { text, answered: false }
      if (first === null) {
        prompt = text
        first = followUp
      } else {
        followUps.push(followUp)
      }
      byItem.set(item.itemId, {
        followUp,
        joined: steeredInto.get(item.itemId) ?? null
      })
      failedSinceLastPrompt = false
      continue
    }
    if (isAgentOutput(body)) {
      lastAgentAt = Math.max(lastAgentAt ?? 0, item.observedAt)
      // Output with no turn, or an unknown one, answers nothing: Fix now then keeps the report open.
      const turn = item.turnScope?.kind === 'turn' ? item.turnScope.turnItemId : null
      if (turn === null) {
        continue
      }
      const opener = byItem.get(openerOf.get(turn) ?? '')
      if (opener) {
        opener.followUp.answered = true
      }
      // A message the provider took into the running turn is answered by that turn's output after it.
      for (const { followUp, joined } of byItem.values()) {
        if (joined === turn) {
          followUp.answered = true
        }
      }
      continue
    }
    if (isStartFailure(failureKind(body))) {
      failedSinceLastPrompt = true
    }
  }
  if (lastAgentAt !== null) {
    return { state: 'started', prompt, lastAgentAt, followUps, firstAnswered: first?.answered }
  }
  return { state: failedSinceLastPrompt ? 'failed' : 'pending', prompt, lastAgentAt }
}
