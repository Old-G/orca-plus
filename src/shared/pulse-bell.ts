// Custom build (pulse-bell): what Orca+'s bell shows, and the inbox items its producers raise.
import type { ClaudeRejectedSignIn } from './claude-rejected-sign-in'
import type { ClaudeHandoffOffer } from './claude-handoff-file'
import { HQ_DEFERRED_KIND } from './hq-morning-briefing'
import type { PulseInboxInput } from './pulse-types'
import { parsePaneKey } from './workspace-layout/stable-pane-id'
import { structuredAgentSessionTabId } from './agent-session/view/structured-agent-session-projection'
import { chatPaneKey } from './agent-session/view/chat-pane-address'

export const PULSE_BELL_KIND = {
  handoff: 'handoff',
  agentWaiting: 'agent-waiting',
  claudeLimit: 'claude-limit',
  agentFinished: 'agent-finished',
  claudeChatLimit: 'claude-chat-limit',
  claudeAuthStop: 'claude-auth-stop',
  /** Custom build (claude-connector-gap): connectors the account switched to lacks. */
  claudeConnectorGap: 'claude-connector-gap',
  /** Custom build (keychain-lockout): macOS refused the Keychain at this start; saved keys stay shut. */
  keychainLockout: 'keychain-lockout'
} as const

export const PULSE_BELL_ACTION = {
  launch: 'launch',
  open: 'open',
  switchAccount: 'switch',
  continue: 'continue',
  dismiss: 'dismiss',
  /** Custom build (keychain-lockout): restart Orca+ so the Keychain window comes up. */
  restart: 'restart'
} as const

/** Kinds the renderer may sync itself; the others are owned by main. */
export const RENDERER_SYNCED_PULSE_BELL_KINDS: readonly string[] = [
  PULSE_BELL_KIND.claudeLimit,
  HQ_DEFERRED_KIND
]

export type PulseBellInput = PulseInboxInput & { dedupeKey: string }

const NATIVE_CHAT_TAB_PREFIX = 'structured-agent-session-'

/** Custom build (hq-closed-loop): the offer's project and chat ride in its ref, so HQ+ puts the card in
 *  the project's room and on the chat's thread — with a bare id it showed under «All» only. */
export function handoffBellItem(offer: ClaudeHandoffOffer): PulseBellInput {
  const place = [offer.worktreeTitle, offer.branch].filter(Boolean).join(' · ')
  const project = offer.worktreeTitle.split(' / ')[0]?.trim() || null
  const sessionId = offer.tabId?.startsWith(NATIVE_CHAT_TAB_PREFIX)
    ? offer.tabId.slice(NATIVE_CHAT_TAB_PREFIX.length)
    : null
  return {
    kind: PULSE_BELL_KIND.handoff,
    // Custom build (hq-handoff-once): shown with auto-start on only when it did not start, and why.
    title: offer.opened
      ? 'Handoff saved, check the new chat'
      : offer.autoStartError
        ? 'Handoff saved, the new chat did not start by itself'
        : 'Handoff saved, new session ready',
    body: offer.autoStartError
      ? [place, offer.autoStartError].filter(Boolean).join('\n')
      : place || null,
    refKind: 'handoff',
    refId: JSON.stringify({ offerId: offer.id, project, sessionId }),
    actions: [
      { id: PULSE_BELL_ACTION.launch, label: 'New session' },
      { id: PULSE_BELL_ACTION.dismiss, label: 'Not now' }
    ],
    dedupeKey: `handoff:${offer.id}`
  }
}

/** The offer a handoff item launches; items written before the ref carried JSON hold the bare id. */
export function readHandoffBellOfferId(refId: string | null): string | null {
  if (!refId) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(refId)
    const offerId: unknown =
      parsed && typeof parsed === 'object' ? Reflect.get(parsed, 'offerId') : null
    return typeof offerId === 'string' && offerId ? offerId : null
  } catch {
    return refId
  }
}

export type WaitingAgent = {
  paneKey: string
  tabId: string | null
  worktreeId: string | null
  worktreeTitle: string | null
  agentType: string | null
  /** A question or permission prompt, not ordinary idle waiting. */
  blocked: boolean
  prompt: string | null
  since: number
}

