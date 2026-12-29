/* eslint-disable max-lines -- Why: custom build (agent-permission) adds the permission answer; the file was past the limit already */
// Custom build (hq-plus-ui): what a card's buttons do, through the paths the rest of Orca+ already
// uses — `chat.send` into a thread, the bell's own done marks, waits closed as `orca pulse wait` does,
// a report handed to an HQ chat, and the Codex rule run now.
import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import { markHqPlusDone } from './hq-plus-mark-done'
export { markHqPlusDone }
import { HQ_PLUS_REPLY_ACTION, type HqPlusCard } from '../../../../../shared/hq-plus-log'
import { hqPlusAnswerPrompt } from '../../../../../shared/hq-plus-card-words'
import type { HqReport } from '../../../../../shared/hq-reports'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { openExactBoardChat } from '../hq/hq-open-chat-or-lead-live'
import { hqPlusCardChatStarted } from './hq-plus-card-chat'
import { hqPlusChatCardOf } from './hq-plus-chat-card'
import { startHqChatWithPrompt, startHqReportDecisions } from '../hq/hq-ask-chat'
import { answerOutgoingApproval } from '../outgoing-approval/answer-outgoing-approval'
import { hqPlusCall } from './use-hq-plus-data'
import {
  HQ_PERMISSION_RESEND_SOURCE,
  pulsePermissionAnswer
} from '../../../../../shared/pulse-permission'
import { hqResultField } from '../../../../../shared/hq-plus-rpc-readers'
import { readPulseBellPaneRef, type PulseBellPaneRef } from '../../../../../shared/pulse-bell'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { sendBracketedPasteToRunningAgent } from '@/lib/agent-session/messaging/paste/agent-paste-draft'
import { sendPromptWithGuardedPasteAndEnter } from '@/lib/agent-session/messaging/terminal/active-agent-note-send-delivery'
import { useAppStore } from '@/store'

export type HqPlusResult = { ok: true } | { ok: false; message: string }

const OK: HqPlusResult = { ok: true }
const REPLY_KEEP = 300

/** Custom build (hq-project-cards): «Skip» on a chat's question no bell item stands for — its journal
 *  row on the owner is done, so it leaves «Your move» (owner, 01.11). */
export async function skipHqPlusOwner(card: HqPlusCard): Promise<HqPlusResult> {
  if (!card.entry) {
    return OK
  }
  const result = await hqPlusCall('hq.skipOwner', { id: card.entry.id })
  return result.ok ? OK : { ok: false, message: result.message }
}

/** Where the owner's words go: a thread by its address, else a chat by its session. */
export type HqPlusChatTarget = {
  address: string | null
  sessionId: string | null
  /** The journal row being answered, quoted to the agent. */
  replyTo: string | null
  /** What the agent is reminded of when there is no thread to quote. */
  about: string | null
  /** Custom build (hq-closed-loop): a terminal agent (an automation's run) has a pane, no chat. */
  pane?: PulseBellPaneRef | null
}

function paneRefused(fallback: string, message: string): HqPlusResult {
  return { ok: false, message: translate(fallback, message) }
}

const PANE_CLOSED = (): HqPlusResult =>
  paneRefused('auto.hqPlus.paneClosed', 'The terminal of this run is closed; nothing was sent.')

/** The owner's words typed into a terminal agent's prompt, as a paste plus Enter. */
// Custom build (hq-closed-loop): an automation's terminal often lives in a workspace this window has
// not loaded, so its layout is not in the store; the runtime still knows it by its pane.
async function sendThroughRuntime(pane: PulseBellPaneRef, prompt: string): Promise<HqPlusResult> {
  const listed = await hqPlusCall('terminal.list', { includeVisualLayouts: false })
  const terminals: unknown = listed.ok ? hqResultField(listed.result, 'terminals') : null
  const match = Array.isArray(terminals)
    ? terminals.find((terminal: unknown) => {
        const field = (key: string): unknown =>
          terminal && typeof terminal === 'object' ? Reflect.get(terminal, key) : null
        return (
          field('recordedPaneKey') === pane.paneKey ||
          `${String(field('tabId'))}:${String(field('leafId'))}` === pane.paneKey
        )
      })
    : null
  const handle: unknown = match && typeof match === 'object' ? Reflect.get(match, 'handle') : null
  if (typeof handle !== 'string') {
    return PANE_CLOSED()
  }
  const hostField: unknown = Reflect.get(match as object, 'executionHostId')
  const hostId = typeof hostField === 'string' ? (hostField as ExecutionHostId) : undefined
  // Why: the run's agent may have exited with its terminal left open — a plain write would hand a
  // multiline answer to the shell. The guarded paste checks the agent before the paste and the Enter,
  // and an older host without that check refuses instead of writing.
  const sent = await sendPromptWithGuardedPasteAndEnter(
    { kind: 'local' },
    { handle, executionHostId: hostId },
    prompt,
    {
      allowLegacyFallback: false
    }
  ).catch(() => ({ status: 'status-unavailable' as const }))
  switch (sent.status) {
    case 'sent':
      return OK
    case 'no-agent':
      return paneRefused(
        'auto.hqPlus.paneNoAgent',
        'The agent of this run has exited; nothing was sent.'
      )
    case 'permission':
      return paneRefused(
        'auto.hqPlus.panePermission',
        'The agent of this run is asking for permission; answer it in its terminal.'
      )
    case 'partial-submit-failed':
      return paneRefused(
        'auto.hqPlus.paneNotSubmitted',
        'The answer is typed into the run but was not submitted; press Enter in its terminal.'
      )
    default:
      return PANE_CLOSED()
  }
}

