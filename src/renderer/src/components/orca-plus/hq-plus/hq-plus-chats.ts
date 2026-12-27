// Custom build (hq-plus-ui): HQ+'s chats are the same live list the classic HQ shows — every open
// agent chat and terminal, so one started a second ago is there — not only the ones the journal knows.
import { KEEP_OPEN_ANY } from '../../../../../shared/hq-closing-words'
import type { HqPlusLiveChat } from '../../../../../shared/hq-plus-fold'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqChatSessionId } from '../hq/hq-chat-cleanup'

// Why: a chat opened a moment ago has no turn yet, so the board calls it quiet; it is the newest work.
const JUST_OPENED_MS = 30 * 60_000

/** The listed chat a native session runs in; null while its tab is closed or not there yet. */
export function hqPlusChatOfSession(
  items: readonly HqChatItem[],
  sessionId: string | null
): HqChatItem | null {
  if (!sessionId) {
    return null
  }
  const matches = items.filter(
    (item) =>
      item.kind === 'chat' && (item.tab.entityId || hqChatSessionId(item.tab.id)) === sessionId
  )
  return matches.length === 1 ? matches[0] : null
}

/** Custom build (hq-plus-ui-v3): finished, read and not just opened — folded under «Idle» on the left. */
export function hqPlusChatIsIdle(item: HqChatItem, now: number): boolean {
  return item.group === 'quiet' && !(item.card === null && now - item.sortAt < JUST_OPENED_MS)
}

/**
 * Custom build (hq-plus-ui-v5): when a chat last started working or finished, so its feed card moves
 * to the bottom before the journal writes the turn. Null for a read, quiet chat.
 */
function hqPlusChatActiveAt(item: HqChatItem): number | null {
  if (!item.card || item.group === 'quiet') {
    return null
  }
  return Math.max(item.card.stateChangedAt, item.card.finishedAt ?? 0) || null
}

/**
 * Custom build (hq-plus-ui-v3): the open chats the feed shows before the journal knows them — today's,
 * and older ones only while they work or wait on the owner. `place` gives a project's room.
 */
export function hqPlusLiveChats(
  items: readonly HqChatItem[],
  since: number,
  place: (project: string) => string
): HqPlusLiveChat[] {
  return items.flatMap((item) => {
    if (item.kind !== 'chat') {
      return []
    }
    const sessionId = item.tab.entityId || hqChatSessionId(item.tab.id)
    const at = item.tab.createdAt
    const activeAt = hqPlusChatActiveAt(item)
    if (
      !sessionId ||
      (at < since && item.group !== 'working' && item.group !== 'needs' && (activeAt ?? 0) < since)
    ) {
      return []
    }
    return [
      {
        sessionId,
        project: item.projectName,
        room: place(item.projectName),
        title: item.tab.label || item.projectName,
        at,
        activeAt
      }
    ]
  })
}

/** Custom build (hq-plus-close-terminal): the other agents a terminal's × would close with it —
 *  split panes of one terminal tab share it. */
export function hqPlusTerminalTabMates(items: readonly HqChatItem[], item: HqChatItem): number {
  if (item.kind !== 'terminal') {
    return 0
  }
  return items.filter(
    (other) =>
      other.kind === 'terminal' &&
      other.key !== item.key &&
      other.card.worktreeId === item.card.worktreeId &&
      other.card.tabId === item.card.tabId
  ).length
}

/**
 * Custom build (hq-plus-chat-waiting, owner 02.11): what a chat said it waits for at the end of its last
 * turn — «Не закрывай: жду ответа от Ann» — so its row says «waiting» and the owner keeps it open to
 * bring the answer back. Null when its last words do not ask to stay open.
 */
export function hqPlusChatWaitingFor(text: string | null | undefined): string | null {
  const lines = (text ?? '')
    .split('\n')
    .map((line) => line.replace(/[*_`]/g, '').trim())
    .filter(Boolean)
  const said = lines
    .slice(-3)
    .toReversed()
    .find((line) => KEEP_OPEN_ANY.test(line))
  if (!said) {
    return null
  }
  const what = said
    .slice((said.search(KEEP_OPEN_ANY) ?? 0) + (KEEP_OPEN_ANY.exec(said)?.[0].length ?? 0))
    .replace(/^\s*[:,—–-]\s*/, '')
    .replace(/[.!]\s*$/, '')
    .trim()
  return what || 'waiting'
}

/**
 * Custom build (hq-plus-waiting-after-read, owner 02.11): a finished chat the owner has not opened yet
 * says «done» whatever its last words are; they name its state once he has read it — opened in HQ+, or
 * on screen in a focused Orca window, which is what marks a chat read.
 */
export function hqPlusChatShowsLastWords(item: HqChatItem): boolean {
  return item.group === 'quiet'
}

export function hqPlusChatWaitingLabel(
  item: HqChatItem,
  text: string | null | undefined
): string | null {
  return hqPlusChatShowsLastWords(item) ? hqPlusChatWaitingFor(text) : null
}
