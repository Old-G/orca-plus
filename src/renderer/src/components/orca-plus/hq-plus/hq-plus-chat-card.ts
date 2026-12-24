// Custom build (hq-card-to-chat): a feed card or a bell item as «To chat» needs it — one key wherever it
// is drawn, its words, and the chat it came from.
import {
  chatPaneKeySessionId,
  structuredAgentSessionTabId
} from '../../../../../shared/agent-session/view/chat-pane-address'
import type { HqPlusCard, HqPlusLogItem } from '../../../../../shared/hq-plus-log'
import { hqPlusSaid } from '../../../../../shared/hq-plus-said'
import { isHqFeed } from '../../../../../shared/hq-plus-rpc-readers'
import { HQ_JOURNAL_KIND } from '../../../../../shared/hq-journal'
import { HQ_REPORT_BELL_KIND } from '../../../../../shared/hq-reports'
import { HQ_INTAKE_KIND, readHqIntake } from '../../../../../shared/hq-slack-intake'
import {
  HQ_WAITING_REPLY_KIND,
  readHqWaitingReplyRef
} from '../../../../../shared/hq-waiting-reply-bell'
import {
  OUTGOING_APPROVAL_BELL_KIND,
  outgoingApprovalHeadProject,
  splitOutgoingApprovalBody
} from '../../../../../shared/outgoing-approval/outgoing-approval-bell'
import {
  PULSE_BELL_KIND,
  readPulseBellPaneRef,
  readPulseBellSessionId
} from '../../../../../shared/pulse-bell'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { hqApproveCardDraft } from '../hq/hq-open-chat-or-lead'
import type { HqPlusChatCard } from './hq-plus-card-chat'

const NATIVE_CHAT_TAB = structuredAgentSessionTabId('')

/** A held call names only its draft; the journal keeps the chat that asked. */
async function askerOfDraft(draftId: string): Promise<string | null> {
  const reply = await window.api.runtime.call({
    method: 'hq.feed',
    params: { limit: 1, settledSince: Date.now() }
  })
  if (!reply.ok || !isHqFeed(reply.result)) {
    throw new Error('The chat that asked could not be looked up — try again.')
  }
  const asked = reply.result.entries.find(
    (entry) => entry.kind === HQ_JOURNAL_KIND.approveRequest && entry.refId === draftId
  )
  return asked?.sessionId ?? null
}

/** The feed's way to a chat. `toChat`: null for one not in the list, which «To chat» looks for itself. */
export type HqPlusOpenChat = (
  sessionId: string | null,
  draft?: string | null,
  how?: { toChat?: boolean }
) => (() => void) | null

export function hqPlusFeedChat(
  openChat: HqPlusOpenChat,
  item: HqPlusLogItem
): ReturnType<HqPlusOpenChat> {
  const toChat = item.kind === 'card' && item.open
  return openChat(item.sessionId, hqApproveCardDraft(item), { toChat })
}

type KnownChat = NonNullable<Awaited<ReturnType<HqPlusChatCard['chat']>>>

/** The native chat or the terminal a bell ref names. A native chat goes by its id: that also brings a
 *  closed one back, which its tab cannot. */
function chatInRef(refId: string | null): KnownChat | 'terminal-unknown' | null {
  const pane = readPulseBellPaneRef(refId)
  const sessionId =
    readPulseBellSessionId(refId) ??
    (pane && chatPaneKeySessionId(pane.paneKey)) ??
    (pane?.tabId?.startsWith(NATIVE_CHAT_TAB) ? pane.tabId.slice(NATIVE_CHAT_TAB.length) : null)
  if (sessionId) {
    const worktreeId = pane?.worktreeId ?? readHqWaitingReplyRef(refId)?.worktreeId ?? null
    return { sessionId, worktreeId }
  }
  return pane && (pane.worktreeId ? { pane } : 'terminal-unknown')
}

