// Custom build (outgoing-venue): where else a held message could go — the ClickUp task it is about
// instead of Slack, Slack instead of a task comment, or a thread this chat already has in the channel —
// offered on the card for the owner to pick. Nothing moves on its own.
import { readInputString } from './outgoing-action'
import type { OutgoingTaskRef } from './outgoing-footer'
import type { PulseDecision, PulseDraft, PulseWaiting } from '../pulse-types'
import { parseSlackThreadRef } from '../hq-waiting-replies'

export type OutgoingMove =
  | { to: 'clickup'; task: OutgoingTaskRef }
  | { to: 'slack'; task: OutgoingTaskRef | null }

export type OutgoingThreadChoice = {
  ts: string
  /** When the thread started or was last written in, ms. */
  at: number
  /** A few words of what was said there. */
  said: string
}

const SAID_MAX = 60
const THREADS_MAX = 3
// Why: past a week a thread is a new conversation, not one to continue.
const THREAD_AGE_MS = 7 * 24 * 60 * 60_000

function isSlackMessage(draft: PulseDraft): boolean {
  const call = draft.call
  return Boolean(
    call && /slack/i.test(call.service) && /\b(send|reply|schedule)\b/.test(call.operation)
  )
}

function isClickUpComment(draft: PulseDraft): boolean {
  const call = draft.call
  return Boolean(
    call && /clickup/i.test(call.service) && /\bcreate\b.*\bcomment\b/.test(call.operation)
  )
}

export function outgoingMove(draft: PulseDraft, task: OutgoingTaskRef | null): OutgoingMove | null {
  if (isSlackMessage(draft) && task) {
    return { to: 'clickup', task }
  }
  return isClickUpComment(draft) ? { to: 'slack', task } : null
}

function quoted(text: string): string {
  return `"""\n${text.replaceAll('"""', '"​""')}\n"""`
}

// Why a new card: whom the text is for is the agent's reading, and only the owner can confirm it.
const MOVED_CARD =
  'Send it now, once: that call gets its own Approve card with the final text and addressee, and waits there for the user. The text:'

/** What the agent is told instead of running the call: send the same text where the owner chose. */
export function outgoingMoveReason(move: OutgoingMove, text: string): string {
  if (move.to === 'clickup') {
    const where = move.task.url ? `${move.task.id} (${move.task.url})` : move.task.id
    return [
      `The user chose to ask this in ClickUp task ${where} instead of Slack. Do not send the Slack message.`,
      `Post the text below as a comment on that task with clickup_create_comment (entity_id ${move.task.id})`,
      'and @mention the person it was for as [@Name](#user_mention#<their ClickUp user id from',
      'clickup_resolve_assignees>). Change nothing else in the text.',
      MOVED_CARD,
      quoted(text)
    ].join('\n')
  }
  const about = move.task
    ? ` Add the task link ${move.task.url ?? move.task.id} so they know what it is about.`
    : ''
  return [
    'The user chose to send this in Slack instead of a ClickUp comment. Do not post the comment.',
    `Send the text below as a Slack DM to the person it was for (their user id from slack_search_users).${about}`,
    'Change nothing else in the text.',
    MOVED_CARD,
    quoted(text)
  ].join('\n')
}

function said(text: string | null): string {
  const line = (text ?? '').replace(/\s+/g, ' ').trim()
  return line.length > SAID_MAX ? `${line.slice(0, SAID_MAX - 1)}…` : line
}

/** Threads this chat already has in the channel a new top-level Slack message goes to, newest first. */
export function outgoingThreadChoices(
  draft: PulseDraft,
  decisions: readonly PulseDecision[],
  waitings: readonly PulseWaiting[],
  now: number
): OutgoingThreadChoice[] {
  const call = draft.call
  const channel = draft.target?.split(',')[0]?.trim() ?? ''
  if (!call?.agentSessionId || !isSlackMessage(draft) || !/^[CG]/.test(channel)) {
    return []
  }
  if (readInputString(call.toolInput, 'thread_ts')) {
    return []
  }
  const threads = new Map<string, OutgoingThreadChoice>()
  const add = (ts: string, at: number, text: string | null): void => {
    const known = threads.get(ts)
    if (now - at <= THREAD_AGE_MS && (!known || known.at < at)) {
      threads.set(ts, { ts, at, said: said(text) || (known?.said ?? '') })
    }
  }
  for (const decision of decisions) {
    const sent = decision.sentContext
    if (
      decision.outcome !== 'rejected' &&
      sent?.agentSessionId === call.agentSessionId &&
      sent.threadTs &&
      sent.targetId?.split(',')[0]?.trim() === channel
    ) {
      add(sent.threadTs, decision.decidedAt, decision.body)
    }
  }
  for (const waiting of waitings) {
    const thread = parseSlackThreadRef(waiting.sourceRef)
    if (waiting.agentSessionId === call.agentSessionId && thread?.channel === channel) {
      add(thread.threadTs, waiting.createdAt, waiting.title)
    }
  }
  return [...threads.values()].sort((a, b) => b.at - a.at).slice(0, THREADS_MAX)
}