/** One item per waiting episode, so a dismissed one does not hide the next time this agent waits. */
export function waitingAgentBellItem(agent: WaitingAgent): PulseBellInput {
  const prompt = agent.prompt?.replace(/\s+/g, ' ').trim()
  const body = [agent.worktreeTitle, prompt ? prompt.slice(0, 140) : null]
    .filter(Boolean)
    .join(' · ')
  return {
    kind: PULSE_BELL_KIND.agentWaiting,
    title: agent.blocked ? 'An agent needs your permission' : 'An agent is waiting for you',
    body: body || null,
    urgency: agent.blocked ? 'urgent' : 'normal',
    refKind: 'pane',
    refId: JSON.stringify({
      paneKey: agent.paneKey,
      tabId: agent.tabId,
      worktreeId: agent.worktreeId
    }),
    actions: [
      { id: PULSE_BELL_ACTION.open, label: 'Open' },
      { id: PULSE_BELL_ACTION.dismiss, label: 'Not now' }
    ],
    dedupeKey: `agent-waiting:${agent.paneKey}:${agent.since}`
  }
}

export type FinishedAgent = {
  paneKey: string
  worktreeId: string | null
  /** `Claude`, `Codex`… */
  agentLabel: string
  /** `repo / worktree`, or whichever of the two is known. */
  place: string | null
  /** The tab or chat name, so two agents in one worktree read apart. */
  sessionTitle: string | null
  lastMessage: string | null
}

// Why: the journal keeps up to 4 KB of a body; the rest of a long reply stays in the chat.
export const AGENT_FINISHED_FULL_REPLY_MAX = 4000

/** What the dedupe key of every notice of one native chat starts with. */
export function agentFinishedChatKey(sessionId: string): string {
  return `agent-finished:${NATIVE_CHAT_TAB_PREFIX}${sessionId}:`
}

/** One open item per pane: a newer finish replaces the older one. */
export function agentFinishedBellItem(agent: FinishedAgent): PulseBellInput {
  const who = [agent.agentLabel, agent.place, agent.sessionTitle].filter(Boolean).join(' · ')
  const said = agent.lastMessage?.replace(/\s+/g, ' ').trim()
  return {
    kind: PULSE_BELL_KIND.agentFinished,
    title: 'An agent finished',
    body: said ? `${who} — ${said.slice(0, 160)}` : who,
    refKind: 'pane',
    refId: JSON.stringify({
      paneKey: agent.paneKey,
      tabId: parsePaneKey(agent.paneKey)?.tabId ?? null,
      worktreeId: agent.worktreeId,
      // Why: HQ's history reads these apart; the body only joins them for the bell.
      agent: agent.agentLabel,
      place: agent.place,
      title: agent.sessionTitle,
      said: said ? said.slice(0, 300) : null,
      // Custom build (hq-plus-ui-v5): HQ+'s chat card shows the whole reply, lines kept.
      full: agent.lastMessage?.trim()
        ? agent.lastMessage.trim().slice(0, AGENT_FINISHED_FULL_REPLY_MAX)
        : null
    }),
    actions: [
      { id: PULSE_BELL_ACTION.open, label: 'Open' },
      { id: PULSE_BELL_ACTION.dismiss, label: 'Not now' }
    ],
    dedupeKey: `agent-finished:${agent.paneKey}`
  }
}

const CONTINUE_ON_PREFIX = 'continue-on:'

/** One button per subscription the chat can move to; the id names the subscription. */
export function continueOnSubscriptionActionId(subscriptionId: string): string {
  return `${CONTINUE_ON_PREFIX}${subscriptionId}`
}

export function readContinueOnSubscriptionAction(actionId: string): string | null {
  return actionId.startsWith(CONTINUE_ON_PREFIX)
    ? actionId.slice(CONTINUE_ON_PREFIX.length) || null
    : null
}

export type LimitStoppedChat = {
  sessionId: string
  worktreeId: string | null
  chatTitle: string | null
  subscriptionLabel: string
  /** Where it can continue, in the order the buttons show. */
  alternatives: readonly { id: string; label: string }[]
  stoppedAt: number
}