async function chatOfItem(item: PulseInboxItem): ReturnType<HqPlusChatCard['chat']> {
  if (item.kind === OUTGOING_APPROVAL_BELL_KIND) {
    const sessionId = item.refId ? await askerOfDraft(item.refId) : null
    return sessionId ? { sessionId, worktreeId: null } : null
  }
  if (
    item.kind === HQ_WAITING_REPLY_KIND ||
    item.kind === PULSE_BELL_KIND.agentWaiting ||
    item.kind === PULSE_BELL_KIND.agentFinished
  ) {
    // Why: seen, not answered — the card stays.
    void window.api.pulseBell.markRead([item.id])
  }
  const chat = chatInRef(item.refId)
  if (chat === 'terminal-unknown') {
    throw new Error('This card does not say which workspace its terminal is in.')
  }
  return chat
}

function projectInRef(refId: string | null): string | null {
  try {
    const parsed: unknown = JSON.parse(refId ?? 'null')
    const project: unknown =
      parsed && typeof parsed === 'object' ? Reflect.get(parsed, 'project') : null
    return typeof project === 'string' && project ? project : null
  } catch {
    return null
  }
}

const lines = (...parts: readonly (string | null | undefined)[]): string =>
  parts.filter(Boolean).join('\n\n')

export function hqPlusChatCardOfItem(item: PulseInboxItem): HqPlusChatCard {
  const held = item.kind === OUTGOING_APPROVAL_BELL_KIND
  const base = {
    key: held && item.refId ? item.refId : item.id,
    title: item.title,
    body: item.body,
    chat: () => chatOfItem(item)
  }
  if (held) {
    const { head } = splitOutgoingApprovalBody(item.body)
    return { ...base, project: outgoingApprovalHeadProject(head) }
  }
  const intake = item.kind === HQ_INTAKE_KIND ? readHqIntake(item.refId) : null
  if (intake) {
    return {
      ...base,
      project: intake.route?.project ?? intake.project,
      title: intake.summary || item.title,
      body: lines(`${intake.author}:`, intake.text, intake.permalink)
    }
  }
  const answer = item.kind === HQ_WAITING_REPLY_KIND ? readHqWaitingReplyRef(item.refId) : null
  if (answer) {
    return {
      ...base,
      project: answer.project,
      body: lines(answer.question, `${answer.author}:`, hqPlusSaid(answer.reply).text, answer.link)
    }
  }
  if (item.kind === HQ_REPORT_BELL_KIND) {
    return { ...base, project: projectInRef(item.refId), body: lines(item.body, item.refId) }
  }
  return { ...base, project: projectInRef(item.refId) }
}

export function hqPlusChatCardOf(card: HqPlusCard): HqPlusChatCard {
  const ofItem = card.inbox ? hqPlusChatCardOfItem(card.inbox) : null
  const sessionId = card.sessionId ?? card.entry?.sessionId ?? null
  // Why the tab first: a terminal agent's session is not a chat that can be opened by id.
  const inRef = chatInRef(card.inbox?.refId ?? null)
  const inTab = inRef === 'terminal-unknown' || (inRef !== null && 'pane' in inRef)
  const refChat = inRef !== null && typeof inRef === 'object' && 'sessionId' in inRef ? inRef : null
  const chat = async (): ReturnType<HqPlusChatCard['chat']> =>
    sessionId && !inTab
      ? { sessionId, worktreeId: refChat?.sessionId === sessionId ? refChat.worktreeId : null }
      : ((await ofItem?.chat()) ?? null)
  if (ofItem) {
    return { ...ofItem, project: card.project ?? ofItem.project, chat }
  }
  const said = card.conversation?.messages.map((message) =>
    lines(message.author && `${message.author}:`, message.text)
  )
  return {
    // Why only a draft's: a job's entry refers to the job, one for all its questions.
    key: (card.entry?.refKind === 'draft' ? card.entry.refId : null) ?? card.id,
    project: card.project,
    title: card.title.replace(/^(Approve|Permission):\s*/, ''),
    body: said ? lines(...said, card.conversation?.link) : card.body,
    chat
  }
}
