// Custom build (board-on-phone): the chats' whole answers and summaries, for the published board.
import {
  chatSessionRuntime,
  leadSummaryOf
} from '@/components/native-chat/session/status/use-lead-summary'
import { readStructuredAgentSessionItem } from '@/runtime/native-chat/journal/structured-agent-session-journal-reads'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { AgentSessionHistoryResult } from '../../../../../shared/agent-session/agent-session-wire'
import type { LeadSummary } from '../../../../../shared/agent-session/requests/lead-summary-pin'
import { HQ_BOARD_BEAT_MS } from '../../../../../shared/hq-board-wire'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqPlusLastAssistantText } from './use-hq-plus-last-reply'

const READ_GAP_MS = 30_000
const TAIL_ITEMS = 40
const REPLY_READS_AT_ONCE = 4

/** Each chat's whole newest answer and each lead's whole summary, reread only when they move. */
export class ChatTexts {
  private readonly replies = new Map<string, { at: number; readAt: number; text: string | null }>()
  private readonly summaries = new Map<string, { itemId: string; text: string }>()

  reply(sessionId: string | null): string | null {
    return (sessionId && this.replies.get(sessionId)?.text) || null
  }

  summary(sessionId: string | null): LeadSummary | undefined {
    const summary = sessionId ? leadSummaryOf(sessionId) : undefined
    const whole = sessionId ? this.summaries.get(sessionId) : undefined
    return summary && whole?.itemId === summary.itemId ? { ...summary, text: whole.text } : summary
  }

  async refresh(items: readonly HqChatItem[]): Promise<void> {
    const now = Date.now()
    const sessions = new Map<string, HqChatItem>()
    for (const item of items) {
      const sessionId = chatSession(item)
      if (sessionId) {
        sessions.set(sessionId, item)
      }
    }
    for (const kept of [this.replies, this.summaries]) {
      for (const sessionId of kept.keys()) {
        if (!sessions.has(sessionId)) {
          kept.delete(sessionId)
        }
      }
    }
    const due = [...sessions].filter(([sessionId, item]) => {
      const held = this.replies.get(sessionId)
      return (
        !held ||
        (held.at !== item.sortAt &&
          (item.group !== 'working' || now - held.readAt >= READ_GAP_MS)) ||
        (held.text === null && now - held.readAt >= HQ_BOARD_BEAT_MS)
      )
    })
    for (let at = 0; at < due.length; at += REPLY_READS_AT_ONCE) {
      await Promise.all(
        due.slice(at, at + REPLY_READS_AT_ONCE).map(async ([sessionId, item]) => {
          const text = await callStructuredAgentSession<AgentSessionHistoryResult>(
            chatSessionRuntime(sessionId),
            'agentSession.history',
            { sessionId, direction: 'tail', limit: TAIL_ITEMS }
          ).then(
            // Why the held one: busy subagents can fill the whole tail.
            (result) =>
              hqPlusLastAssistantText(result.page.items) ??
              this.replies.get(sessionId)?.text ??
              null,
            () => null
          )
          this.replies.set(sessionId, { at: item.sortAt, readAt: now, text })
        })
      )
    }
    for (const sessionId of sessions.keys()) {
      const itemId = leadSummaryOf(sessionId)?.itemId
      if (itemId && this.summaries.get(sessionId)?.itemId !== itemId) {
        const text = await readStructuredAgentSessionItem(
          chatSessionRuntime(sessionId),
          sessionId,
          itemId
        ).then(
          (item) => hqPlusLastAssistantText([item]),
          () => null
        )
        if (text) {
          this.summaries.set(sessionId, { itemId, text })
        }
      }
    }
  }
}

export const chatSession = (item: HqChatItem): string | null =>
  item.kind === 'chat' && item.tab.contentType === 'agent-session'
    ? item.tab.entityId || null
    : null
