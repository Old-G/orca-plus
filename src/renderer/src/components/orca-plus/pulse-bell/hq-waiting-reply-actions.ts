// Custom build (hq-reply-approve): the owner's buttons on a person's answer — pass it to the chat
// that waits (bringing a closed chat back first), open that chat, or skip the answer.
import { toast } from 'sonner'
import {
  HQ_WAITING_REPLY_ACTION,
  type HqWaitingReplyPassResult,
  type HqWaitingReplyRef
} from '../../../../../shared/hq-waiting-reply-bell'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { useAppStore } from '@/store'
import { startHqChatWithPrompt } from '../hq/hq-ask-chat'
import { translate } from '@/i18n/i18n'
import { hqCardsWatched } from '../hq-plus/hq-card-settling'
import { openHqRouteChat, sendWithReopen } from './hq-route-reopen'
import {
  hqReplyDelivering,
  legacyReplyAvailable,
  sayHqReplyDelivering,
  sendHqWaitingReplyTo,
  skipHqWaitingReply,
  withHqWaitingReplyReserved
} from './hq-waiting-reply-reservation'

function chatRef(ref: HqWaitingReplyRef) {
  return ref.worktreeId && ref.sessionId
    ? { worktreeId: ref.worktreeId, sessionId: ref.sessionId }
    : null
}

export async function openHqWaitingReplyChat(ref: HqWaitingReplyRef): Promise<void> {
  const chat = chatRef(ref)
  if (chat) {
    await openHqRouteChat(chat)
  }
}

/** The worktree a chat's tab is in, when the store knows it. */
function worktreeOfSession(sessionId: string): string | null {
  const tabId = structuredAgentSessionTabId(sessionId)
  const tabs = useAppStore.getState().unifiedTabsByWorktree
  return Object.keys(tabs).find((id) => tabs[id]?.some((tab) => tab.id === tabId)) ?? null
}

/** Custom build (hq-request-ledger, 19.7): the chain's live end is closed — the owner picks between
 *  reopening it and a new chat of the project that gets the answer with its question. */
function offerClosedChat(
  ref: HqWaitingReplyRef,
  chat: { worktreeId: string; sessionId: string },
  prompt: string
): void {
  const { worktreeId } = chat
  toast(
    translate('auto.hqWaitingReply.closed', 'The chat that waits for {{name}} is closed', {
      name: ref.author
    }),
    {
      description: translate(
        'auto.hqWaitingReply.closedHint',
        'Reopen it with the answer, or start a new chat of the project with it'
      ),
      duration: 30_000,
      action: {
        label: translate('auto.hqWaitingReply.reopen', 'Reopen'),
        onClick: () =>
          // Why (Codex 04.12): Reopen and New chat share one reservation — both must not take the answer.
          void withHqWaitingReplyReserved(ref, null, () =>
            // Why (T6): the owner's own click — the reopened chat is shown.
            sendWithReopen(
              chat,
              () => window.api.pulseBell.passWaitingReply(ref.waitingId, ref.replyTs),
              { show: true, available: () => legacyReplyAvailable(ref) }
            )
          ).then((result) => result && reportPassed(ref, result))
      },
      cancel: {
        label: translate('auto.hqWaitingReply.newChat', 'New chat'),
        // Why (Codex 03.12 r1): while a new chat's delivery is pending, another click is ignored.
        onClick: () => {
          if (window.api.pulseBell.incomingReview) {
            void sendHqWaitingReplyTo(
              ref,
              { kind: 'new', worktreeId, name: `${ref.author}: answer` },
              prompt
            )
            return
          }
          void withHqWaitingReplyReserved(ref, undefined, async () => {
            if (!(await legacyReplyAvailable(ref))) {
              return
            }
            const started = await startHqChatWithPrompt(worktreeId, prompt, `${ref.author}: answer`)
            if (!started.ok) {
              toast.error(started.message)
              return
            }
            // Why (Codex 03.12): the tab can appear before the prompt is accepted; the answer's
            // card is closed only once the new chat confirms it took the answer.
            if ((await started.delivered) !== true) {
              toast.error(
                translate(
                  'auto.hqWaitingReply.newChatNotTaken',
                  'The new chat has not confirmed it took the answer — check it before sending again'
                )
              )
              return
            }
            // Why: the new chat has the answer; the card is handled, as after a pass.
            await window.api.pulseBell.skipWaitingReply(
              ref.waitingId,
              ref.replyTs,
              true,
              await started.sessionId
            )
            toast.success(
              translate('auto.hqWaitingReply.newChatStarted', 'A new chat took the answer')
            )
          })
        }
      }
    }
  )
}

type PassFailure = Extract<HqWaitingReplyPassResult, { ok: false }>

/** Where the owner pressed Pass. `say` puts the reason on the card itself; `buttons`: the card has its own
 *  way to another chat, so a closed chat is brought back without asking, and the reason names these. */
export type HqReplyPlace = {
  say: (reason: string) => void
  buttons?: { open: string; other: string }
}