async function sendIntoHqPlusPane(pane: PulseBellPaneRef, prompt: string): Promise<HqPlusResult> {
  const parsed = parsePaneKey(pane.paneKey)
  const tabId = pane.tabId ?? parsed?.tabId ?? null
  const ptyId =
    tabId && parsed
      ? useAppStore.getState().terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[parsed.leafId]
      : undefined
  if (!ptyId) {
    return await sendThroughRuntime(pane, prompt)
  }
  return (await sendBracketedPasteToRunningAgent({ ptyId, content: prompt })) ? OK : PANE_CLOSED()
}

/** The owner's words into a chat: by its thread when it has one, else straight to the chat. */
export async function sendIntoHqPlusChat(
  target: HqPlusChatTarget,
  text: string,
  hqPath: string | null
): Promise<HqPlusResult> {
  const words = text.trim()
  if (!words) {
    return OK
  }
  if (target.address) {
    const sent = await hqPlusCall('chat.send', {
      address: target.address,
      text: words,
      ...(target.replyTo ? { replyTo: target.replyTo } : {}),
      ...(hqPath ? { callerCwd: hqPath } : {})
    })
    return sent.ok ? OK : sent
  }
  if (!target.sessionId && target.pane) {
    return sendIntoHqPlusPane(
      target.pane,
      `${target.about ? `Orca+ · the owner answered from HQ+ («${target.about}»): ` : ''}${words}`
    )
  }
  const bell = window.api.pulseBell
  if (!target.sessionId || !bell) {
    return {
      ok: false,
      message: translate('auto.hqPlus.noChat', 'This has no chat to answer; open it instead.')
    }
  }
  const prompt = hqPlusAnswerPrompt(target.about ?? null, words)
  const taken = await bell.sendToChat(target.sessionId, prompt)
  if (taken.ok) {
    return OK
  }
  return {
    ok: false,
    message:
      taken.intakeStatus === 'pending'
        ? translate(
            'auto.hqPlus.chatQueued',
            'The chat has not taken it yet; it waits in the chat. Send the same text again to check.'
          )
        : translate(
            'auto.hqPlus.chatClosed',
            'The chat is closed; open it from History and answer there.'
          )
  }
}

/** A card's answer goes to its chat, then the bell item keeps the words for the folded card. */
export async function replyOnHqPlusCard(
  card: HqPlusCard,
  text: string,
  hqPath: string | null
): Promise<HqPlusResult> {
  const words = text.trim()
  const sent = await sendIntoHqPlusChat(
    {
      address: card.address,
      sessionId: card.sessionId,
      replyTo: card.entry?.id ?? null,
      about: card.title,
      pane: card.inbox ? readPulseBellPaneRef(card.inbox.refId) : null
    },
    words,
    hqPath
  )
  if (!sent.ok || !words) {
    return sent
  }
  // Why: the chat working again closes its finished turn by itself; the owner's words replace that.
  return markHqPlusDone(card, `${HQ_PLUS_REPLY_ACTION}${words.slice(0, REPLY_KEEP)}`, true)
}

/** Custom build (hq-owner-words, T44): the owner's words on a card no chat asked. The host takes them to
 *  one chat that carries them out; a job's own button only settles the card. */
export async function sendHqPlusOwnerWords(
  card: HqPlusCard,
  text: string,
  outcome?: 'approved' | 'rejected'
): Promise<HqPlusResult> {
  const words = text.trim()
  if (!words || !card.entry) {
    return OK
  }
  const chat = hqPlusCardChatStarted(hqPlusChatCardOf(card).key)
  const sent = await hqPlusCall('hq.jobReply', {
    entryId: card.entry.id,
    text: words,
    ...(outcome ? { outcome } : {}),
    ...(chat ? { chat } : {})
  })
  if (!sent.ok) {
    return sent
  }
  const taken = hqResultField(sent.result, 'chat')
  const sessionId = hqResultField(taken, 'sessionId')
  if (typeof sessionId === 'string') {
    const name = hqResultField(taken, 'name')
    const where = typeof name === 'string' && name ? name : sessionId.slice(-8)
    toast.success(
      hqResultField(taken, 'started') === true
        ? translate('auto.hqPlus.words.started', 'A new chat is on it: {{where}}', { where })
        : translate('auto.hqPlus.take.sent', 'Sent to {{where}}', { where }),
      {
        action: {
          label: translate('auto.hqPlus.open', 'Open'),
          onClick: () => void openExactBoardChat({ worktreeId: null, sessionId })
        }
      }
    )
  }
  return OK
}

