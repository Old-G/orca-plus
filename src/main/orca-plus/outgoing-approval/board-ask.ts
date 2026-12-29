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
import { hqDraftSend, isHqDraftSending } from '../../hq-today/hq-request-on-desktop'
import type { HqPhonePress } from '../../hq-journal/hq-owner-words-attempt'
import type { PhoneDecision } from '../pulse/pulse-decisions'
import type { PulseDb } from '../pulse/pulse-db'
import {
  admitBoardPhone,
  BOARD_PASS_MS,
  boardPass,
  boardPassHolds,
  phonePress,
  phoneStillHolds,
  type AdmittedPhone,
  type PhoneContext,
  type PhonePaired
} from './board-phone'
import { settleAgentDraft } from './outgoing-permission-delivery'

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
    /** Asked about again right before the words go: it may lose its permission meanwhile. */
    phone: HqPhonePress
  }) => Promise<unknown>
}

export type BoardAskRequest = Extract<BoardRequest, { kind: 'ask' | 'answer' }>
const CHANGED = { kind: 'changed' } as const
const MAC_ONLY = { kind: 'changed', why: 'mac-only' } as const

function askOf(draft: PulseDraft, last: PulseDecision | null): BoardAsk | null {
  const chat = pulsePermissionAuthor(draft) !== null
  if (draft.status === 'pending') {
    return { kind: isPulsePermissionDraft(draft) ? 'request' : 'draft', chat }
  }
  return last?.sentContext?.permissionDelivery === 'failed'
    ? { kind: 'again', chat, given: last.outcome === 'rejected' ? 'rejected' : 'approved' }
    : null
}

/** What the card shows this phone now, and the pass that binds an answer to exactly that. */
function readAsk(ctx: PhoneContext, draftId: string, expires: number, open: () => PulseDb) {
  const phone = admitBoardPhone(ctx, open)
  if (!phone) {
    return { refused: { kind: 'denied' } as const }
  }
  const { db } = phone
  const draft = db.getDraft(draftId)
  if (!draft) {
    return { refused: CHANGED }
  }
  if (draft.call) {
    return { refused: draft.status === 'pending' ? MAC_ONLY : CHANGED }
  }
  const last = db.listDecisions({ kind: 'approval', draftId: draft.id, limit: 1 })[0] ?? null
  const ask = askOf(draft, last)
  if (!ask) {
    return { refused: CHANGED }
  }
  if (!draft.body.trim() || draft.body.length >= MAX_OUTGOING_BODY_LENGTH) {
    return { refused: MAC_ONLY }
  }
  const shown = {
    draftId: draft.id,
    room: null,
    title: pulseDraftTitle(draft),
    body: draft.body,
    target: '',
    thread: null,
    editable: false,
    expires,
    work: null,
    ask
  }
  // Why the decision too: every Send again, here or on the Mac, changes it, so a pass repeats nothing.
  return { phone, draft, shown, token: boardPass(phone, [draft, last, shown]) }
}

const proofOf = ({ device, grant }: AdmittedPhone, expected: PulseDraft): PhoneDecision => ({
  deviceId: device.deviceId,
  pairedAt: device.pairedAt,
  grant,
  expected
})

/** Custom build (hq-phone-press): the text a phone may have «Send via HQ» hand on — the one it was
 *  shown, by the same switch and pass as «Not needed». */
export function admitBoardSend(
  ctx: PhoneContext,
  request: { draftId: string; token: string; expires: number },
  open: () => PulseDb
): { ok: true; title: string; body: string; phone: PhoneDecision } | { ok: false; error: string } {
  const read = readAsk(ctx, request.draftId, request.expires, open)
  if (read.refused?.kind === 'denied') {
    return { ok: false, error: 'Turn on «Allow Feed approvals» for this phone on the Mac first.' }
  }
  if (
    read.refused ||
    read.shown.ask.kind !== 'draft' ||
    !boardPassHolds(read.token, request, Date.now())
  ) {
    return { ok: false, error: 'This card changed. Nothing was sent — open it again.' }
  }
  const { draft, shown, phone } = read
  return { ok: true, title: shown.title, body: draft.body, phone: proofOf(phone, draft) }
}

/** The window asks right before it hands the text on: the press has waited since it was admitted. */
export function takePhoneSend(db: PulseDb, draftId: string, paired: PhonePaired): boolean {
  const press = hqDraftSend(draftId)
  if (!press?.phone || !phoneStillHolds(db, press.phone, paired)) {
    return false
  }
  press.handed = true
  return true
}

/** Settles the draft an HQ chat took from the phone. Why also after a revoke: the chat has the text by
 *  then, and a draft left pending would be sent a second time. */
export function settlePhoneSend(db: PulseDb, draftId: string, paired: PhonePaired): void {
  const press = hqDraftSend(draftId)
  if (!press?.phone || !press.handed) {
    throw new Error(`outgoing-approval: no phone is sending ${draftId}`)
  }
  const phone = phoneStillHolds(db, press.phone, paired) ? press.phone : undefined
  settleAgentDraft(db, draftId, 'approved', undefined, phone)
}

export async function answerBoardAsk(
  ctx: PhoneContext,
  request: BoardAskRequest,
  service: BoardAskHost
): Promise<BoardResult> {
  const now = Date.now()
  const read = readAsk(
    ctx,
    request.draftId,
    request.kind === 'ask' ? now + BOARD_PASS_MS : request.expires,
    service.db
  )
  if (read.refused) {
    return read.refused
  }
  const { draft, shown, token } = read
  const { db } = read.phone
  const { ask, title } = shown
  if (request.kind === 'ask') {
    return { kind: 'preview', preview: { ...shown, token } }
  }
  if (!boardPassHolds(token, request, now)) {
    return CHANGED
  }

  // No await from the check above to the write below: the Mac may decide the same request.
  const { reply } = request
  const proof = proofOf(read.phone, draft)
  if (ask.kind === 'again' && reply.action === 'again') {
    service.answer(draft.id, 'again', '')
    return { kind: 'saved' }
  }
  if (ask.kind === 'draft' && reply.action === 'drop') {
    // Why: an HQ chat is being handed this text; dropped now, it would go out all the same.
    if (isHqDraftSending(draft.id)) {
      return CHANGED
    }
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
    await service.words({ entryId: entry.id, text: note, outcome, phone: phonePress(proof) })
    return { kind: 'saved' }
  }
  service.answer(draft.id, outcome, pulsePermissionAnswer(outcome, title, note), proof)
  return { kind: 'saved' }
}
