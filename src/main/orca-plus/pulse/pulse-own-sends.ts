// Custom build (owner 24.12, no «via Claude» in messages): whether one of our chats sent a message that
// stands under the owner's name. The text no longer says so; our records do — the send log by the
// message's id, and, until its row is written, the Approve it went out under.
import type { PulseCore } from './pulse-core'
import { aiIsOwnSend } from './pulse-ai-marks'
import { approvalSendConfirmed } from './pulse-sent'

/** Approve is stored before the send; 30 days of sends landed at most 29 s after it. */
const APPROVED_BEFORE_MS = 5 * 60_000
/** Slack's clock and ours differ a little. */
const CLOCK_SKEW_MS = 5_000

export type OwnSendLookup = {
  /** The Slack channel, or `clickup`. */
  channel: string
  /** The Slack ts, or `comment:<id>`. */
  ts: string
  at: number
  text: string
  /** ClickUp: the ids the commented task goes by. */
  targets?: readonly string[]
}

/** The words alone: Slack and ClickUp give links, mentions, entities and emphasis back in their own markup. */
function words(text: string): string {
  return text
    .replace(/<(?:https?:|mailto:)[^|>\s]+\|([^>]+)>/g, '$1')
    .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, '$1')
    .replace(/<@[UW][A-Z0-9]+(?:\|[^>]*)?>/g, '')
    .replace(/https?:\/\/[^\s<>)]+/g, '')
    .replace(/&(?:amp|lt|gt);/g, '')
    .replace(/:[a-z0-9_+-]+:/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

function sameText(sent: string, seen: string): boolean {
  const said = words(sent)
  return said ? said === words(seen) : sent.trim() === seen.replace(/[<>]/g, '').trim()
}

function reaches(target: string, message: OwnSendLookup): boolean {
  if (message.targets) {
    return message.targets.some((id) => id.toLowerCase() === target.toLowerCase())
  }
  // A DM opened by the person's id lands in a D… channel.
  return target === message.channel || (/^[UW]/.test(target) && message.channel.startsWith('D'))
}

/** Why approved ones only: a comment that needed no Approve never carried the footer, and it still
 *  answers for the owner what was asked on the task. */
function approvedComment(core: PulseCore, ts: string): boolean {
  return !!core.db
    .prepare('SELECT 1 FROM conversation_messages WHERE decision_id IS NOT NULL AND ts = ? LIMIT 1')
    .get(ts)
}

/** Approvals whose message is not in the send log yet and reads like this one. */
function approvedAs(core: PulseCore, message: OwnSendLookup): { source: string }[] {
  return core.db
    .prepare(
      'SELECT d.id, d.source, r.target, COALESCE(d.body, r.body) AS body FROM decisions d ' +
        "JOIN drafts r ON r.id = d.draft_id WHERE d.kind = 'approval' " +
        "AND d.outcome IN ('approved', 'edited') AND d.decided_at BETWEEN ? AND ? " +
        "AND r.status <> 'failed' AND r.kind = ?"
    )
    .all(
      message.at - APPROVED_BEFORE_MS,
      message.at + CLOCK_SKEW_MS,
      message.targets ? 'clickup-comment' : 'message'
    )
    .filter(
      (row) =>
        reaches(String(row.target ?? '').trim(), message) &&
        sameText(String(row.body ?? ''), message.text) &&
        // An approval whose message is known by its id is that message, not this one.
        !approvalSendConfirmed(core, String(row.id))
    )
    .map((row) => ({ source: String(row.source) }))
}

export function ourSend(core: PulseCore, message: OwnSendLookup): boolean {
  try {
    const known = message.targets
      ? approvedComment(core, message.ts)
      : aiIsOwnSend(core, message.channel, message.ts)
    return known || approvedAs(core, message).length > 0
  } catch {
    return false
  }
}

/** Whose answer a Slack message our chat sent is: the owner's when he approved it, the chat's with no
 *  Approve or an automatic one; null when the send is not recorded. */
export type SentAnswer = 'owner' | 'chat' | null

export function sentAnswerOf(core: PulseCore, message: OwnSendLookup): SentAnswer {
  const by = (source: unknown): SentAnswer =>
    source == null || source === 'auto' ? 'chat' : 'owner'
  try {
    // Why json_type: a row that never kept its approval (an old backfill) says nothing either way.
    const sent = core.db
      .prepare(
        "SELECT d.source FROM chat_events e LEFT JOIN decisions d ON d.id = json_extract(e.detail, '$.decisionId') " +
          "WHERE e.kind = 'send' AND e.channel = ? AND e.ts = ? " +
          "AND json_type(e.detail, '$.decisionId') IS NOT NULL LIMIT 1"
      )
      .get(message.channel, message.ts)
    if (sent) {
      return by(sent.source)
    }
    // Why never 'owner' here: the same words may have been approved for another person's DM.
    const approved = approvedAs(core, message)
    return approved.length > 0 && approved.every((decision) => by(decision.source) === 'chat')
      ? 'chat'
      : null
  } catch {
    return null
  }
}

/** The part of `PulseDb.router` that answers whose message it is. */
export function ownSendsApi(core: () => PulseCore) {
  return {
    ourSend: (message: OwnSendLookup): boolean => ourSend(core(), message),
    sentAnswerOf: (message: OwnSendLookup): SentAnswer => sentAnswerOf(core(), message)
  }
}
