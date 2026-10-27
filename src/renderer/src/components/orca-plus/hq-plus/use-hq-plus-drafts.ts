// Custom build (hq-plus-drafts): chats the owner wrote in and left unsent on purpose — waiting for
// more to add before sending — listed above the others so none is forgotten.
import { useMemo, useSyncExternalStore } from 'react'
import {
  listNativeChatComposerDrafts,
  subscribeToNativeChatComposerDrafts
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  nativeChatDraftScopeTabId,
  structuredAgentSessionIdOfDraftScope
} from '@/store/native-chat/drafts/native-chat-draft-scope'
import { hqChatTabId, type HqChatItem } from '../hq/hq-chat-list'
import { hqPlusChatOfSession } from './hq-plus-chats'
import {
  listHqPlusTerminalDrafts,
  subscribeToHqPlusTerminalDrafts
} from './hq-plus-terminal-drafts'

export type HqPlusDraftChat = { item: HqChatItem; text: string; savedAt: number }

/** Custom build (hq-plus-draft-status): the composer reports every keystroke, so HQ+ redraws its
 *  drafts once typing pauses — a send or an erase still shows within this moment. */
export const HQ_PLUS_DRAFTS_SETTLE_MS = 250

let version = 0
const subscribe = (listener: () => void): (() => void) => {
  let timer: ReturnType<typeof setTimeout> | null = null
  const changed = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
    }
    timer = setTimeout(() => {
      timer = null
      version += 1
      listener()
    }, HQ_PLUS_DRAFTS_SETTLE_MS)
  }
  const offChat = subscribeToNativeChatComposerDrafts(changed)
  // Custom build (hq-plus-terminal-drafts): words left in a terminal agent's own input box count too.
  const offTerminal = subscribeToHqPlusTerminalDrafts(changed)
  return () => {
    if (timer !== null) {
      clearTimeout(timer)
    }
    offChat()
    offTerminal()
  }
}

/** Custom build (hq-plus-draft-status): the unsent words of every chat conversation by its session id —
 *  a chat whose tab is closed keeps its draft, saved with the conversation. */
export function hqPlusSessionDrafts(): Map<string, string> {
  const bySession = new Map<string, string>()
  for (const draft of listNativeChatComposerDrafts()) {
    const sessionId = structuredAgentSessionIdOfDraftScope(draft.scopeKey)
    if (sessionId && !bySession.has(sessionId)) {
      bySession.set(sessionId, draft.text)
    }
  }
  return bySession
}

export function useHqPlusSessionDrafts(): Map<string, string> {
  const seen = useSyncExternalStore(subscribe, () => version)
  return useMemo(() => {
    void seen
    return hqPlusSessionDrafts()
  }, [seen])
}

/** The chat of the terminal pane a draft was typed in: that pane's own agent first, since split panes
 *  share a tab; else the chat holding the pane's terminal tab. */
export function hqPlusTerminalDraftChat(
  items: readonly HqChatItem[],
  paneKey: string
): HqChatItem | null {
  const tabId = paneKey.split(':')[0]
  return (
    items.find((entry) => entry.kind === 'terminal' && entry.key === paneKey) ??
    // A terminal pane names its terminal tab, which the chat list holds as the Orca tab's entity.
    items.find((entry) =>
      entry.kind === 'chat' ? entry.tab.entityId === tabId : hqChatTabId(entry) === tabId
    ) ??
    null
  )
}

/** The open chats holding an unsent draft, the newest draft first. */
export function useHqPlusDraftChats(items: readonly HqChatItem[]): HqPlusDraftChat[] {
  const seen = useSyncExternalStore(subscribe, () => version)
  return useMemo(() => {
    void seen
    const listed: HqPlusDraftChat[] = []
    const used = new Set<string>()
    for (const draft of listNativeChatComposerDrafts()) {
      const sessionId = structuredAgentSessionIdOfDraftScope(draft.scopeKey)
      const tabId = sessionId ? null : nativeChatDraftScopeTabId(draft.scopeKey)
      const item = sessionId
        ? hqPlusChatOfSession(items, sessionId)
        : (items.find((entry) => entry.kind === 'chat' && entry.tab.id === tabId) ?? null)
      if (item && !used.has(item.key)) {
        used.add(item.key)
        listed.push({ item, text: draft.text, savedAt: draft.savedAt })
      }
    }
    for (const draft of listHqPlusTerminalDrafts()) {
      const item = hqPlusTerminalDraftChat(items, draft.paneKey)
      if (item && !used.has(item.key)) {
        used.add(item.key)
        listed.push({ item, text: draft.text, savedAt: draft.savedAt })
      }
    }
    return listed.sort((a, b) => b.savedAt - a.savedAt)
  }, [items, seen])
}
