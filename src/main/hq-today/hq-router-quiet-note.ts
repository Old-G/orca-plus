import type { HqIntake } from '../../shared/hq-slack-intake'
import type { HqRouterNoChatDeps } from './hq-router-fallback'

const notes = new WeakMap<object, Map<string, string>>()

/** Writes a router outcome for a card once, and again only when it changes — each poll repeats it. */
export function hqRouterNoteOnce(
  owner: object,
  key: string,
  outcome: string,
  note: ((key: string, outcome: string) => void) | undefined
): void {
  const seen = notes.get(owner) ?? new Map<string, string>()
  notes.set(owner, seen)
  if (seen.get(key) === outcome) {
    return
  }
  if (seen.size > 2000) {
    seen.clear()
  }
  seen.set(key, outcome)
  note?.(key, outcome)
}

/** Why a no-chat card the poll saw started nothing — the log line, not the card. */
export function hqRouterQuietWhy(
  card: HqIntake,
  review: boolean,
  since: number | null | undefined,
  raised: boolean,
  deps: HqRouterNoChatDeps
): string {
  if (!(deps.routerOn?.() ?? true)) {
    return 'router off'
  }
  const reviewWhy =
    since == null
      ? 'HQ review off'
      : card.at < since
        ? 'arrived before the HQ review window'
        : 'not an HQ review case'
  return review ? 'HQ review' : `${reviewWhy}, ${autoWhy(card, raised, deps)}`
}

function autoWhy(card: HqIntake, raised: boolean, deps: HqRouterNoChatDeps): string {
  if (raised) {
    return 'raised before'
  }
  if (card.pasted) {
    return 'a paste'
  }
  if (card.via === 'mention') {
    return 'a mention'
  }
  const how = card.route?.how
  if (how === 'new-mark' || how === 'fallback') {
    return how === 'new-mark' ? 'a 🆕 mark' : 'no model answered'
  }
  if (card.route?.askFirst) {
    return 'asks first'
  }
  if (card.route?.manual) {
    return 'a manual route'
  }
  return deps.autoOn() ? 'auto start on' : 'auto start off'
}
