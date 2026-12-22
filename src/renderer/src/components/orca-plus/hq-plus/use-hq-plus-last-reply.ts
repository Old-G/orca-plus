// Custom build (hq-plus-ui-v5): a chat card opened in HQ+ shows the agent's whole latest reply, read
// from the chat's own transcript (what its pane shows), not the journal's summary.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { LeadSummary } from '../../../../../shared/agent-session/requests/lead-summary-pin'
import { readStructuredAgentSessionItem } from '@/runtime/native-chat/journal/structured-agent-session-journal-reads'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { AgentSessionHistoryResult } from '../../../../../shared/agent-session/agent-session-wire'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { structuredAgentSessionTargetForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const TAIL_ITEMS = 40

/** The text of the newest assistant message among transcript items; null when there is none. */
export function hqPlusLastAssistantText(items: readonly unknown[]): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const body: unknown = Reflect.get(Object(items[index]), 'body')
    if (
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

/** The runtime serving the chat's tab — a remote host's chat is read there; local once the tab is gone. */
function hqPlusSessionRuntime(sessionId: string): RuntimeClientTarget {
  const state = useAppStore.getState()
  const tab = Object.values(state.unifiedTabsByWorktree)
    .flat()
    .find(
      (candidate) => candidate.contentType === 'agent-session' && candidate.entityId === sessionId
    )
  return (tab ? structuredAgentSessionTargetForTab(state, tab) : null) ?? { kind: 'local' }
}

const NO_SUBSCRIPTION = (): void => {}

/** Custom build (lead-summary-pin): the answer a lead's cards keep, while its newest adds nothing. */
function useLeadSummary(sessionId: string | null): LeadSummary | undefined {
  const subscribe = useCallback(
    (listener: () => void) =>
      sessionId
        ? getStructuredAgentSessionStatusFeed(hqPlusSessionRuntime(sessionId)).subscribeSession(
            sessionId,
            listener
          )
        : NO_SUBSCRIPTION,
    [sessionId]
  )
  return useSyncExternalStore(subscribe, () =>
    sessionId
      ? getStructuredAgentSessionStatusFeed(hqPlusSessionRuntime(sessionId))
          .getSnapshot()
          .get(sessionId)?.leadSummary
      : undefined
  )
}

/** Custom build (lead-summary-pin): a folded card's text, the kept summary when `body` is the newer
 *  answer it was kept over. */
export function useHqPlusCardText(sessionId: string | null, body: string): string {
  const leadSummary = useLeadSummary(sessionId)
  if (!leadSummary || !sessionId) {
    return body
  }
  const newest = getStructuredAgentSessionStatusFeed(hqPlusSessionRuntime(sessionId))
    .getSnapshot()
    .get(sessionId)?.lastAssistantMessage
  const start = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 80)
  return newest && start(newest) === start(body) ? leadSummary.text : body
}

async function readLastReply(sessionId: string, summaryItemId: string | null) {
  const runtime = hqPlusSessionRuntime(sessionId)
  if (summaryItemId) {
    const item = await readStructuredAgentSessionItem(runtime, sessionId, summaryItemId)
    const text = hqPlusLastAssistantText([item])
    if (text) {
      return text
    }
  }
  const result = await callStructuredAgentSession<AgentSessionHistoryResult>(
    runtime,
    'agentSession.history',
    { sessionId, direction: 'tail', limit: TAIL_ITEMS }
  )
  return hqPlusLastAssistantText(result.page.items)
}

/** While `open`, the chat's latest reply; null until read or when the transcript is out of reach. */
export function useHqPlusLastReply(
  sessionId: string | null,
  open: boolean,
  at: number
): string | null {
  const [reply, setReply] = useState<{ key: string; text: string | null } | null>(null)
  const summaryItemId = useLeadSummary(sessionId)?.itemId ?? null
  const key = `${sessionId ?? ''}|${at}|${summaryItemId ?? ''}`
  useEffect(() => {
    if (!open || !sessionId) {
      return
    }
    let live = true
    void readLastReply(sessionId, summaryItemId)
      .then((text) => {
        if (live) {
          setReply({ key, text })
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
  }, [open, sessionId, summaryItemId, key])
  return reply?.key === key ? reply.text : null
}
