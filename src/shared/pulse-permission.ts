// Custom build (agent-permission, owner 19.12): an agent asking the owner for a go-ahead (a deploy, a prod
// write) with `orca pulse draft add --kind permission`. Codex has no gate hook, so this is its Approve.
// Stored as kind 'other' (the drafts table checks kind) with source 'permission' and the asking chat's
// session id as target; the owner's Approve / Reject goes back to that chat, nothing is sent anywhere.
import type { PulseDecision, PulseDraft } from './pulse-types'

export const PULSE_PERMISSION_SOURCE = 'permission'

/** The journal source of a permission request's card; HQ+ shows Approve / Reject on it. */
export const HQ_PERMISSION_JOURNAL_SOURCE = 'agent-permission'
/** Decided, and Orca+ is still carrying the answer to the chat; the card asks nothing. */
export const HQ_PERMISSION_SENDING_SOURCE = 'agent-permission-sending'
/** Decided, but the chat did not take the answer; the card offers only to send it again. */
export const HQ_PERMISSION_RESEND_SOURCE = 'agent-permission-resend'

/** A decision as agents may read it: no words of the owner's answer until the chat has them. */
export function withoutUnsentPermissionWords(decision: PulseDecision): PulseDecision {
  const context = decision.sentContext
  if (!context?.permissionDelivery || context.permissionDelivery === 'delivered') {
    return decision
  }
  const { permissionText: _text, permissionNote: _note, ...sentContext } = context
  return { ...decision, sentContext }
}

type DraftShape = Pick<PulseDraft, 'kind' | 'source' | 'target' | 'call'>

/** A request for the owner's go-ahead: `--kind permission`, or an older `--kind other` with no addressee. */
export function isPulsePermissionDraft(draft: DraftShape): boolean {
  if (draft.call || draft.kind !== 'other') {
    return false
  }
  return draft.source === PULSE_PERMISSION_SOURCE || !draft.target?.trim()
}

/** The chat that asked; null for an older request that did not say. */
export function pulsePermissionAuthor(draft: DraftShape): string | null {
  return isPulsePermissionDraft(draft) && draft.source === PULSE_PERMISSION_SOURCE
    ? draft.target?.trim() || null
    : null
}

/** What the draft is, in a line: the card's title on the Mac and the phone. */
export function pulseDraftTitle(draft: DraftShape & Pick<PulseDraft, 'title' | 'body'>): string {
  if (draft.title !== null) {
    return draft.title
  }
  return isPulsePermissionDraft(draft)
    ? (draft.body.split('\n')[0]?.slice(0, 80) ?? 'request')
    : `${draft.kind} → ${draft.target ?? 'no target'}`
}

/** What the asking chat reads when the owner answers on the card. */
export function pulsePermissionAnswer(
  outcome: 'approved' | 'rejected' | 'note',
  title: string,
  note: string,
  decided = false
): string {
  const words = note.trim()
  if (outcome === 'note') {
    return `The owner about your request «${title.replace(/^(Approve|Permission):\s*/, '').trim()}» (${decided ? 'already decided, the decision comes separately' : 'not decided yet'}):\n${words}`
  }
  const head = outcome === 'approved' ? 'Approved by owner' : 'Rejected by owner'
  const what = title.replace(/^(Approve|Permission):\s*/, '').trim()
  return [
    `${head}${outcome === 'rejected' && words ? `: ${words}` : ''}`,
    what ? `Request: ${what}` : '',
    outcome === 'approved' && words ? `Owner's note: ${words}` : ''
  ]
    .filter(Boolean)
    .join('\n')
}
