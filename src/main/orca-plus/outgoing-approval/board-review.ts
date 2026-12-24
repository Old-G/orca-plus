import { createHmac, randomBytes } from 'node:crypto'
import type { RpcContext } from '../../runtime/rpc/core'
import type { PhoneDecision } from '../pulse/pulse-decisions'
import type { PulseDb } from '../pulse/pulse-db'
import type { PulseDraft, PulseApprovalOutcome } from '../../../shared/pulse-types'
import {
  outgoingApprovalHead,
  outgoingSlackPlace,
  type OutgoingApprovalContext
} from '../../../shared/outgoing-approval/outgoing-approval-bell'
import type {
  OutgoingApprovalChoice,
  OutgoingApprovalOptions
} from '../../../shared/outgoing-approval/outgoing-approval-options'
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
  options: (draft: PulseDraft) => OutgoingApprovalOptions
  /** Names a raised card nobody has named since the app started. */
  name: (id: string) => Promise<void>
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

/** The cards held now; none when they cannot be read, so the app still starts. */
export function heldIds(pending: () => PulseDraft[]): ReadonlySet<string> {
  try {
    return new Set(pending().map((draft) => draft.id))
  } catch (error) {
    console.warn('[outgoing-approval] restored cards not read:', error)
    return new Set()
  }
}

const key = randomBytes(32)
const ttl = 3 * 60_000

/** Whether the card just shown offers all of this; `always` goes with a plain Approve only. */
function isOffered(choice: OutgoingApprovalChoice, offer: OutgoingApprovalOptions): boolean {
  const { threadTs, workId, moveTo, always } = choice
  return (
    (threadTs === undefined || offer.threads.some((thread) => thread.ts === threadTs)) &&
    (workId === undefined || !!offer.work?.choices.some((work) => work.id === workId)) &&
    (moveTo === undefined || offer.move?.to === moveTo) &&
    (!always || (!!offer.always && threadTs === undefined && moveTo === undefined))
  )
}

/** Names are read for a preview alone and only for a phone that may see it; a decision never waits. */
export async function answerBoardPhone(
  ctx: PhoneContext,
  request: BoardRequest,
  service = host
): Promise<BoardResult> {
  if (
    service &&
    request.kind === 'preview' &&
    !service.context(request.draftId) &&
    reviewFromPhone(ctx, request, service).kind === 'preview'
  ) {
    await service
      .name(request.draftId)
      .catch((error: unknown) => console.warn('[outgoing-approval] phone naming failed:', error))
  }
  return reviewFromPhone(ctx, request, service)
}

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
  if (!d?.call || d.status !== 'pending') {
    return { kind: 'changed' }
  }
  if (
    !d.body.trim() ||
    d.body.length >= MAX_OUTGOING_BODY_LENGTH ||
    (d.call.editField !== null && readInputString(d.call.toolInput, d.call.editField) !== d.body)
  ) {
    return { kind: 'changed', why: 'mac-only' }
  }
  const now = Date.now()
  const expires = request.kind === 'preview' ? now + ttl : request.expires
  const plan = service.work(d)
  const offer = service.options(d)
  const fields = {
    draftId: d.id,
    room: roomOf(d),
    title: titleOf(d),
    body: d.body,
    target: d.target ?? d.call.service,
    thread: readInputString(d.call.toolInput, 'thread_ts'),
    editable: !!d.call.editField,
    expires,
    work: plan?.choices.find((c) => c.id === plan.current)?.title ?? null,
    place: outgoingSlackPlace(d, service.context(d.id)),
    source: offer.source ?? null,
    move: offer.move,
    threads: offer.threads,
    workOptions: offer.work ?? null,
    always: offer.always ?? null
  }
  // Bind the undisclosed tool arguments as well as the text, destination and choices shown to this phone.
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
    const choice = reply.choice ?? {}
    if (!isOffered(choice, offer)) {
      return { kind: 'changed' }
    }
    service.decide(
      d.id,
      reply.action === 'edit' ? 'edited' : 'approved',
      reply.action === 'edit' ? reply.text : undefined,
      { ...choice, workId: choice.workId ?? plan?.current },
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
