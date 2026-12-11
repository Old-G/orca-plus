// Custom build (hq-fix-start-retry): what a «Codex: починить» chat's journal says about its start.
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { isTextBlock } from '../../shared/native-chat/native-chat-types'

export type HqFixerStart = {
  state: 'started' | 'failed' | 'pending'
  /** The chat's first prompt — the task to hand it again. */
  prompt: string | null
  /**
   * The user messages the agent wrote after, in journal order. A follow-up counts as seen only when the
   * message carrying its findings is here: a queued one enters the journal when its own turn takes it.
   */
  answered?: string[]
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

/** Started once the agent wrote anything; failed when a start failure is the last word after the last prompt. */
export function hqFixerStartOf(items: readonly AgentJournalRenderItem[]): HqFixerStart {
  const sorted = items.toSorted(
    (a, b) => a.sequence - b.sequence || (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0)
  )
  let prompt: string | null = null
  let failedSinceLastPrompt = false
  let started = false
  const answered: string[] = []
  let unanswered: string[] = []
  for (const item of sorted) {
    const { body } = item
    if (body.kind === 'message' && body.role === 'user') {
      const text = body.blocks
        .filter(isTextBlock)
        .map((block) => block.text)
        .join('\n')
      prompt ??= text
      unanswered.push(text)
      failedSinceLastPrompt = false
      continue
    }
    if (body.kind === 'turn' || body.kind === 'tool-call' || body.kind === 'message') {
      started = true
      // Why (Codex 12.12): a turn row can land on the prompt's echo before any work; only output answers it.
      if (body.kind !== 'turn') {
        answered.push(...unanswered)
        unanswered = []
      }
      continue
    }
    if (isStartFailure(failureKind(body))) {
      failedSinceLastPrompt = true
    }
  }
  if (started) {
    return { state: 'started', prompt, answered }
  }
  return { state: failedSinceLastPrompt ? 'failed' : 'pending', prompt, answered }
}
