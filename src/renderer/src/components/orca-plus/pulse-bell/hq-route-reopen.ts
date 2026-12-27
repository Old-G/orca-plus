// Custom build (hq-reply-approve): a closed chat brought back, and the send repeated until it takes the turn.
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { HqHistoryOpenOutcome } from '../hq/hq-history-open'
import type { HqSendResult } from './hq-route-send'

// Why: a reopened chat takes a moment to attach its session before it can take a turn.
const REOPEN_TRIES = 15
const REOPEN_STEP_MS = 1_000

// Why lazy: reopening a chat pulls in the session-restore stack, needed only on a click.
// T6 (owner 03.12): `show: false` brings the chat back to the list without taking the owner's open chat.
export async function openHqRouteChat(
  chat: { worktreeId: string; sessionId: string },
  { show = true, quiet = false }: { show?: boolean; quiet?: boolean } = {}
): Promise<HqHistoryOpenOutcome> {
  const { openHqHistoryEntry } = await import('../hq/hq-history-open')
  return openHqHistoryEntry(
    { ...chat, tabId: structuredAgentSessionTabId(chat.sessionId) },
    { show, quiet }
  )
}

/** Brings the chat back without a word of its own; false when more waiting cannot help. */
async function reopenSilently(chat: { worktreeId: string; sessionId: string }): Promise<boolean> {
  const { tryOpenHqHistoryEntry } = await import('../hq/hq-history-open')
  const outcome = await tryOpenHqHistoryEntry(
    { ...chat, tabId: structuredAgentSessionTabId(chat.sessionId) },
    { show: false }
  )
  return outcome === 'opened' || outcome === 'unavailable'
}

/** Runs `send`; a closed chat is reopened and `send` tried again until it takes the turn. */
export async function sendWithReopen(
  chat: { worktreeId: string; sessionId: string } | null,
  send: () => Promise<HqSendResult>,
  /** T6: true only for the owner's own «Reopen» click; otherwise what the owner looks at stays. */
  {
    show = false,
    silent = false,
    available
  }: {
    show?: boolean
    /** The caller says why it did not work; the reopening itself shows nothing. */
    silent?: boolean
    available?: () => Promise<boolean>
  } = {}
): Promise<HqSendResult> {
  let result = await send()
  if (!result.ok && result.reason === 'chat-closed' && chat) {
    if (available && !(await available())) {
      return { ok: false, reason: 'gone' }
    }
    if (!silent) {
      const opened = await openHqRouteChat(chat, { show })
      if (opened === 'gone' || opened === 'host-cannot-open') {
        return { ...result, cannotOpen: opened }
      }
    } else if (!(await reopenSilently(chat))) {
      return result
    }
    for (let tries = 0; tries < REOPEN_TRIES && !result.ok; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, REOPEN_STEP_MS))
      if (available && !(await available())) {
        return { ok: false, reason: 'gone' }
      }
      result = await send()
      if (!result.ok && result.reason !== 'chat-closed') {
        break
      }
    }
  }
  return result
}
