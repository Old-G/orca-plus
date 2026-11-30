// Custom build (router feedback R5a): calls Orca+ itself makes once the owner approves — the thanks in
// a Slack thread, as him. Held as the same card an agent's call raises; no hook waits for it, so the
// sweep keeps it, and the main process runs it on his Approve.
import { classifyOutgoingToolCall } from '../../../shared/outgoing-approval/outgoing-action-classifier'
import type { OutgoingDraftCall } from '../../../shared/outgoing-approval/outgoing-action'
import { slackOwnerPostPlan } from '../../../shared/outgoing-approval/outgoing-slack-owner-post'
import type { PulseDraft } from '../../../shared/pulse-types'
import { slackOwnerPost } from '../../slack/slack-owner-actions'
import { logHqRouterSlackOwner } from '../../hq-today/hq-router-log'
import type { PulseDb } from '../pulse/pulse-db'
import {
  GATE_DRAFT_SOURCE,
  GATE_OWN_FINGERPRINT,
  approvedToolInput,
  type GateRelease
} from './outgoing-approval-gate'

export const GATE_OWN_AGENT = 'orca-plus'
const OWN_SLACK_TOOL = 'mcp__claude_ai_Slack__slack_send_message'

export function isOwnGateDraft(draft: Pick<PulseDraft, 'fingerprint'>): boolean {
  return !!draft.fingerprint?.startsWith(GATE_OWN_FINGERPRINT)
}

type OwnDeps = { db: () => PulseDb; onChanged?: () => void }

/** A call of Orca+ itself as a pending card; null when the gate would not hold it. Same fingerprint,
 *  same card, in any status — a thanks the owner rejected never comes back. */
export function holdOwnCall(
  deps: OwnDeps,
  input: { toolName: string; toolInput: Record<string, unknown>; fingerprint: string }
): PulseDraft | null {
  const action = classifyOutgoingToolCall(input.toolName, input.toolInput, null)
  if (!action || !input.fingerprint.startsWith(GATE_OWN_FINGERPRINT)) {
    return null
  }
  const call: OutgoingDraftCall = {
    agent: GATE_OWN_AGENT,
    toolName: input.toolName,
    toolInput: input.toolInput,
    toolUseId: null,
    sessionId: null,
    cwd: null,
    paneKey: null,
    agentSessionId: null,
    service: action.service,
    operation: action.operation,
    editField: action.editField
  }
  const { record, created } = deps.db().addDraft({
    kind: action.draftKind,
    target: action.target,
    title: `${action.service} · ${action.operation}`,
    body: action.body,
    source: GATE_DRAFT_SOURCE,
    sourceRef: null,
    fingerprint: input.fingerprint,
    call
  })
  if (created) {
    deps.onChanged?.()
  }
  return record
}

let bound: OwnDeps | null = null

export function bindOwnCalls(deps: OwnDeps): void {
  bound = deps
}

/** A Slack message as the owner, held as an Approve card; false before the gate is up. */
export function holdOwnSlackMessage(input: {
  channel: string
  threadTs: string | null
  text: string
  fingerprint: string
}): boolean {
  if (!bound) {
    return false
  }
  return !!holdOwnCall(bound, {
    toolName: OWN_SLACK_TOOL,
    toolInput: {
      channel_id: input.channel,
      message: input.text,
      ...(input.threadTs ? { thread_ts: input.threadTs } : {})
    },
    fingerprint: input.fingerprint
  })
}

/** Runs an own call the owner approved — the Slack post with his token — and records how it went. */
export async function runOwnCall(
  pulse: PulseDb,
  decided: PulseDraft,
  release: GateRelease,
  post: typeof slackOwnerPost = slackOwnerPost,
  log: typeof logHqRouterSlackOwner = logHqRouterSlackOwner
): Promise<void> {
  const call = decided.call
  if (!call || call.toolName !== OWN_SLACK_TOOL) {
    console.warn('[outgoing-approval] own call of an unknown kind', decided.id)
    pulse.markDraftDelivery(decided.id, 'failed')
    return
  }
  const input = approvedToolInput(decided, call, release) ?? call.toolInput
  const text = typeof input.message === 'string' ? input.message : decided.body
  const channel = typeof input.channel_id === 'string' ? input.channel_id : ''
  const threadTs = typeof input.thread_ts === 'string' ? input.thread_ts : null
  // Custom build (slack-owner-post, owner 30.11): the footer small and grey under the text, as for an
  // agent's message; a text Slack's markdown block cannot hold keeps the footer in the text.
  const plan = slackOwnerPostPlan(call, decided.body, release.footer ?? null, threadTs)
  const result = plan
    ? await post(plan)
    : channel
      ? await post({ channel, threadTs, text })
      : 'failed'
  // R5d: the router's thanks is an own call; its outcome (missing-scope too) goes to hq-router.log.
  log('post', result, { channel, ts: threadTs, id: decided.id })
  if (result !== 'done') {
    console.warn('[outgoing-approval] own Slack post not sent:', result, decided.id)
  }
  pulse.markDraftDelivery(decided.id, result === 'done' ? 'sent' : 'failed')
}
