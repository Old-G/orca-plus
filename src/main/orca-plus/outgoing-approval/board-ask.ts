// Custom build (agent-permission): a chat's go-ahead request, an answer its chat did not take, and an
// agent's own draft, shown to and answered by the owner's phone. A held call has its own gate, not this.
import { HQ_JOURNAL_KIND } from '../../../shared/hq-journal'
import { MAX_OUTGOING_BODY_LENGTH } from '../../../shared/outgoing-approval/outgoing-action'
import {
  isPulsePermissionDraft,
  pulseDraftTitle,
  pulsePermissionAnswer,
  pulsePermissionAuthor
} from '../../../shared/pulse-permission'
import type { PulseDecision, PulseDraft } from '../../../shared/pulse-types'
import type {
  BoardAsk,
  BoardRequest,
  BoardResult
} from '../../../shared/rpc-contract/hq-board-params'
import type { PhoneDecision } from '../pulse/pulse-decisions'
import type { PulseDb } from '../pulse/pulse-db'
import {
  admitBoardPhone,
  BOARD_PASS_MS,
  boardPass,
  boardPassHolds,
  type PhoneContext
} from './board-phone'

export type BoardAskHost = {
  db: () => PulseDb
  /** The Mac card's own courier. */
  answer: (
    id: string,
    outcome: 'approved' | 'rejected' | 'again',
    text: string,
    phone?: PhoneDecision
  ) => void
  /** The owner's note on a request no chat made: decides once a chat has the note, throws if none took it. */
  words: (input: {
    entryId: string
    text: string
    outcome: 'approved' | 'rejected'
  }) => Promise<unknown>
}

export type BoardAskRequest = Extract<BoardRequest, { kind: 'ask' | 'answer' }>
const CHANGED = { kind: 'changed' } as const

function askOf(draft: PulseDraft, last: PulseDecision | null): BoardAsk | null {
  const chat = pulsePermissionAuthor(draft) !== null
  if (draft.status === 'pending') {
    return { kind: isPulsePermissionDraft(draft) ? 'request' : 'draft', chat }
  }
  return last?.sentContext?.permissionDelivery === 'failed'
    ? { kind: 'again', chat, given: last.outcome === 'rejected' ? 'rejected' : 'approved' }
    : null
}

export async function answerBoardAsk(
  ctx: PhoneContext,
  request: BoardAskRequest,
  service: BoardAskHost
): Promise<BoardResult> {
  const phone = admitBoardPhone(ctx, service.db)
  if (!phone) {
    return { kind: 'denied' }
  }
  const { db, device, grant } = phone
  const draft = db.getDraft(request.draftId)
  if (!draft) {
    return CHANGED
  }
  if (draft.call) {
    return draft.status === 'pending' ? { kind: 'changed', why: 'mac-only' } : CHANGED
  }
  const last = db.listDecisions({ kind: 'approval', draftId: draft.id, limit: 1 })[0] ?? null
  const ask = askOf(draft, last)
  if (!ask) {
    return CHANGED
  }
  if (!draft.body.trim() || draft.body.length >= MAX_OUTGOING_BODY_LENGTH) {
    return { kind: 'changed', why: 'mac-only' }
  }
  const now = Date.now()
  const title = pulseDraftTitle(draft)
  const shown = {
    draftId: draft.id,
    room: null,
    title,
    body: draft.body,
    target: '',
    thread: null,
    editable: false,
    expires: request.kind === 'ask' ? now + BOARD_PASS_MS : request.expires,
    work: null,
    ask
  }
  // Why the decision too: every Send again, here or on the Mac, changes it, so a pass repeats nothing.
  const token = boardPass(phone, [draft, last, shown])
  if (request.kind === 'ask') {
    return { kind: 'preview', preview: { ...shown, token } }
  }
  if (!boardPassHolds(token, request, now)) {
    return CHANGED
  }

  // No await from the check above to the write below: the Mac may decide the same request.
  const { reply } = request
  const proof = { deviceId: device.deviceId, pairedAt: device.pairedAt, grant, expected: draft }
  if (ask.kind === 'again' && reply.action === 'again') {
    service.answer(draft.id, 'again', '')
    return { kind: 'saved' }
  }
  if (ask.kind === 'draft' && reply.action === 'drop') {
    service.answer(draft.id, 'rejected', '', proof)
    return { kind: 'saved' }
  }
  if (ask.kind !== 'request' || (reply.action !== 'approve' && reply.action !== 'reject')) {
    return CHANGED
  }
  const outcome = reply.action === 'approve' ? 'approved' : 'rejected'
  const note = reply.note ?? ''
  if (note && !ask.chat) {
    const entry = db.listJournal({
      refId: draft.id,
      kind: HQ_JOURNAL_KIND.approveRequest,
      status: 'open'
    })[0]
    if (!entry) {
      throw new Error('Not delivered: HQ+ has no open card for this request. Try again.')
    }
    await service.words({ entryId: entry.id, text: note, outcome })
    return { kind: 'saved' }
  }
  service.answer(draft.id, outcome, pulsePermissionAnswer(outcome, title, note), proof)
  return { kind: 'saved' }
}
