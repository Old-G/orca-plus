// Custom build (hq-ask): «Ask HQ» — one standing chat in the HQ workspace for questions about
// everything; the first question starts it, later ones go to the same chat, and HQ stays in front.
import {
  hqReportChatName,
  hqReportDecisionsPrompt,
  type HqReport
} from '../../../../../shared/hq-reports'
import { translate } from '@/i18n/i18n'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import type { LaunchAgentInNewTabResult } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import { captureNativeChatComposerFocusIntent } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  deriveRunningAgentSendTargets,
  deriveStatuslessStructuredAgentSendTargets,
  type StructuredAgentSendTarget
} from '@/lib/agent-session/messaging/running-agent-targets'
import type { StructuredAgentLaunchSettlement } from '@/lib/agent-session/launch/continuation/structured-agent-launch-settlement'
import { useAppStore } from '@/store'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { hqChatKey } from './hq-chat-list'
import { hqNewChatAsk } from './hq-chat-ask'
import { openChatInShownHq, openHqChat } from './hq-chat-open'
import {
  agentPaneKeys,
  sendHqAgentMessage,
  waitForNewAgentPane,
  type HqActionResult
} from './hq-today-actions'

/** Names the ask-hq skill once, so the chat keeps answering that way without a prefix. */
export function hqAskFirstPrompt(question: string): string {
  return `Спроси HQ (скилл ask-hq): ${question.trim()}`
}

/** In HQ's chat pane: the messenger in front, or HQ opened on its chats. */
function showHqAskChat(worktreeId: string, tabId: string): void {
  if (!openChatInShownHq(worktreeId, tabId)) {
    openHqChat(hqChatKey(worktreeId, tabId))
  }
}

function structuredTargets(worktreeId: string): StructuredAgentSendTarget[] {
  const state = useAppStore.getState()
  return [
    ...deriveRunningAgentSendTargets(state, worktreeId),
    ...deriveStatuslessStructuredAgentSendTargets(state, worktreeId)
  ].filter((target): target is StructuredAgentSendTarget => target.kind === 'structured-session')
}

/** The standing chat, while it is still open in the HQ workspace. */
export function findHqAskChat(
  worktreeId: string,
  sessionId: string | null | undefined
): StructuredAgentSendTarget | null {
  if (!sessionId) {
    return null
  }
  return structuredTargets(worktreeId).find((target) => target.sessionId === sessionId) ?? null
}

const SETTLEMENT_WAIT_MS = 5_000

/** T6 (Codex r1): the chat this launch started — by its session id when the host names it, so another
 *  chat appearing in the same workspace meanwhile is never labelled or opened as this one. */
async function launchedChat(
  worktreeId: string,
  { structuredSettlement: settlement, surface }: NonNullable<LaunchAgentInNewTabResult>,
  paneKey: string | null
): Promise<StructuredAgentSendTarget | null> {
  const surfaceTabId = 'tabId' in surface ? surface.tabId : null
  const targets = (): StructuredAgentSendTarget[] => structuredTargets(worktreeId)
  if (!settlement) {
    return targets().find((target) => target.paneKey === paneKey) ?? null
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const settled = await Promise.race([
    settlement.catch(() => null),
    new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), SETTLEMENT_WAIT_MS)
    })
  ])
  clearTimeout(timer)
  // Why (Codex 04.12): the first new pane may be another chat opened meanwhile; only the launch's own tab counts.
  if (settled === 'late') {
    return surfaceTabId ? (targets().find((target) => target.tabId === surfaceTabId) ?? null) : null
  }
  const sessionId =
    settled?.kind === 'structured' || settled?.kind === 'visibility-unknown'
      ? settled.sessionId
      : null
  return sessionId ? (targets().find((target) => target.sessionId === sessionId) ?? null) : null
}

/** The launch's own session id once the host settles, however late; the chat found otherwise. */
function launchedSessionId(
  settlement: Promise<StructuredAgentLaunchSettlement> | undefined,
  chat: StructuredAgentSendTarget | null
): Promise<string | null> {
  const fallback = chat?.sessionId ?? null
  if (!settlement) {
    return Promise.resolve(fallback)
  }
  return settlement.then(
    (settled) =>
      (settled.kind === 'structured' || settled.kind === 'visibility-unknown'
        ? settled.sessionId
        : null) ?? fallback,
    () => fallback
  )
}