/** «Tell agent» on a held message: not sent; the drafting chat gets the owner's words and drafts again. */
export async function tellHqPlusDraftingAgent(
  card: HqPlusCard,
  text: string
): Promise<HqPlusResult> {
  const note = text.trim()
  const draftId = card.inbox?.refId ?? null
  if (!note || !draftId) {
    return OK
  }
  return answerOutgoingApproval(draftId, 'rejected', undefined, { note })
}

/** A wait on the owner closes the same way `orca pulse wait done|drop` does. */
export async function closeHqPlusWait(
  card: HqPlusCard,
  status: 'resolved' | 'cancelled'
): Promise<HqPlusResult> {
  const id = card.entry?.refKind === 'waiting' ? card.entry.refId : null
  if (!id) {
    return OK
  }
  const closed = await hqPlusCall('pulse.closeWaiting', { id, status, resolution: 'HQ+' })
  return closed.ok ? OK : closed
}

export function hqPlusReportOf(
  card: HqPlusCard
): Pick<HqReport, 'path' | 'folder' | 'title'> | null {
  const path = card.inbox?.refId ?? null
  if (!path) {
    return null
  }
  const parts = path.split('/')
  const folder = parts.at(-2)
  if (
    folder !== 'improvements' &&
    folder !== 'meetings' &&
    folder !== 'status-update' &&
    folder !== 'updates' &&
    folder !== 'daily'
  ) {
    return null
  }
  return { path, folder, title: card.body ?? card.title }
}

/** The report goes to a new HQ chat with the owner's words, as Reports' «Send decisions» does. */
export async function sendHqPlusReport(
  card: HqPlusCard,
  text: string,
  hqWorktreeId: string | null,
  action: string
): Promise<HqPlusResult> {
  const report = hqPlusReportOf(card)
  if (!report) {
    return OK
  }
  if (!hqWorktreeId) {
    return {
      ok: false,
      message: translate(
        'auto.hq.reports.noHq',
        'Add the HQ folder as a project to send decisions.'
      )
    }
  }
  const started = await startHqReportDecisions(hqWorktreeId, report, text)
  return closeOnceChatHasText(started, () => markHqPlusDone(card, action))
}

/** Custom build (hq-plus-ui-v4): «Done» closes what the card stands for — a waiting on the owner, else its
 *  bell item; an Approve card is answered on the card itself. */
export function canFinishHqPlusCard(card: HqPlusCard): boolean {
  return (
    card.type !== 'approve' &&
    !isIncomingReview(card.inbox) &&
    !card.conversation?.parts.some((part) => isIncomingReview(part.inbox)) &&
    (card.type === 'wait' || card.inbox !== null)
  )
}

export async function finishHqPlusCard(card: HqPlusCard): Promise<HqPlusResult> {
  // Custom build (hq-ledger-feed): a conversation is done when every card folded into it is.
  if (card.type === 'conversation') {
    const results = await Promise.all((card.conversation?.parts ?? []).map(finishHqPlusCard))
    return results.find((result) => !result.ok) ?? { ok: true }
  }
  return card.type === 'wait' ? closeHqPlusWait(card, 'resolved') : markHqPlusDone(card, 'done')
}

