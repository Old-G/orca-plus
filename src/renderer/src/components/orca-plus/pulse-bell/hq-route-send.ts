import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
// Custom build (hq-slack-intake, hq-reply-approve): hands a prompt to the chosen chat — an open chat
// through its composer (a closed one is brought back first), or a new chat of the chosen project.
import type { HqIntakeSelection } from '../../../../../shared/hq-slack-intake'
import { toast, type ExternalToast } from 'sonner'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { HqRouteChat } from './hq-route-targets'
import { hqChatKey } from '../hq/hq-chat-list'
import { revealBoardApproval } from '../hq-plus/hq-plus-layout'
import { openHqScreen } from '../hq/hq-view'
import { openHqChat } from '../hq/hq-chat-open'
import { hqChatTitle, intakeFailure, NOT_SENT, untilTaken, type Sent } from './hq-route-delivery'

// Why: a reopened chat takes a moment to attach its session before it can take a turn.
const REOPEN_TRIES = 15
const REOPEN_STEP_MS = 1_000

export type HqRouteTarget =
  | { kind: 'chat'; chat: Pick<HqRouteChat, 'sessionId' | 'worktreeId' | 'title'> }
  | { kind: 'new'; worktreeId: string; name: string }

export type HqSendResult =
  | { ok: true; deliveredTo?: string }
  | {
      ok: false
      reason: 'gone' | 'no-chat' | 'chat-closed'
      intakeStatus?: 'pending' | 'rejected' | 'routed'
      canCheck?: true
      waitingFor?: string
    }

export function suggestBoardReview() {
  toast.error(translate('auto.hqIncoming.open', 'Review in Board → Approve'), {
    action: {
      label: translate('auto.hqRoute.open', 'Open'),
      onClick: () => {
        revealBoardApproval()
        openHqScreen()
      }
    }
  })
}

// Why lazy: reopening a chat pulls in the session-restore stack, needed only on a click.
// T6 (owner 03.12): `show: false` brings the chat back to the list without taking the owner's open chat.
export async function openHqRouteChat(
  chat: { worktreeId: string; sessionId: string },
  { show = true, quiet = false }: { show?: boolean; quiet?: boolean } = {}
): Promise<void> {
  const { openHqHistoryEntry } = await import('../hq/hq-history-open')
  await openHqHistoryEntry(
    { ...chat, tabId: structuredAgentSessionTabId(chat.sessionId) },
    { show, quiet }
  )
}

function isHqRouteChatListed(chat: { worktreeId: string; sessionId: string }): boolean {
  const tabId = structuredAgentSessionTabId(chat.sessionId)
  return Boolean(
    useAppStore.getState().unifiedTabsByWorktree[chat.worktreeId]?.some((tab) => tab.id === tabId)
  )
}