function failureText(failure: PassFailure, buttons: HqReplyPlace['buttons']): string {
  const open = buttons?.open ?? 'Open chat'
  if (failure.reason === 'gone' || ('edited' in failure && failure.edited)) {
    return translate(
      'auto.hqWaitingReply.gone',
      'This answer was already handled or has changed. Press «{{open}}» to check.',
      { open }
    )
  }
  if (failure.reason === 'chat-closed') {
    return buttons
      ? translate(
          'auto.hqWaitingReply.closedOther',
          'The chat is closed and could not be opened. Press «{{other}}» to send the answer elsewhere.',
          { other: buttons.other }
        )
      : translate(
          'auto.hqWaitingReply.closedOpen',
          'The chat is closed and did not take the answer. Press «Open chat», then «Pass to chat».'
        )
  }
  if (failure.noTarget) {
    return buttons
      ? translate(
          'auto.hqWaitingReply.noTargetOther',
          'It is not clear which chat should get this answer now. Press «{{other}}» to pick one.',
          { other: buttons.other }
        )
      : translate(
          'auto.hqWaitingReply.noTargetOpen',
          'It is not clear which chat should get this answer now. Press «Open chat» to check.'
        )
  }
  // Why no other chat here: this one may have the answer already, and another would be a second copy.
  return translate(
    'auto.hqWaitingReply.unconfirmed',
    'It is not confirmed that the chat got the answer. Press «{{open}}» and check before sending again.',
    { open }
  )
}

/** One line in one place: on the card while HQ+ is on screen, else a toast. */
function sayFailure(reason: string, place?: HqReplyPlace): void {
  place?.say(reason)
  if (!place || !hqCardsWatched()) {
    // Why the id: the card that comes back unseen says the same line, and one toast is enough.
    toast.error(reason, { id: reason })
  }
}

function reportPassed(
  ref: HqWaitingReplyRef,
  result: HqWaitingReplyPassResult,
  place?: HqReplyPlace
): boolean {
  if (result.ok) {
    toast.success(
      translate('auto.hqWaitingReply.passed', '{{name}}’s answer went to the chat', {
        name: ref.author
      }),
      { description: ref.project ?? undefined }
    )
    return true
  }
  sayFailure(failureText(result, place?.buttons), place)
  return false
}

/** True once the chat took the answer. */
export async function passHqWaitingReply(
  ref: HqWaitingReplyRef,
  place?: HqReplyPlace
): Promise<boolean> {
  // Why (Codex 03.12 r2): a new chat may still take this answer; Pass now would send it twice.
  const passed = await withHqWaitingReplyReserved(ref, null, () =>
    passReserved(ref, place).catch((error: unknown) => {
      if (!place) {
        throw error
      }
      console.error('[hq-waiting-replies] pass failed:', error)
      return reportPassed(ref, { ok: false, reason: 'no-chat' }, place)
    })
  )
  if (passed === null) {
    place?.say(hqReplyDelivering())
  }
  return passed === true
}

async function passReserved(ref: HqWaitingReplyRef, place?: HqReplyPlace): Promise<boolean> {
  const send = () => window.api.pulseBell.passWaitingReply(ref.waitingId, ref.replyTs)
  const first = await send()
  if (first.ok || first.reason !== 'chat-closed') {
    return reportPassed(ref, first, place)
  }
  const { liveSessionId, prompt } = first
  const sessionId = liveSessionId ?? ref.sessionId
  const worktreeId =
    (sessionId ? worktreeOfSession(sessionId) : null) ?? first.liveWorktreeId ?? ref.worktreeId
  const chat = sessionId && worktreeId ? { worktreeId, sessionId } : null
  if (!place?.buttons && liveSessionId && prompt && chat) {
    offerClosedChat(ref, chat, prompt)
    place?.say(
      translate(
        'auto.hqWaitingReply.closedChoose',
        'The chat is closed. Press «Reopen» or «New chat» in the pop-up.'
      )
    )
    return false
  }
  const silent = place !== undefined
  const result = await sendWithReopen(chat, send, {
    silent,
    available: () => legacyReplyAvailable(ref, silent)
  })
  return reportPassed(ref, result, place)
}

/** False when Pass or Close did not go through (HQ+ brings back a card it closed on the click). */
export async function runHqWaitingReplyAction(
  ref: HqWaitingReplyRef,
  actionId: string,
  place?: HqReplyPlace
): Promise<boolean> {
  if (actionId === HQ_WAITING_REPLY_ACTION.close && !(await legacyReplyAvailable(ref))) {
    return false
  }
  if (actionId === HQ_WAITING_REPLY_ACTION.deliver) {
    return passHqWaitingReply(ref, place)
  } else if (actionId === HQ_WAITING_REPLY_ACTION.open) {
    await openHqWaitingReplyChat(ref)
  } else if (actionId === HQ_WAITING_REPLY_ACTION.skip) {
    return skipHqWaitingReply(ref, place?.say)
  } else if (actionId === HQ_WAITING_REPLY_ACTION.close) {
    const closed = await withHqWaitingReplyReserved(ref, null, () => closeReserved(ref))
    if (closed === null) {
      sayHqReplyDelivering()
    }
    return closed === true
  }
  return true
}

/** Custom build (hq-plus-cards): the answer is enough — the waiting closes, the chat is not told. */
async function closeReserved(ref: HqWaitingReplyRef): Promise<boolean> {
  const closed = await window.api.runtime.call({
    method: 'pulse.closeWaiting',
    params: { id: ref.waitingId, status: 'resolved', resolution: `HQ+: ${ref.author}` }
  })
  if (!closed.ok) {
    toast.error(translate('auto.hqWaitingReply.closeFailed', 'The waiting could not be closed'))
    return false
  }
  await window.api.pulseBell.skipWaitingReply(ref.waitingId, ref.replyTs)
  return true
}
