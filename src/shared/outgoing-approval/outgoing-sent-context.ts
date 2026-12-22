// Custom build (hq-sent-history): what an approved (or rejected) outgoing call was, kept with its
// decision — where it went, which thread it answered, and which project and chat sent it — so the
// history can say more than «Slack · send message».
import type { PulseDraft } from '../pulse-types'
import { readInputString } from './outgoing-action'
import {
  clickUpMessagePlace,
  lastPathSegment,
  type OutgoingApprovalContext
} from './outgoing-approval-bell'
import { outgoingRef } from './outgoing-footer'

export type OutgoingSentContext = {
  service: string | null
  operation: string | null
  /** `#channel`, `DM with Name`; null when it could not be named. */
  targetName: string | null
  /** The raw channel, user, task or host the call named. */
  targetId: string | null
  threadTs: string | null
  /** Who said what the call answered, in a thread. */
  replyingTo: string | null
  chatName: string | null
  agentSessionId: string | null
  worktreeId: string | null
  /** Folder of the workspace the call ran in. */
  project: string | null
  /** A decision from before this was kept: the approval card's first line, as the owner saw it. */
  head: string | null
  /** Custom build (outgoing-footer): the ClickUp task it was about. */
  taskId: string | null
  taskUrl: string | null
  taskName: string | null
  /** The short code its footer carries; the history finds the message by it. */
  ref: string | null
  /** The footer line it was sent with; null when sent without one. */
  footer: string | null
  /** Custom build (outgoing-venue): the owner sent it to the task or to Slack instead. */
  movedTo: 'clickup' | 'slack' | null
  /** Custom build (hq-request-ledger): the HQ project of the sending chat's workspace; null when HQ
   *  knows none (`project` above is only the folder's name). */
  hqProject?: string | null
  /** Custom build (router v2 T1): the work the owner bound it to on the card (a session id). */
  workId?: string | null
  /** Custom build (HX T2c): the owner's «Always for this» rule that approved it without a card. */
  standingRuleId?: string | null
  /** Custom build (auto-approve, owner 21.12): the gate let it pass without a card. */
  autoApproved?: boolean
  /** Custom build (agent-permission): whether the asking chat has the owner's answer yet; «failed» waits
   *  for the owner to send it again. */
  permissionDelivery?: 'pending' | 'failed' | 'delivered'
  /** Custom build (agent-permission): how many times the chat did not take it; each asks the owner anew. */
  permissionFailures?: number
  /** Custom build (agent-permission): the send's operation id, reused on a retry so the chat gets it once. */
  permissionDeliveryId?: string
  /** Custom build (agent-permission): the answer as first sent, note included; a retry sends it again. */
  permissionText?: string
}

export type OutgoingSentExtras = {
  worktreeId?: string | null
  head?: string | null
  footer?: string | null
  movedTo?: 'clickup' | 'slack' | null
  /** The thread the owner put it in, over the one the call named. */
  threadTs?: string | null
  hqProject?: string | null
  workId?: string | null
  standingRuleId?: string | null
}

export function outgoingSentContext(
  draft: PulseDraft,
  named: OutgoingApprovalContext = {},
  extras: OutgoingSentExtras = {}
): OutgoingSentContext {
  const call = draft.call
  return {
    service: call?.service || null,
    operation: call?.operation || null,
    targetName: clickUpMessagePlace(draft, named.targetName) ?? named.targetName ?? null,
    targetId: draft.target,
    threadTs: extras.threadTs ?? (readInputString(call?.toolInput, 'thread_ts') || null),
    replyingTo: named.replyingTo ?? null,
    chatName: named.chatName ?? null,
    agentSessionId: call?.agentSessionId ?? null,
    worktreeId: extras.worktreeId ?? null,
    project: lastPathSegment(call?.cwd),
    head: extras.head ?? null,
    taskId: named.task?.id ?? null,
    taskUrl: named.task?.url ?? null,
    taskName: named.task?.name ?? null,
    ref: outgoingRef(draft.id),
    footer: extras.footer ?? null,
    movedTo: extras.movedTo ?? null,
    hqProject: extras.hqProject ?? null,
    ...(extras.workId ? { workId: extras.workId } : {}),
    ...(extras.standingRuleId ? { standingRuleId: extras.standingRuleId } : {})
  }
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

/** Null for anything that is not a stored context; unknown fields read as missing. */
export function parseOutgoingSentContext(json: string | null): OutgoingSentContext | null {
  if (!json) {
    return null
  }
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  return readOutgoingSentContext(value)
}

export function readOutgoingSentContext(value: unknown): OutgoingSentContext | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const field = (key: string): string | null => text(Reflect.get(value, key))
  const deliveryId = field('permissionDeliveryId')
  const answerText = field('permissionText')
  const deliveryState = field('permissionDelivery')
  const failures = Reflect.get(value, 'permissionFailures')
  return {
    service: field('service'),
    operation: field('operation'),
    targetName: field('targetName'),
    targetId: field('targetId'),
    threadTs: field('threadTs'),
    replyingTo: field('replyingTo'),
    chatName: field('chatName'),
    agentSessionId: field('agentSessionId'),
    worktreeId: field('worktreeId'),
    project: field('project'),
    head: field('head'),
    taskId: field('taskId'),
    taskUrl: field('taskUrl'),
    taskName: field('taskName'),
    ref: field('ref'),
    footer: field('footer'),
    movedTo:
      field('movedTo') === 'clickup' ? 'clickup' : field('movedTo') === 'slack' ? 'slack' : null,
    hqProject: field('hqProject'),
    ...(field('workId') ? { workId: field('workId') } : {}),
    ...(field('standingRuleId') ? { standingRuleId: field('standingRuleId') } : {}),
    ...(Reflect.get(value, 'autoApproved') === true ? { autoApproved: true } : {}),
    ...(deliveryState === 'pending' || deliveryState === 'failed' || deliveryState === 'delivered'
      ? { permissionDelivery: deliveryState }
      : {}),
    ...(typeof failures === 'number' && failures > 0 ? { permissionFailures: failures } : {}),
    ...(deliveryId ? { permissionDeliveryId: deliveryId } : {}),
    ...(answerText ? { permissionText: answerText } : {})
  }
}
