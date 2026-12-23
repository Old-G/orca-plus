// Custom build (hq-plus-ui-v5): a chat card opened in HQ+ shows the agent's whole latest reply, read
// from the chat's own transcript (what its pane shows), not the journal's summary.
import { useEffect, useState } from 'react'
import type { AgentSessionHistoryResult } from '../../../../../shared/agent-session/agent-session-wire'
import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { readStructuredAgentSessionItem } from '@/runtime/native-chat/journal/structured-agent-session-journal-reads'
import {
  chatSessionRuntime,
  useLeadSummary
} from '@/components/native-chat/session/status/use-lead-summary'
import type { LeadSummary } from '../../../../../shared/agent-session/requests/lead-summary-pin'

const TAIL_ITEMS = 40

/** The text of the chat's own newest message among transcript items, never a subagent's; null when there
 *  is none. */
export function hqPlusLastAssistantText(items: readonly unknown[]): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = Object(items[index])
    const body: unknown = Reflect.get(item, 'body')
    if (
      !isRootAgentJournalItem(item) ||
      !body ||
      typeof body !== 'object' ||
      Reflect.get(body, 'kind') !== 'message' ||
      Reflect.get(body, 'role') !== 'assistant'
    ) {
      continue
    }
    const blocks: unknown = Reflect.get(body, 'blocks')
    const text = (Array.isArray(blocks) ? blocks : [])
      .flatMap((block: unknown) =>
        block &&
        typeof block === 'object' &&
        Reflect.get(block, 'type') === 'text' &&
        typeof Reflect.get(block, 'text') === 'string'
          ? [String(Reflect.get(block, 'text'))]
          : []
      )
      .join('\n\n')
      .trim()
    if (text) {
      return text
    }
  }
  return null
}

/** While `open`, the chat's latest reply; null until read or when the transcript is out of reach. */
export function useHqPlusLastReply(
  sessionId: string | null,
  open: boolean,
  /** Changes when there is something new to read. */
  version: number | string
): string | null {
  const [reply, setReply] = useState<{ key: string; text: string | null } | null>(null)
  const key = `${sessionId ?? ''}|${version}`
  useEffect(() => {
    if (!open || !sessionId) {
      return
    }
    let live = true
    void callStructuredAgentSession<AgentSessionHistoryResult>(
      chatSessionRuntime(sessionId),
      'agentSession.history',
      {
        sessionId,
        direction: 'tail',
        limit: TAIL_ITEMS
      }
    )
      .then((result) => {
        if (live) {
          setReply({ key, text: hqPlusLastAssistantText(result.page.items) })
        }
      })
      .catch(() => {
        if (live) {
          setReply({ key, text: null })
        }
      })
    return () => {
      live = false
    }
  }, [open, sessionId, key])
  return reply?.key === key ? reply.text : null
}

/** Custom build (lead-summary-pin): a lead's summary for its card, whole once read from the chat. */
export function useHqPlusLeadSummary(sessionId: string | null): LeadSummary | undefined {
  const summary = useLeadSummary(sessionId)
  const itemId = summary?.itemId ?? null
  const [whole, setWhole] = useState<{ itemId: string; text: string } | null>(null)
  useEffect(() => {
    if (!sessionId || !itemId) {
      return
    }
    let live = true
    void readStructuredAgentSessionItem(chatSessionRuntime(sessionId), sessionId, itemId)
      .then((item) => {
        const text = hqPlusLastAssistantText([item])
        if (live && text) {
          setWhole({ itemId, text })
        }
      })
      // The preview stays.
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [sessionId, itemId])
  return summary && whole?.itemId === summary.itemId ? { ...summary, text: whole.text } : summary
}
