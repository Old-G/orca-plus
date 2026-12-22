// Custom build (board-lead-full-text): the Mac's way to read an opened lead row from its chat.
import { chatSessionRuntime } from '@/components/native-chat/session/status/use-lead-summary'
import { readStructuredAgentSessionItem } from '@/runtime/native-chat/journal/structured-agent-session-journal-reads'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { AgentSessionHistoryResult } from '../../../../../shared/agent-session/agent-session-wire'
import { HqBoardOpenRows, type HqBoardChatReader } from '../../../../../shared/hq-board-full-text'

export const hqPlusOpenLeadRows = new HqBoardOpenRows()

export function hqPlusChatReader(sessionId: string): HqBoardChatReader {
  return {
    item: (itemId) =>
      readStructuredAgentSessionItem(chatSessionRuntime(sessionId), sessionId, itemId),
    page: async (cursor, limit) =>
      (
        await callStructuredAgentSession<AgentSessionHistoryResult>(
          chatSessionRuntime(sessionId),
          'agentSession.history',
          {
            sessionId,
            limit,
            ...(cursor ? { direction: 'before', cursor } : { direction: 'tail' })
          }
        )
      ).page
  }
}
