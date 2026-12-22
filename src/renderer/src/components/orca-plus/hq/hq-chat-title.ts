// Custom build (hq-chats): the name a chat shows in HQ, for its rows and for the phone's copy of them.
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import { resolveAgentSessionTabTitle } from '../../tab-bar/model/tab-bar-item-model'
import type { HqChatItem } from './hq-chat-list'

export function hqChatTitle(
  item: HqChatItem,
  /** The host's saved name for the chat; null while unnamed. */
  conversationName: string | null,
  generatedTitlesEnabled: boolean
): string {
  return item.kind === 'chat'
    ? resolveAgentSessionTabTitle(item.tab, conversationName, generatedTitlesEnabled)
    : (item.card.conversationName ?? formatAgentTypeLabel(item.agentType))
}
