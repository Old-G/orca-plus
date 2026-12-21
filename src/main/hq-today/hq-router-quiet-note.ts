import type { HqIntake } from '../../shared/hq-slack-intake'
import type { HqRouterNoChatDeps } from './hq-router-fallback'

const notes = new WeakMap<object, Set<string>>()

/** Writes each router outcome for a card once — each poll repeats it, and some flip between two. */
export function hqRouterNoteOnce(
  owner: object,
  key: string,
  outcome: string,
  note: ((key: string, outcome: string) => void) | undefined
): void {
  if (!note) {
    return
  }
  const seen = notes.get(owner) ?? new Set<string>()
  notes.set(owner, seen)
  const id = `${key}\n${outcome}`
  if (seen.has(id)) {
    return
  }
  if (seen.size > 5000) {
    seen.clear()
  }
  seen.add(id)
  note(key, outcome)
}

/** Why a no-chat card the poll saw started nothing — the log line, not the card. */
export function hqRouterQuietWhy(
  card: HqIntake,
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
  return `${reviewWhy}, ${autoWhy(card, raised)}`
}

function autoWhy(card: HqIntake, raised: boolean): string {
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
  return 'auto start off'
}
