// Custom build (hq-plus-chats-by-project): a chat's state from its facts, for the row and for the phone's board.
import { translate } from '@/i18n/i18n'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqPlusChatIsIdle, hqPlusChatWaitingLabel } from './hq-plus-chats'

export type HqPlusChatChip = {
  label: string
  tone: string
  /** Custom build (hq-plus-draft-status): under «draft», what the chat is really doing. */
  was?: string
}

function chipOf(item: HqChatItem, now: number): HqPlusChatChip | null {
  switch (item.group) {
    case 'needs':
      return { label: translate('auto.hqPlus.side.waiting', 'waits on you'), tone: 'move' }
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

export type HqPlusChatState = {
  chip: HqPlusChatChip | null
  /** What the chat waits for, from its last words; null when it does not say. */
  waitingFor: string | null
  /** A working or starting chat pulses. */
  live: boolean
}

export function hqPlusChatState(
  item: HqChatItem,
  now: number,
  reply: string | null
): HqPlusChatState {
  // Custom build (hq-plus-waiting-after-read): unread, it stays «done» until the owner opens it.
  const waitingFor = hqPlusChatWaitingLabel(item, reply ?? item.card?.lastAgentMessage)
  return {
    chip: waitingFor
      ? { label: translate('auto.hqPlus.side.waitingFor', 'waiting'), tone: 'waits' }
      : chipOf(item, now),
    waitingFor,
    live: item.group === 'working' || (item.group === 'quiet' && !hqPlusChatIsIdle(item, now))
  }
}
