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
  /** The short code the history finds the message by. */
  ref: string | null
  /** The footer line it was sent with, before 24.12; nothing is added to a message now. */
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
  /** Custom build (phone-permission): the phone that gave the answer; the chat gets it only while this
   *  pairing and grant stand. Send again on the Mac clears it. */
  permissionPhone?: PermissionPhone
  /** Custom build (phone-permission): the owner's words typed on the phone; the card of an answer that
   *  came back shows them. */
  permissionNote?: string
  /** Custom build (phone-permission): that phone lost its permission before the chat took the answer;
   *  «phone-unsure» when the chat may have it all the same. */
  permissionStopped?: 'phone' | 'phone-unsure'
}

/** What an agent may read of a decision: no words of an answer its asking chat does not have. */
export function withoutUndeliveredAnswer<T extends { sentContext: OutgoingSentContext | null }>(
  decision: T
): T {
  const context = decision.sentContext
  if (!context?.permissionDelivery || context.permissionDelivery === 'delivered') {
    return decision
  }
  const { permissionText: _text, permissionNote: _note, ...sentContext } = context
  return { ...decision, sentContext }
}

export type PermissionPhone = { deviceId: string; pairedAt: number; grant: string }

export type OutgoingSentExtras = {
  worktreeId?: string | null
  head?: string | null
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
    footer: null,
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

function permissionPhone(value: unknown): PermissionPhone | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const deviceId = text(Reflect.get(value, 'deviceId'))
  const grant = text(Reflect.get(value, 'grant'))
  const pairedAt: unknown = Reflect.get(value, 'pairedAt')
  return deviceId && grant && typeof pairedAt === 'number' ? { deviceId, pairedAt, grant } : null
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
  const phone = permissionPhone(Reflect.get(value, 'permissionPhone'))
  const stopped = field('permissionStopped')
  const note = field('permissionNote')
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
    ...(answerText ? { permissionText: answerText } : {}),
    ...(phone ? { permissionPhone: phone } : {}),
    ...(note ? { permissionNote: note } : {}),
    ...(stopped === 'phone' || stopped === 'phone-unsure' ? { permissionStopped: stopped } : {})
  }
}