/** Runs `send`; a closed chat is reopened and `send` tried again until it takes the turn. */
export async function sendWithReopen(
  chat: { worktreeId: string; sessionId: string } | null,
  send: () => Promise<HqSendResult>,
  /** T6: true only for the owner's own «Reopen» click; otherwise what the owner looks at stays. */
  { show = false, available }: { show?: boolean; available?: () => Promise<boolean> } = {}
): Promise<HqSendResult> {
  let result = await send()
  if (!result.ok && result.reason === 'chat-closed' && chat) {
    if (available && !(await available())) {
      return { ok: false, reason: 'gone' }
    }
    await openHqRouteChat(chat, { show })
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

const delivering = new Set<string>()

/**
 * True once the prompt reached the chat; says so either way. `sessionId` is the chat that took it —
 * for a new chat the one just started (T6: the router's log and the Activity line name the real chat,
 * not «new»); null when it is not known yet.
 */
export async function sendHqRoutePromptTo(
  target: HqRouteTarget,
  prompt: string,
  chosen?: HqIntakeSelection,
  available?: () => Promise<boolean>,
  say?: (reason: string) => void
): Promise<Sent> {
  if (!chosen) {
    return deliver(target, prompt, chosen, available, say)
  }
  // Why: the card is open in more than one place; the send already under way closes it.
  if (delivering.has(chosen.id)) {
    return NOT_SENT
  }
  delivering.add(chosen.id)
  try {
    return await deliver(target, prompt, chosen, available, say)
  } finally {
    delivering.delete(chosen.id)
  }
}

async function deliver(
  target: HqRouteTarget,
  prompt: string,
  chosen?: HqIntakeSelection,
  available?: () => Promise<boolean>,
  say?: (reason: string) => void
): Promise<Sent> {
  let waited = false
  const failed = (reason: string, options?: ExternalToast): void => {
    toast.error(reason, options)
    say?.(reason)
  }
  const refused = () => {
    if (waited) {
      const reason = translate(
        'auto.hqRoute.changedWhileDelivering',
        'The card changed while the message was being delivered. Check it in Board.'
      )
      toast.info(reason)
      say?.(reason)
      return NOT_SENT
    }
    if (available) {
      suggestBoardReview()
      say?.(translate('auto.hqIncoming.open', 'Review in Board → Approve'))
      return { sent: false, sessionId: null }
    }
    failed(
      translate(
        'auto.hqRoute.cardGone',
        'This card is already handled or has changed. Open it again in Board to send.'
      )
    )
    return { sent: false, sessionId: null }
  }
  if (target.kind === 'new') {
    if (available && window.api.pulseBell.incomingReview && !chosen) {
      return refused()
    }
    if (chosen) {
      const asked = await untilTaken(
        target.name,
        async (check) =>
          window.api.pulseBell.prepareIntakeStart?.(
            target.worktreeId,
            prompt,
            check ? { ...chosen, check } : chosen
          ),
        (answer) =>
          !!answer && 'status' in answer && answer.status === 'pending' && answer.canCheck === true
      )
      waited = asked.waited
      const checked = asked.result
      if (!checked) {
        return refused()
      }
      if ('status' in checked) {
        return intakeFailure(
          checked.status,
          'waitingFor' in checked ? checked.waitingFor : undefined,
          say
        )
      }
      if ('sessionId' in checked) {
        if (checked.recovered) {
          const taker = waited ? hqChatTitle(checked.sessionId) : null
          toast.success(
            taker
              ? translate('auto.hqRoute.sent', 'Sent to «{{name}}»', { name: taker })
              : translate('auto.hqRoute.deliveryConfirmed', 'The original chat confirmed delivery.')
          )
          return { sent: true, sessionId: checked.sessionId, recovered: true }
        }
        if (checked.tabId) {
          useAppStore
            .getState()
            .setTabCustomLabel(checked.tabId, target.name, { recordInteraction: false })
        }
        toast.success(
          translate('auto.hqRoute.started', 'Started a new chat: {{name}}', { name: target.name })
        )
        return { sent: true, sessionId: checked.sessionId }
      }
      if (available) {
        return refused()
      }
      prompt = checked.prompt
    }
    const { startHqChatWithPrompt } = await import('../hq/hq-ask-chat')
    if (available && !(await available())) {
      return { sent: false, sessionId: null }
    }
    // Why (T6, owner 03.12): the new chat shows up in the list; the toast's Open is the owner's switch.
    const started = await startHqChatWithPrompt(target.worktreeId, prompt, target.name, {
      show: false
    })
    // Why (Codex 03.12): a new chat's tab appears before its first prompt is accepted — only a
    // positive delivery says it took the prompt; otherwise the card stays for a retry.
    const taken = started.ok && (await started.delivered) === true
    if (!taken) {
      if (!started.ok) {
        failed(started.message)
        return { sent: false, sessionId: null }
      }
      // Why (Codex 03.12 r1): the chat may exist with the prompt unsent — say so and let the owner
      // look at it before starting another.
      const shown = started.chat
      failed(
        translate(
          'auto.hqRoute.newChatNotTaken',
          'The new chat has not confirmed it took the prompt — check it before sending again'
        ),
        shown
          ? {
              action: {
                label: translate('auto.hqRoute.open', 'Open'),
                onClick: () => openHqChat(hqChatKey(target.worktreeId, shown.tabId))
              }
            }
          : undefined
      )
      return { sent: false, sessionId: null }
    }
    const opened = started.chat
    toast.success(
      translate('auto.hqRoute.started', 'Started a new chat: {{name}}', { name: target.name }),
      opened
        ? {
            action: {
              label: translate('auto.hqRoute.open', 'Open'),
              onClick: () => openHqChat(hqChatKey(target.worktreeId, opened.tabId))
            }
          }
        : undefined
    )
    return { sent: true, sessionId: await started.sessionId }
  }
  // Why (hq-router T4): a chat the router picked may have no tab here; with no workspace it is not reopened.
  const where = target.chat.worktreeId ? target.chat : null
  const beforeReopen =
    available ??
    (chosen && window.api.pulseBell.incomingReview
      ? async () => {
          const rows = await window.api.pulseBell.list().catch(() => [])
          return rows.some(
            (item) =>
              item.id === chosen.id &&
              item.refId === chosen.refId &&
              item.doneAt === null &&
              !isIncomingReview(item)
          )
        }
      : undefined)
  const send = async (check: boolean): Promise<HqSendResult> => {
    if (available && !(await available())) {
      return { ok: false, reason: 'gone' }
    }
    return window.api.pulseBell.sendToChat(
      target.chat.sessionId,
      prompt,
      check && chosen ? { ...chosen, check } : chosen
    )
  }
  const asked = await untilTaken<HqSendResult>(
    target.chat.title,
    (check) =>
      check ? send(true) : sendWithReopen(where, () => send(false), { available: beforeReopen }),
    (answer) =>
      !!chosen && !answer.ok && answer.intakeStatus === 'pending' && answer.canCheck === true
  )
  waited = asked.waited
  const { result } = asked
  if (result.ok) {
    if (result.deliveredTo && result.deliveredTo !== target.chat.sessionId) {
      toast.success(
        translate('auto.hqRoute.deliveryConfirmed', 'The original chat confirmed delivery.')
      )
      return { sent: true, sessionId: result.deliveredTo, recovered: true }
    }
    // Why: a closed chat with a live session takes the turn unseen; it comes back to the sidebar.
    if (where && !isHqRouteChatListed(where)) {
      await openHqRouteChat(where, { show: false, quiet: true }).catch(() => undefined)
    }
    toast.success(translate('auto.hqRoute.sent', 'Sent to «{{name}}»', { name: target.chat.title }))
    return { sent: true, sessionId: target.chat.sessionId }
  }
  if (result.intakeStatus) {
    return intakeFailure(result.intakeStatus, result.waitingFor, say)
  }
  if (available && result.reason === 'gone') {
    return refused()
  }
  if (chosen && (result.reason === 'no-chat' || result.reason === 'gone')) {
    return refused()
  }
  failed(
    translate('auto.hqRoute.notTaken', 'The chat could not take it — open the chat and send again')
  )
  return { sent: false, sessionId: null }
}

/** True once the prompt reached the chat; says so either way. */
export async function sendHqRoutePrompt(
  target: HqRouteTarget,
  prompt: string,
  chosen?: HqIntakeSelection
): Promise<boolean> {
  return (await sendHqRoutePromptTo(target, prompt, chosen)).sent
}