/** A new chat in the HQ workspace with the prompt and a short name, shown in HQ once its tab appears. */
export async function startHqChatWithPrompt(
  worktreeId: string,
  prompt: string,
  name: string,
  /** Custom build (T6, owner 03.12): false — the chat only appears in the list; the owner's open
   *  chat, selection and input stay where they are (a chat the router or a reply starts). */
  { show = true }: { show?: boolean } = {}
): Promise<
  | {
      ok: true
      chat: StructuredAgentSendTarget | null
      /** Router v3 T4 (Codex r3): whether the prompt reached the chat; null when the launch has no word. */
      delivered: Promise<boolean> | null
      /** Codex r2 (04.12): the chat's session id for bookkeeping — waits for a late host, unlike `chat`. */
      sessionId: Promise<string | null>
    }
  | { ok: false; message: string }
> {
  const before = agentPaneKeys(worktreeId)
  // Why (T6, Codex r2): the chat shows only while it is the owner's newest ask; a chat he picks while
  // this one is still starting keeps his selection.
  const stillAsked = show ? hqNewChatAsk() : null
  const launched = launchAgentInNewTabWithOutcome({
    requestId: createNonSecureContextUuid(),
    agent: 'claude',
    worktreeId,
    prompt,
    promptDelivery: 'submit-after-ready',
    launchSource: 'unknown',
    ...(show ? {} : { activate: false as const })
  })
  // Why (Codex 15.11): a refused launch comes back as a truthy `{ refused }`; no pane will appear.
  if (!launched || 'refused' in launched) {
    return {
      ok: false,
      message: translate('auto.hq.today.launchFailed', "Couldn't start Claude in HQ.")
    }
  }
  const paneKey = await waitForNewAgentPane(worktreeId, before)
  const chat = await launchedChat(worktreeId, launched, paneKey)
  if (chat) {
    // Why: otherwise the chat is named after its first prompt, skill prefix included.
    useAppStore.getState().setTabCustomLabel(chat.tabId, name, { recordInteraction: false })
    if (stillAsked?.()) {
      showHqAskChat(worktreeId, chat.tabId)
    }
  }
  const delivered =
    launched.promptDeliveryResult?.then(
      (result) => result.delivered,
      () => false
    ) ?? null
  return {
    ok: true,
    chat,
    delivered,
    sessionId: launchedSessionId(launched.structuredSettlement, chat)
  }
}

/** Opens the HQ workspace and starts Claude there with the prompt submitted once it is ready. Custom build
 *  (T23 23.12): with HQ in front the chat opens in HQ — the workspace alone changed behind it. */
export function launchHqCommand(
  worktreeId: string,
  prompt: string,
  /** False — a night run: nothing on the owner's screen moves. */
  { show = true }: { show?: boolean } = {}
): HqActionResult {
  const state = useAppStore.getState()
  const executionHostId = getExecutionHostIdForWorktree(state, worktreeId)
  if (!state.getKnownWorktreeById(worktreeId, executionHostId)) {
    return {
      ok: false,
      message: translate('auto.hq.today.noHqWorkspace', 'The HQ workspace is not open in Orca.')
    }
  }
  const before = agentPaneKeys(worktreeId)
  if (show) {
    state.setActiveWorktree(worktreeId, executionHostId)
  }
  const stillAsked = show ? hqNewChatAsk() : null
  const launched = launchAgentInNewTabWithOutcome({
    requestId: createNonSecureContextUuid(),
    agent: 'claude',
    worktreeId,
    prompt: prompt.trim(),
    promptDelivery: 'submit-after-ready',
    launchSource: 'unknown',
    ...(show ? {} : { activate: false as const })
  })
  if (!launched || 'refused' in launched) {
    return {
      ok: false,
      message: translate('auto.hq.today.launchFailed', "Couldn't start Claude in HQ.")
    }
  }
  if (stillAsked) {
    void waitForNewAgentPane(worktreeId, before)
      .then((paneKey) => launchedChat(worktreeId, launched, paneKey))
      .then((chat) => {
        if (chat && stillAsked()) {
          openChatInShownHq(worktreeId, chat.tabId)
        }
      })
  }
  return { ok: true }
}

// Why: a launch that settles late must not replace the standing chat a newer question started.
let hqAskLaunchToken = 0