/** A native chat stopped on its subscription's limit; it continues on another in the same chat. */
export function limitStoppedChatBellItem(chat: LimitStoppedChat): PulseBellInput {
  const tabId = structuredAgentSessionTabId(chat.sessionId)
  return {
    kind: PULSE_BELL_KIND.claudeChatLimit,
    title: 'A chat stopped on its Claude limit',
    body: [chat.chatTitle, `on ${chat.subscriptionLabel}`].filter(Boolean).join(' · '),
    urgency: 'urgent',
    refKind: 'pane',
    refId: JSON.stringify({
      paneKey: chatPaneKey(chat.sessionId),
      tabId,
      worktreeId: chat.worktreeId,
      sessionId: chat.sessionId
    }),
    actions: [
      ...chat.alternatives.map((choice) => ({
        id: continueOnSubscriptionActionId(choice.id),
        label: `Continue on ${choice.label}`
      })),
      { id: PULSE_BELL_ACTION.dismiss, label: 'Not now' }
    ],
    dedupeKey: `claude-chat-limit:${chat.sessionId}:${chat.stoppedAt}`
  }
}

/** Agents whose turn the API cut on a rejected sign-in; Continue nudges them once it is fixed.
 *  `rejected`: accounts not signed in again yet; they keep the card open after the agents went on. */
export function claudeAuthStopBellItem(
  stops: readonly { stoppedAt: number; inputHeld?: boolean }[],
  rejected: readonly ClaudeRejectedSignIn[] = [],
  accountName: (accountId: string | null) => string = String
): PulseBellInput {
  const names = rejected.map((sign) => accountName(sign.accountId)).join(', ')
  const moved = rejected.flatMap((sign) =>
    sign.movedTo === undefined
      ? []
      : [`Claude switched from ${accountName(sign.accountId)} to ${accountName(sign.movedTo)}.`]
  )
  const held = stops.filter((stop) => stop.inputHeld).length
  const signIn = `Sign in${names && ` to ${names}`} again (claude /login)`
  const body = [
    ...moved,
    // Why: a switch alone does not prove that a stopped agent went on.
    ...(moved.length > 0 && stops.length > 0 ? [`Not continued yet: ${stops.length}.`] : []),
    held > 0
      ? `${held} not continued: the terminal holds unsent text, or its input cannot be read. Send or clear the text, then Continue.`
      : moved.length > 0
        ? `${signIn}, then Continue.`
        : `${signIn} or switch the account, then Continue.`
  ].join(' ')
  const title =
    stops.length === 0
      ? `Claude rejected the sign-in of ${names}`
      : stops.length === 1
        ? 'An agent stopped: Claude rejected the sign-in'
        : `${stops.length} agents stopped: Claude rejected the sign-in`
  const since =
    rejected.length > 0
      ? Math.max(...rejected.map((sign) => sign.at))
      : Math.min(...stops.map((stop) => stop.stoppedAt))
  return {
    kind: PULSE_BELL_KIND.claudeAuthStop,
    title,
    body,
    urgency: 'urgent',
    refKind: 'claude-auth-stop',
    // Why: an open card takes new words only when its ref changes and it names itself in `replaces`.
    refId: `${title}\n${body}`,
    replaces: 'claude-auth-stop:',
    actions: [
      { id: PULSE_BELL_ACTION.continue, label: 'Continue' },
      { id: PULSE_BELL_ACTION.dismiss, label: 'Not now' }
    ],
    dedupeKey: `claude-auth-stop:${since}`
  }
}

export type PulseBellPaneRef = { paneKey: string; tabId: string | null; worktreeId: string | null }

export function readPulseBellPaneRef(refId: string | null): PulseBellPaneRef | null {
  if (!refId) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(refId)
    if (!parsed || typeof parsed !== 'object') {
      return null
    }
    const paneKey: unknown = Reflect.get(parsed, 'paneKey')
    const tabId: unknown = Reflect.get(parsed, 'tabId')
    const worktreeId: unknown = Reflect.get(parsed, 'worktreeId')
    return typeof paneKey === 'string'
      ? {
          paneKey,
          tabId: typeof tabId === 'string' ? tabId : null,
          worktreeId: typeof worktreeId === 'string' ? worktreeId : null
        }
      : null
  } catch {
    return null
  }
}

/** The native chat a limit item names; see `limitStoppedChatBellItem`. */
export function readPulseBellSessionId(refId: string | null): string | null {
  try {
    const parsed: unknown = refId ? JSON.parse(refId) : null
    const sessionId: unknown =
      parsed && typeof parsed === 'object' ? Reflect.get(parsed, 'sessionId') : null
    return typeof sessionId === 'string' ? sessionId : null
  } catch {
    return null
  }
}