/** Custom build (hq-plus-side-blocks): an agent's own draft (no held call) — handed on or dropped. */
export async function settleHqPlusAgentDraft(
  card: HqPlusCard,
  outcome: 'approved' | 'rejected'
): Promise<HqPlusResult> {
  const id = card.entry?.refKind === 'draft' ? card.entry.refId : null
  if (!id) {
    return { ok: false, message: 'This card has no draft.' }
  }
  try {
    await window.api.outgoingApproval.settleAgentDraft(id, outcome)
    return { ok: true }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

/** Custom build (agent-permission): the owner's Approve / Reject on an agent's request is saved and goes
 *  back to the chat that asked (brought back if closed); a note goes to that chat only. */
export async function answerHqPlusPermission(
  card: HqPlusCard,
  outcome: 'approved' | 'rejected' | 'again' | 'note',
  note: string,
  hqPath: string | null
): Promise<HqPlusResult> {
  const author = card.entry?.sessionId ?? card.sessionId
  // Custom build (hq-owner-words): no chat asked, so the note goes to a new one; without a note only the decision is saved.
  if (!author && outcome !== 'again' && note.trim()) {
    return sendHqPlusOwnerWords(card, note, outcome === 'note' ? undefined : outcome)
  }
  // Why: «again» repeats the saved answer, so a note still typed would be lost with the card.
  if (outcome === 'again' && note.trim()) {
    return {
      ok: false,
      message: translate(
        'auto.hqPlus.permission.againNote',
        'Send again does not carry the note. Send it with → first, or clear it.'
      )
    }
  }
  const decided = card.entry?.source === HQ_PERMISSION_RESEND_SOURCE
  // Why: «again» sends the answer as it was saved.
  const text =
    outcome === 'again'
      ? ''
      : pulsePermissionAnswer(outcome, card.entry?.title ?? card.title, note, decided)
  if (outcome !== 'note') {
    const id = card.entry?.refKind === 'draft' ? card.entry.refId : null
    if (!id) {
      return { ok: false, message: 'This card has no draft.' }
    }
    // Why (Codex 19.12, P1): main saves the answer, then delivers it once; an unsaved one keeps the card.
    try {
      const done = await window.api.outgoingApproval.answerPermission(id, outcome, text, hqPath)
      // Why (Codex 19.12, P1): a paired client has no such call and resolves nothing; never claim it sent.
      if (done !== true) {
        return {
          ok: false,
          message: translate(
            'auto.hqPlus.permissionDesktopOnly',
            'Answer this request in Orca on the desktop.'
          )
        }
      }
      return OK
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      return { ok: false, message: `The answer was not saved — press it again: ${why}` }
    }
  }
  if (!author) {
    return OK
  }
  // Why (Codex 19.12, P1): exact — the chat that asked, never its successor or a replacement.
  const sent = await hqPlusCall('chat.send', {
    address: author,
    text,
    onClosed: 'revive',
    exact: true,
    ...(hqPath ? { callerCwd: hqPath } : {})
  })
  return sent.ok ? OK : sent
}

const noHqWorkspace: HqPlusResult = {
  ok: false,
  message: 'The HQ workspace is not open in Orca.'
}

function agentDraftErrand(card: HqPlusCard): { prompt: string; name: string } {
  const where = card.title.replace(/^Approve:\s*/, '').replace(/^message → /, '')
  const prompt = [
    `Отправь это сообщение ровно как есть, ничего не меняя. Куда: ${where}.`,
    'Отправка пройдёт через Approve — я подтвержу в карточке.',
    '',
    card.body ?? ''
  ].join('\n')
  return { prompt, name: `Send · ${where}`.slice(0, 60) }
}

/** An HQ chat sends the agent's draft as written; its send still stops at the owner's Approve. */
export async function sendHqPlusAgentDraft(
  card: HqPlusCard,
  hqWorktreeId: string | null
): Promise<HqPlusResult> {
  if (!hqWorktreeId) {
    return noHqWorkspace
  }
  const draftId = card.entry?.refKind === 'draft' ? card.entry.refId : null
  if (draftId && (await window.api.outgoingApproval.phoneDraftSending(draftId))) {
    return { ok: false, message: 'Your phone is sending this card now. Look again in a minute.' }
  }
  const { prompt, name } = agentDraftErrand(card)
  const started = await startHqChatWithPrompt(hqWorktreeId, prompt, name)
  return closeOnceChatHasText(started, () => settleHqPlusAgentDraft(card, 'approved'))
}

/** The same errand pressed on the phone. Main carries it: the phone may be unpaired on the way. */
export async function sendHqPlusPhoneDraft(
  card: HqPlusCard,
  draftId: string,
  hqWorktreeId: string | null
): Promise<HqPlusResult> {
  if (!hqWorktreeId) {
    return noHqWorkspace
  }
  const { prompt, name } = agentDraftErrand(card)
  try {
    return await window.api.outgoingApproval.sendPhoneDraft(draftId, hqWorktreeId, prompt, name)
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

/** Why: a chat that opened may still miss its text, and a card closed by then takes the text with it. */
async function closeOnceChatHasText(
  started: { ok: true; delivered: Promise<boolean> | null } | { ok: false; message: string },
  close: () => Promise<HqPlusResult>
): Promise<HqPlusResult> {
  if (!started.ok) {
    return { ok: false, message: started.message }
  }
  if ((await started.delivered) !== true) {
    return {
      ok: false,
      message: translate(
        'auto.hqPlus.chatNotConfirmed',
        'The new chat has not confirmed it got the text. Check it before you send again.'
      )
    }
  }
  const closed = await close()
  return closed.ok
    ? closed
    : {
        ok: false,
        message: translate(
          'auto.hqPlus.sentNotClosed',
          'The chat has the text, but the card did not close: {{reason}}. Do not send it again.',
          { reason: closed.message }
        )
      }
}
