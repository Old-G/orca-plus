import { randomUUID } from 'node:crypto'
import { holdRequest, heldInboxAction } from './hq-incoming-hold'
// Custom build (hq-mobile): what the paired phone presses — Do / Just reply on a request, a bell
// item's button — runs where that button's code lives, in the Orca+ window, exactly as it runs there.
import type { PhoneDecision } from '../orca-plus/pulse/pulse-decisions'
import { HQ_PLUS_TO_CHAT } from '../../shared/hq-plus-card-offer'
import type {
  HqDesktopCardAct,
  HqDesktopPress,
  HqRequestDesktopAction
} from '../../shared/rpc-contract/hq-projects-params'

/** Hands a payload to one window on a channel; false when no window can take it. */
type Sender = (channel: string, payload: unknown) => boolean

let sender: Sender | null = null

export function setHqDesktopSender(next: Sender | null): void {
  sender = next
}

type Run = { ok: true } | { ok: false; error: string }

const NO_WINDOW: Run = { ok: false, error: 'Orca+ has no open window on the Mac to run this in.' }

export function runHqRequestOnDesktop(id: string, action: HqRequestDesktopAction): Run {
  if (holdRequest(id)) {
    return { ok: false, error: 'Review this incoming request on your Mac.' }
  }
  return sender?.('hqProjects:runRequest', { id, action }) ? { ok: true } : NO_WINDOW
}

// Why: a window still loading may take a press late, after the phone was told nothing happened.
const CLAIM_WAIT_MS = 5_000
// Why: with the claim it stays under the 30 s an old phone page waits for a bell press.
const BELL_ANSWER_WAIT_MS = 20_000
// Why: longer than the window waits for a new chat's pane (120 s), so its own reason comes first.
const CHAT_ANSWER_WAIT_MS = 150_000

const NOT_TAKEN: Run = {
  ok: false,
  error: 'The Mac window did not answer. Nothing was done — try again.'
}
const RUNNING: Run = { ok: false, error: 'This card is already being answered on the Mac.' }
const UNCONFIRMED: Run = {
  ok: false,
  error: 'Unconfirmed: no answer from the Mac window. Check there before you send it again.'
}

type Pressed = {
  key: string
  phone?: PhoneDecision
  /** The draft's text went to a chat: from here on it only settles. */
  handed?: true
  claimed: boolean
  claim: () => void
  answer: (run: Run) => void
}
/** Until the window is done with it, not until the phone is answered: this is the card's lock. */
const presses = new Map<string, Pressed>()

/** Custom build (hq-phone-press): runs one press in the main window and says what came of it.
 *  `key` is the card's settle key (`hqPlusSettleKey`), one press at a time. */
function pressOnDesktop(
  key: string,
  press: HqDesktopPress,
  answerWaitMs: number,
  phone?: PhoneDecision
): Promise<Run> {
  if ([...presses.values()].some((other) => other.key === key)) {
    return Promise.resolve(RUNNING)
  }
  const id = randomUUID()
  return new Promise((resolve) => {
    let timer = setTimeout(() => {
      presses.delete(id)
      resolve(NOT_TAKEN)
    }, CLAIM_WAIT_MS)
    presses.set(id, {
      key,
      phone,
      claimed: false,
      claim: () => {
        clearTimeout(timer)
        timer = setTimeout(() => resolve(UNCONFIRMED), answerWaitMs)
      },
      answer: (run) => {
        clearTimeout(timer)
        presses.delete(id)
        resolve(run)
      }
    })
    if (!sender?.('hqProjects:press', { id, key, press })) {
      presses.get(id)?.answer(NO_WINDOW)
    }
  })
}

/** The window asks before it runs a press; false when it is too late or already taken. */
export function claimHqPress(id: string): boolean {
  const pressed = presses.get(id)
  if (!pressed || pressed.claimed) {
    return false
  }
  pressed.claimed = true
  pressed.claim()
  return true
}

/** The window's word on a press it took: why it did not go through, or null. */
export function settleHqPress(id: string, error: string | null): void {
  const pressed = presses.get(id)
  if (pressed?.claimed) {
    pressed.answer(error === null ? { ok: true } : { ok: false, error })
  }
}

/** The window reloaded or died: no answer will come for what it took, so its cards are let go. */
export function dropClaimedHqPresses(): void {
  for (const pressed of presses.values()) {
    if (pressed.claimed) {
      pressed.answer(UNCONFIRMED)
    }
  }
}

/** Custom build (hq-reports): the owner's decisions on a report, for an HQ chat in the window. */
export function runHqReportDecisionsOnDesktop(
  path: string,
  text: string,
  key = `report:${path}`
): Promise<Run> {
  return pressOnDesktop(key, { kind: 'report', path, text }, CHAT_ANSWER_WAIT_MS)
}

/** Custom build (hq-plus-phone): HQ+'s «Write to HQ» on the phone, for the Ask HQ chat in the window. */
export function runHqAskOnDesktop(text: string): Run {
  return sender?.('hqProjects:askHq', { text }) ? { ok: true } : NO_WINDOW
}

export async function runHqBellActionOnDesktop(itemId: string, actionId: string): Promise<Run> {
  if (heldInboxAction(itemId)) {
    return { ok: false, error: 'Review this incoming request on your Mac.' }
  }
  // Why its own key: «To chat» decides nothing, so a decision at work must not hold it.
  const key = actionId === HQ_PLUS_TO_CHAT ? `to-chat:inbox:${itemId}` : `inbox:${itemId}`
  return pressOnDesktop(key, { kind: 'bell', itemId, actionId }, BELL_ANSWER_WAIT_MS)
}

/** Custom build (hq-phone-press): a card's own button, found by its id in the window. `phone`: what a
 *  «Send via HQ» was admitted with; it is checked again when the window gets to it. */
export async function runHqCardPressOnDesktop(
  card: string,
  act: HqDesktopCardAct,
  phone?: PhoneDecision
): Promise<Run> {
  if (card.startsWith('inbox:') && heldInboxAction(card.slice('inbox:'.length))) {
    return { ok: false, error: 'Review this incoming request on your Mac.' }
  }
  const key =
    act.act === 'send' ? draftKey(act.draftId) : act.act === 'to-chat' ? `to-chat:${card}` : card
  return pressOnDesktop(key, { kind: 'card', card, ...act }, CHAT_ANSWER_WAIT_MS, phone)
}

const draftKey = (draftId: string): string => `draft:${draftId}`

/** A phone's «Send via HQ» on this draft is still at work. */
export function isHqDraftSending(draftId: string): boolean {
  return [...presses.values()].some(({ key }) => key === draftKey(draftId))
}

/** The phone's press that is sending this draft. */
export function hqDraftSend(draftId: string): Pressed | undefined {
  return [...presses.values()].find(({ key }) => key === draftKey(draftId))
}

/** Custom build (hq-plus-reports): brings a closed native chat back, for `orca chat send`. */
export function runHqReopenChatOnDesktop(sessionId: string, worktreeId: string): Run {
  return sender?.('hqProjects:reopenChat', { sessionId, worktreeId }) ? { ok: true } : NO_WINDOW
}