async function startHqAskChat(worktreeId: string, question: string): Promise<HqActionResult> {
  const token = ++hqAskLaunchToken
  const started = await startHqChatWithPrompt(
    worktreeId,
    hqAskFirstPrompt(question),
    translate('auto.hq.ask.chatName', 'Ask HQ')
  )
  if (started.ok) {
    void started.sessionId.then((sessionId) => {
      if (sessionId && token === hqAskLaunchToken) {
        void useAppStore.getState().updateSettings({ hqAskSessionId: sessionId })
      }
    })
  }
  return started.ok ? { ok: true } : started
}

// Custom build (hq-status-update): the owner presses the button; nothing drafts a status on its own.
export const HQ_STATUS_UPDATE_PROMPT =
  'Статус заказчику (скилл status-update): собери статус по всем проектам с прошлого отправленного, покажи черновик и жди моего «да».'

/** A fresh HQ chat that drafts the status update and waits for the owner's yes. */
export async function startHqStatusUpdate(worktreeId: string): Promise<HqActionResult> {
  const started = await startHqChatWithPrompt(
    worktreeId,
    HQ_STATUS_UPDATE_PROMPT,
    translate('auto.hq.status.chatName', 'Status update')
  )
  return started.ok ? { ok: true } : started
}

/** Custom build (hq-reports): a fresh HQ chat that carries out the owner's decisions on a report. */
export async function startHqReportDecisions(
  worktreeId: string,
  report: Pick<HqReport, 'path' | 'folder'>,
  text: string
): Promise<HqActionResult> {
  const started = await startHqChatWithPrompt(
    worktreeId,
    hqReportDecisionsPrompt(report, text),
    hqReportChatName(report.path)
  )
  return started.ok ? { ok: true } : started
}

/** A chat's name from what the owner wrote: its first words, short enough for the chat list. */
export function hqAskChatName(text: string): string {
  const line = text.trim().replace(/\s+/g, ' ')
  return line.length > 48 ? `${line.slice(0, 47).trimEnd()}…` : line
}

/** Custom build (hq-plus-ask-new-chat, owner 12.11): in HQ+ each thing typed or dictated into
 *  «Ask HQ» opens its own new HQ chat with the owner's words as they are — not the standing chat. */
export async function startHqAskSession(worktreeId: string, text: string): Promise<HqActionResult> {
  const started = await startHqChatWithPrompt(worktreeId, text.trim(), hqAskChatName(text))
  return started.ok ? { ok: true } : started
}

/** Sends the question to the standing chat, or starts it when it is gone. */
export async function askHq(worktreeId: string, question: string): Promise<HqActionResult> {
  const sessionId = useAppStore.getState().settings?.hqAskSessionId
  const chat = findHqAskChat(worktreeId, sessionId)
  if (!chat) {
    return startHqAskChat(worktreeId, question)
  }
  const sent = await sendHqAgentMessage({ paneKey: chat.paneKey, worktreeId }, question.trim())
  if (sent.ok) {
    showHqAskChat(worktreeId, chat.tabId)
  }
  return sent
}

/** Custom build (hq-feed-mechanical T1): an empty Claude chat in the HQ workspace — nothing is sent, the
 *  cursor is in its input and it is shown in HQ once its tab appears. */
export function startHqEmptyChat(worktreeId: string): HqActionResult {
  const state = useAppStore.getState()
  const executionHostId = getExecutionHostIdForWorktree(state, worktreeId)
  if (!state.getKnownWorktreeById(worktreeId, executionHostId)) {
    return {
      ok: false,
      message: translate('auto.hq.today.noHqWorkspace', 'The HQ workspace is not open in Orca.')
    }
  }
  const before = agentPaneKeys(worktreeId)
  const launched = launchAgentInNewTabWithOutcome({
    requestId: createNonSecureContextUuid(),
    agent: 'claude',
    worktreeId,
    requestedSurface: 'chat',
    focusIntent: captureNativeChatComposerFocusIntent(),
    launchSource: 'unknown'
  })
  if (!launched || 'refused' in launched) {
    return {
      ok: false,
      message: translate('auto.hq.today.launchFailed', "Couldn't start Claude in HQ.")
    }
  }
  void waitForNewAgentPane(worktreeId, before).then((paneKey) => {
    const chat = structuredTargets(worktreeId).find((target) => target.paneKey === paneKey)
    if (chat) {
      showHqAskChat(worktreeId, chat.tabId)
    }
  })
  return { ok: true }
}
