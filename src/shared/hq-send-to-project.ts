// What «send to this project» on an incoming card came to. No runtime imports: the window, the phone and main read it.
import { hqRouterStopLine, type HqRouterStop } from './hq-router-stop'
import type { HqIntakeSelection } from './hq-slack-intake'

const STOPS = {
  gone: 'This card is already handled or has changed. Open it again in Feed to send.',
  unsupported: 'This card cannot be sent to a project. Pick a chat for it.',
  'no-project': 'HQ has no page for this project.',
  remote: 'This project lives on another computer. Pick one of its chats.',
  hq: 'This is HQ itself, not a project. Pick a chat instead.',
  'other-room': 'This message belongs to another room than the project. Pick a chat instead.',
  unverified:
    'Could not check that this message may go to the project: its room or source cannot be confirmed now. Try again or pick a chat.',
  'not-lead':
    'The picked chat no longer leads this project, so nothing was sent. Pick a lead or the project again.',
  routed: 'The router has already given this message to a chat.',
  'no-record':
    'Nothing shows that this message was sent. Look at the project lead before you send it again.'
}

export type HqSendToProjectStop = keyof typeof STOPS | HqRouterStop

/** `name`: the chat's thread address, else its short id. */
export type HqOpenLead = { sessionId: string; name: string }

/** `lead`: the one the owner picked among several; it gets the card only while it leads the project. */
export type HqProjectSelection = HqIntakeSelection & { lead?: string }

type Refusal = {
  reason: HqSendToProjectStop
  /** One sentence for the owner. */
  error: string
  /** With `several-leads` and `not-lead`: the open leads he may pick from. */
  leads?: HqOpenLead[]
  /** Whose `leads` they are: a press that joined another gets that one's project. */
  project?: string
}

type Taken = Notice & { project: string; sessionId: string; started: boolean; tabId?: string }

/** `notice`: this press brought other words than the one it joined, and they did not go. */
type Notice = { notice?: string }

/** `project` is the page slug the message went to: a press that joined an earlier one gets that one's. */
export type HqSendToProjectResult =
  /** The chat has all of it and main closed the card: the caller closes nothing. */
  | ({ state: 'sent' } & Taken)
  /** The chat has the message, but the card is still open in Feed. */
  | ({ state: 'partial'; note: string } & Taken)
  /** Not a refusal: ask again with `check`, which sends nothing. `waitingFor`: the chat it waits for. */
  | ({ state: 'waiting'; project: string; waitingFor?: string; note: string } & Notice)
  /** The card stays as it was; `chat`: the one the router gave it to. */
  | ({ state: 'refused'; chat?: string } & Refusal)

/** What a press on the project would do now, by the rules of the send itself. */
export type HqProjectLeadState = { slug: string } & (
  | { state: 'open'; sessionId: string }
  | { state: 'new' }
  | { state: 'opening' }
  | ({ state: 'blocked' } & Refusal)
)

export const HQ_CARD_PARTS_MAX = 3

/** One project of a card sent to several. */
export type HqCardPart = { slug: string; name: string } & (
  | { state: 'sent' | 'waiting' }
  /** Its lead does not have it, and only the owner's next press sends it. */
  | { state: 'stopped'; error: string; leads?: HqOpenLead[] }
)

export type HqCardParts =
  /** Every project in `names` has it (none: closed before this look). `edited`: the message has changed since,
   *  so the card stays open with its new words; otherwise it is closed. */
  { state: 'sent'; names?: string[]; edited?: true } | { state: 'parts'; parts: HqCardPart[] }

/** `refused`: nothing went to any project. */
export type HqSendToProjectsResult = HqCardParts | { state: 'refused'; error: string }

export const HQ_PROJECT_LEAD_STATES_MAX = 8

export const HQ_SENT_IN_PART =
  'The project lead has the message. The card stays open: a part of it did not go or it has changed since.'
export const HQ_PART_CUT =
  'Its lead took the message without every line: the queued copy was edited. Send again to bring all of it, or leave this project out.'
export const HQ_WORDS_NOT_SENT =
  'The card was already on its way: the note or text of this press did not go. Write it to the chat.'
export const HQ_SEND_ON_ITS_WAY =
  'The message is on its way to the project lead. It is not sent twice.'

/** Why a card stays open: closing it would erase which projects have it. */
export const HQ_PART_ON_ITS_WAY =
  'A part of this card is on its way to a project lead. The card can be closed once the lead takes it.'

export function hqSendToProjectStop(
  reason: HqSendToProjectStop
): Extract<HqSendToProjectResult, { state: 'refused' }> {
  return { state: 'refused', ...hqSendRefusal(reason) }
}

export function hqSendRefusal(reason: HqSendToProjectStop): Refusal {
  return { reason, error: isOwnStop(reason) ? STOPS[reason] : hqRouterStopLine(reason) }
}

function isOwnStop(reason: HqSendToProjectStop): reason is keyof typeof STOPS {
  return Object.hasOwn(STOPS, reason)
}
