// Custom build (feed-subagents): the subagents of the open chats for the Headquarters rows.
import { useEffect, useRef } from 'react'
import { useAppStore } from '@/store'
import {
  openNativeChatSubagent,
  useNativeChatOpenSubagent
} from '@/lib/agent-session/navigation/native-chat-open-subagent'
import type { DashboardCardSubagent } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import type { HeadquartersSubagent } from '../../../../../shared/hq-plus-views/HeadquartersSubagents'
import type { HqChatItem } from '../hq/hq-chat-list'
import { onHqTabRequested } from '../hq/hq-view'

function stateOf({ dotState, failed }: DashboardCardSubagent): HeadquartersSubagent['state'] {
  if (dotState === 'working') {
    return 'going'
  }
  if (dotState === 'done') {
    return 'done'
  }
  // A failed one is folded into `blocked`, but asks nobody for anything.
  return dotState === 'idle' || failed ? 'quiet' : 'needs'
}

/** The sidebar's row of a subagent: it alone knows the start and the agent's own id. */
function rowOf(item: HqChatItem, id: string) {
  return useAppStore
    .getState()
    .agentStatusByPaneKey.projection.list(item.worktreeId)
    .find((row) => row.paneKey === id)
}

export function headquartersSubagents(
  chats: readonly HqChatItem[]
): Map<string, HeadquartersSubagent[]> {
  const bySession = new Map<string, HeadquartersSubagent[]>()
  for (const chat of chats) {
    if (chat.kind !== 'chat' || !chat.card?.subagents?.length) {
      continue
    }
    const session = chat.tab.entityId
    bySession.set(
      session,
      chat.card.subagents.map((subagent) => ({
        id: subagent.id,
        session,
        name: subagent.name,
        state: stateOf(subagent),
        startedAt: rowOf(chat, subagent.id)?.startedAt || undefined
      }))
    )
  }
  return bySession
}

/**
 * Opens a subagent inside its chat, and `uncover` shows the chat itself again. The subagent covers the chat, so
 * the chat counts as seen only when the subagent is closed; one that has just ended leaves the chat on screen.
 */
export function useHeadquartersSubagents(
  shown: HqChatItem | null | undefined,
  show: (chat: HqChatItem) => void,
  seen: (chat: HqChatItem) => void
): { press: (chat: HqChatItem, id: string) => void; uncover: (chat: HqChatItem | null) => void } {
  const covered = useRef(new Set<string>()).current
  const shownKey = shown?.key
  const paneKey = shown?.card?.paneKey ?? ''
  const open = useNativeChatOpenSubagent(paneKey)
  useEffect(() => {
    if (shown && !open && covered.delete(shown.key)) {
      seen(shown)
    }
  }, [covered, shown, open, seen])
  // Why: whoever opens the chat next (its row, the picker, the bell) marks it seen, so it must not come back
  // covered. Only a subagent opened from here is closed; the reader's own stays, as in any chat.
  useEffect(() => {
    if (!shownKey || !paneKey) {
      return
    }
    const close = () => {
      if (covered.delete(shownKey)) {
        openNativeChatSubagent(paneKey, null)
      }
    }
    const stop = onHqTabRequested(close)
    return () => {
      stop()
      close()
    }
  }, [covered, shownKey, paneKey])
  const uncover = (chat: HqChatItem | null) => {
    if (chat?.card) {
      covered.delete(chat.key)
      openNativeChatSubagent(chat.card.paneKey, null)
    }
  }
  return {
    uncover,
    press: (chat, id) => {
      const agentId = rowOf(chat, id)?.childRow?.providerId
      show(chat)
      if (chat.card && agentId) {
        covered.add(chat.key)
        openNativeChatSubagent(chat.card.paneKey, agentId)
      } else {
        uncover(chat)
        seen(chat)
      }
    }
  }
}
