// Custom build (hq-plus-chats-by-project): a chat's state from its facts, for the row and for the phone's board.
import { translate } from '@/i18n/i18n'
import { AGENT_STATUS_ASSISTANT_MESSAGE_MAX_LENGTH } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { hqClosingVerdict } from '../../../../../shared/hq-closing-line'
import { turnNeedsOwner } from '../../../../../shared/notifications/owner-attention-rule'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqPlusChatIsIdle, hqPlusChatShowsLastWords, hqPlusChatWaitingLabel } from './hq-plus-chats'

export type HqPlusChatChip = {
  label: string
  tone: string
  /** Custom build (hq-plus-draft-status): under «draft», what the chat is really doing. */
  was?: string
}

const waitsOnYou = (): HqPlusChatChip => ({
  label: translate('auto.hqPlus.side.waiting', 'waits on you'),
  tone: 'move'
})

function chipOf(item: HqChatItem, now: number): HqPlusChatChip | null {
  switch (item.group) {
    case 'needs':
      return waitsOnYou()
    case 'working':
      return { label: translate('auto.hqPlus.side.working', 'working'), tone: 'working' }
    case 'done':
      return { label: translate('auto.hqPlus.side.done', 'done'), tone: 'done' }
    case 'quiet':
      // Why: a chat opened a moment ago has no turn yet; it is starting, not idle.
      return hqPlusChatIsIdle(item, now)
        ? null
        : { label: translate('auto.hqPlus.side.starting', 'starting'), tone: 'working' }
  }
}

/** Why: a native chat's card holds a cut preview, which cannot prove its last line; a terminal's is whole
 *  below the cap. */
function wholeCardReply(item: HqChatItem): string | null {
  const said = item.kind === 'terminal' ? item.card.lastAgentMessage : null
  return said && said.length < AGENT_STATUS_ASSISTANT_MESSAGE_MAX_LENGTH ? said : null
}

// Why: rows render and the phone's board is published far more often than an answer changes.
const verdicts = new Map<string, ReturnType<typeof hqClosingVerdict>>()
const VERDICTS_KEPT = 200

function verdictOf(answer: string): ReturnType<typeof hqClosingVerdict> {
  let verdict = verdicts.get(answer)
  if (!verdict) {
    verdict = hqClosingVerdict(answer)
    if (verdicts.size >= VERDICTS_KEPT) {
      verdicts.clear()
    }
    verdicts.set(answer, verdict)
  }
  return verdict
}

/** Custom build (hq-plus-asks-owner, owner 31.12): a finished chat, read or not, whose newest answer asks the
 *  owner something, by the rule that rings for it. */
function asksOwner(
  item: HqChatItem,
  reply: string | null,
  ownerNames: readonly string[] | undefined
): boolean {
  // A card's verdict marks a turn that was stopped or failed: the newest answer is an older turn's.
  if ((item.group !== 'done' && !hqPlusChatShowsLastWords(item)) || item.card?.verdict) {
    return false
  }
  // Why not ownerOpened: with it, «can be closed» would count as a question.
  return turnNeedsOwner(reply ?? wholeCardReply(item) ?? undefined, {
    ownerNames: ownerNames ?? [],
    ownerOpened: false
  })
}

/** Custom build (hq-plus-chat-verdict, owner 27.12): what a finished chat's last line says about closing it. */
function verdictChip(item: HqChatItem, reply: string | null): HqPlusChatChip | null {
  const answer = reply ?? wholeCardReply(item)
  // A card's verdict marks a turn that was stopped or failed: the newest answer is an older turn's.
  if (!answer?.trim() || item.card?.verdict || !hqPlusChatShowsLastWords(item)) {
    return null
  }
  switch (verdictOf(answer)) {
    case 'canClose':
      return { label: translate('auto.hqPlus.side.canClose', 'can close'), tone: 'done' }
    case 'none':
      return { label: translate('auto.hqPlus.side.noVerdict', 'no verdict'), tone: 'bg' }
    case 'held':
      return null
  }
}

export type HqPlusChatState = {
  chip: HqPlusChatChip | null
  /** What the chat waits for, from its last words; null when it does not say. */
  waitingFor: string | null
  /** Its newest answer asks the owner something. */
  asksOwner: boolean
  /** A working or starting chat pulses. */
  live: boolean
}

export function hqPlusChatState(
  item: HqChatItem,
  now: number,
  reply: string | null,
  /** Extra names the owner is called by in «keep open» lines. */
  ownerNames?: readonly string[]
): HqPlusChatState {
  // Custom build (hq-plus-waiting-after-read): unread, it stays «done» until the owner opens it.
  const waitingFor = hqPlusChatWaitingLabel(item, reply ?? item.card?.lastAgentMessage)
  const asks = asksOwner(item, reply, ownerNames)
  return {
    chip: asks
      ? waitsOnYou()
      : waitingFor
        ? { label: translate('auto.hqPlus.side.waitingFor', 'waiting'), tone: 'waits' }
        : (chipOf(item, now) ?? verdictChip(item, reply)),
    waitingFor,
    asksOwner: asks,
    live: item.group === 'working' || (item.group === 'quiet' && !hqPlusChatIsIdle(item, now))
  }
}
