import { createHmac, randomBytes } from 'node:crypto'
import type { RpcContext } from '../../runtime/rpc/core'
import type { PhoneDecision } from '../pulse/pulse-decisions'
import type { PulseDb } from '../pulse/pulse-db'
import type { PulseDraft, PulseApprovalOutcome } from '../../../shared/pulse-types'
import {
  outgoingApprovalHead,
  type OutgoingApprovalContext
} from '../../../shared/outgoing-approval/outgoing-approval-bell'
import type { OutgoingApprovalChoice } from '../../../shared/outgoing-approval/outgoing-approval-options'
import {
  readInputString,
  MAX_OUTGOING_BODY_LENGTH
} from '../../../shared/outgoing-approval/outgoing-action'
import type { BoardRequest, BoardResult } from '../../../shared/rpc-contract/hq-board-params'
import type { OutgoingWorkPlan } from './outgoing-work'

type PhoneContext = Pick<
  RpcContext,
  'callerScope' | 'clientKind' | 'pairedDeviceId' | 'pairedDeviceParentId' | 'signal'
> & {
  deviceSelf?: Pick<NonNullable<RpcContext['deviceSelf']>, 'currentBoardPhone'>
}
type BoardHost = {
  db: () => PulseDb
  pending: () => PulseDraft[]
  context: (id: string) => OutgoingApprovalContext | undefined
  work: (draft: PulseDraft) => OutgoingWorkPlan | null
  decide: (
    id: string,
    outcome: PulseApprovalOutcome,
    text: string | undefined,
    choice: OutgoingApprovalChoice,
    phone: PhoneDecision
  ) => void
  review: (input: unknown) => boolean
}

let host: BoardHost | undefined
export function bindBoardHost(value: BoardHost) {
  host = value
}

const key = randomBytes(32)
const ttl = 3 * 60_000

export function reviewFromPhone(
  ctx: PhoneContext,
  request: BoardRequest,
  service = host
): BoardResult {
  if (
    !service ||
    ctx.signal?.aborted ||
    ctx.callerScope?.kind !== 'mobile' ||
    ctx.callerScope.delegated ||
    ctx.pairedDeviceParentId ||
    ctx.clientKind !== 'mobile'
  ) {
    return { kind: 'denied' }
  }
  const device = ctx.deviceSelf?.currentBoardPhone?.()
  if (!device || device.deviceId !== ctx.pairedDeviceId) {
    return { kind: 'denied' }
  }
  const db = service.db()
  const grant = db.boardGrant(device.deviceId, device.pairedAt)
  if (!grant) {
    return { kind: 'denied' }
  }
  if (request.kind === 'work') {
    return { kind: service.review(request.command) ? 'saved' : 'changed' }
  }
  const drafts = service.pending()
  const roomOf = (d: PulseDraft) =>
    d.call?.agentSessionId ? (db.getSession(d.call.agentSessionId)?.workspace ?? null) : null
  const titleOf = (d: PulseDraft) => outgoingApprovalHead(d, service.context(d.id))
  if (request.kind === 'list') {
    return {
      kind: 'list',
      items: drafts.flatMap((d) => {
        const room = roomOf(d)
        return request.room === null || room === request.room
          ? [{ draftId: d.id, title: titleOf(d), room }]
          : []
      })
    }
  }
  const d = drafts.find((d) => d.id === request.draftId)
  if (
    !d?.call ||
    d.status !== 'pending' ||
    !d.body.trim() ||
    d.body.length >= MAX_OUTGOING_BODY_LENGTH ||
    (d.call.editField !== null && readInputString(d.call.toolInput, d.call.editField) !== d.body)
  ) {
    return { kind: 'changed' }
  }
  const now = Date.now()
  const expires = request.kind === 'preview' ? now + ttl : request.expires
  const plan = service.work(d)
  const fields = {
    draftId: d.id,
    room: roomOf(d),
    title: titleOf(d),
    body: d.body,
    target: d.target ?? d.call.service,
    thread: readInputString(d.call.toolInput, 'thread_ts'),
    editable: !!d.call.editField,
    expires,
    work: plan?.choices.find((c) => c.id === plan.current)?.title ?? null
  }
  // Bind the undisclosed tool arguments as well as the text and destination shown to this phone.
  const token = createHmac('sha256', key)
    .update(JSON.stringify([device, grant, d, fields, plan?.current]))
    .digest('hex')
  if (request.kind === 'preview') {
    return { kind: 'preview', preview: { ...fields, token } }
  }
  if (token !== request.token || expires <= now || expires > now + ttl) {
    return { kind: 'changed' }
  }
  const proof = { deviceId: device.deviceId, pairedAt: device.pairedAt, grant, expected: d }
  const { reply } = request
  if (reply.action === 'edit' && !fields.editable) {
    return { kind: 'changed' }
  }
  // No await before the same synchronous pending → decided transition used on Mac.
  if (reply.action === 'reject' || reply.action === 'revise') {
    service.decide(
      d.id,
      'rejected',
      undefined,
      reply.action === 'revise' ? { note: reply.note } : {},
      proof
    )
  } else {
    service.decide(
      d.id,
      reply.action === 'edit' ? 'edited' : 'approved',
      reply.action === 'edit' ? reply.text : undefined,
      { footer: false, workId: plan?.current },
      proof
    )
  }
  return { kind: 'saved' }
}

export function boardGrant(open: () => PulseDb, ...args: unknown[]) {
  const [id, pairedAt, allow] = args
  if (
    typeof id !== 'string' ||
    !id ||
    id.length > 256 ||
    typeof pairedAt !== 'number' ||
    !Number.isSafeInteger(pairedAt) ||
    (allow !== undefined && typeof allow !== 'boolean')
  ) {
    return false
  }
  return !!open().boardGrant(id, pairedAt, allow)
}
