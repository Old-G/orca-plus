import {
  MAX_OUTGOING_BODY_LENGTH,
  type OutgoingDraftCall
} from '../../../shared/outgoing-approval/outgoing-action'
import { outgoingWaitingFollowUp } from '../../../shared/outgoing-approval/outgoing-waiting-prompt'
import type { PulseDraft } from '../../../shared/pulse-types'
import type { PulseDb } from '../pulse/pulse-db'
import type { ClaudeRun } from './outgoing-claude-run'

export type GateHookOutput = { hookSpecificOutput: Record<string, unknown> }

export type GateReply =
  | { state: 'pass' }
  | { state: 'pending'; id: string }
  // An empty output: the hook has nothing to say, the agent's own permission mode decides as for any call.
  | { state: 'final'; output: GateHookOutput | Record<string, never> }

/** What the owner's answer adds to the call it releases. */
export type GateRelease = {
  /** Custom build (outgoing-venue): a Slack thread the message goes into instead of the channel. */
  threadTs?: string | null
  /** A rejection that tells the agent where to send the text instead. */
  denyReason?: string | null
  /** Custom build (slack-owner-post, owner 30.11): Orca+ sends the approved call itself; resolves to
   *  what the agent hears instead of running it, or null when the agent's call should send it after all. */
  post?: (decided: PulseDraft) => Promise<string | null>
  /** What `post` sent, told to the agent in place of its call. */
  sentReason?: string | null
}

export type GateSubmission = {
  /** The PreToolUse payload Claude piped to the hook. */
  hook: unknown
  agent: string
  paneKey: string | null
  agentSessionId: string | null
  /** Custom build (approve-judge): the chat's Claude login; absent when its hook named none. */
  claudeRun?: ClaudeRun | null
}

const REJECTED_REASON =
  'The user rejected this outgoing action in the Orca+ bell. Do not retry it; ask the user what to do instead.'
const ABANDONED_REASON =
  'Orca+ dropped this held action because its hook stopped asking for a decision, so it was not approved. Ask the user before trying again.'
const RESTARTED_POST_REASON =
  'Not confirmed. The user approved this Slack message in the Orca+ bell, and Orca+ started posting it in Slack as the user itself, then restarted before it learned the result, so this tool call did not run. The message may be there already. Read the channel (or thread) first, and send it again only if it is not there.'
export const UNKNOWN_REASON =
  'Orca+ has no record of this held action, so it was not approved. Ask the user before trying again.'

export function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? Reflect.get(value, key) : undefined
}

export function stringField(value: unknown, key: string): string | null {
  const read = field(value, key)
  return typeof read === 'string' && read ? read : null
}

export function plainObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

export function preToolUse(
  decision: 'allow' | 'deny',
  reason: string,
  updatedInput?: Record<string, unknown>,
  additionalContext?: string | null
) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: decision,
      permissionDecisionReason: reason,
      ...(updatedInput ? { updatedInput } : {}),
      // Custom build (hq-waiting-replies): the allow reason reaches only the user; this reaches the model.
      ...(additionalContext ? { additionalContext } : {})
    }
  }
}

/** Why: a card stored before every text was shown whole keeps only its start, with or without a note that says so. */
function isClipped(call: OutgoingDraftCall, body: string): boolean {
  if (body.length < MAX_OUTGOING_BODY_LENGTH) {
    return false
  }
  const original = call.editField ? call.toolInput[call.editField] : null
  return (
    /\n\[\d+ more characters are not shown\]$/.test(body) ||
    (typeof original === 'string' &&
      original.length > MAX_OUTGOING_BODY_LENGTH &&
      original.slice(0, MAX_OUTGOING_BODY_LENGTH) === body)
  )
}

/** Throws when `text`, what the owner saw, is only the start of the call. */
export function refuseClipped(call: OutgoingDraftCall, text: string): void {
  if (isClipped(call, text)) {
    throw new Error(
      'This card shows only the start of the action. Reject it and let the agent send it again.'
    )
  }
}

/** The input the approved call runs with: the original, or with the edited text in its field. */
export function approvedToolInput(
  draft: PulseDraft,
  call: OutgoingDraftCall,
  release: GateRelease = {}
): Record<string, unknown> | null {
  const input = { ...call.toolInput }
  if (call.editField && !isClipped(call, draft.body)) {
    input[call.editField] = draft.body
  }
  if (release.threadTs) {
    input.thread_ts = release.threadTs
  }
  const changed = Object.keys(input).some((key) => input[key] !== call.toolInput[key])
  return changed ? input : null
}

export function replyFor(
  draft: PulseDraft,
  deps: {
    db: PulseDb
    posting: boolean
    abandoned: boolean
    lastSeen: Map<string, number>
    releases: Map<string, GateRelease>
  }
): GateReply {
  const call = draft.call
  if (!call) {
    return { state: 'final', output: preToolUse('deny', UNKNOWN_REASON) }
  }
  if (deps.posting) {
    return { state: 'pending', id: draft.id }
  }
  switch (draft.status) {
    case 'pending':
      return { state: 'pending', id: draft.id }
    case 'approved':
    case 'sent': {
      if (draft.status === 'sent' && deps.db.decidedOnPhone(draft.id)) {
        return {
          state: 'final',
          output: preToolUse(
            'deny',
            'This one-time approval was already released. Verify the result before retrying.'
          )
        }
      }
      const release = deps.releases.get(draft.id)
      const sentReason = release ? release.sentReason : restartedPostReason(deps.db, draft.id)
      if (sentReason) {
        // Why deny: the message is out already (or may be); the agent's call must not send it again.
        if (draft.status === 'approved') {
          deps.db.markDraftDelivery(draft.id, 'sent')
          deps.lastSeen.delete(draft.id)
        }
        return { state: 'final', output: preToolUse('deny', sentReason) }
      }
      if (draft.status === 'approved') {
        // Why: "sent" here means released to the agent; the tool call itself runs in the agent.
        deps.db.markDraftDelivery(draft.id, 'sent')
        deps.lastSeen.delete(draft.id)
        deps.releases.delete(draft.id)
      }
      const input = approvedToolInput(draft, call, release)
      const edited = call.editField !== null && call.toolInput[call.editField] !== draft.body
      return {
        state: 'final',
        output: preToolUse(
          'allow',
          edited
            ? 'The user approved this action with edits in the Orca+ bell.'
            : 'The user approved this action in the Orca+ bell.',
          input ?? undefined,
          outgoingWaitingFollowUp(call, draft.target)
        )
      }
    }
    case 'rejected':
    case 'failed':
      return {
        state: 'final',
        output: preToolUse(
          'deny',
          deps.releases.get(draft.id)?.denyReason ??
            (deps.abandoned ? ABANDONED_REASON : REJECTED_REASON)
        )
      }
  }
}

/** After a restart: what Orca+'s own post left the agent, or null when its call should send. */
function restartedPostReason(db: PulseDb, id: string): string | null {
  const note = db.draftOwnerPost(id)
  if (!note || note.state === 'declined') {
    return null
  }
  return note.state === 'sent' ? note.reason : RESTARTED_POST_REASON
}

/** Custom build (hq-plus-ui): «Tell agent» on a held message — not sent, the owner's words instead. */
export function outgoingNoteReason(note: string): string {
  return [
    'The user has not sent this yet. They tell you:',
    '"""',
    note,
    '"""',
    'Change the message as they ask and send it again; it will be held for their approval again.'
  ].join('\n')
}
