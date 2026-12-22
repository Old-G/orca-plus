import { journalSubmissionIsPersonal } from '../agent-session-journal/submissions/journal-submission-fold'
// Custom build (chat-auto-effort): a Claude chat's effort follows each message the person sends —
// low for a trivial reply, medium for a quick step, high for ordinary work, xhigh for hard or risky
// work — picked as the message is handed over (effort-by-rules.ts). Any miss keeps the effort the chat
// already has.
// Custom build (chat-auto-effort-roles): a head or review chat is always medium and a relayed message
// keeps the chat's effort; neither asks the classifier (chat-role-effort.ts).
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionJournal } from '../agent-session-journal/store/journal-store'
import type { ChatAutoEffortOutcome } from '../../../shared/chat-auto-effort-status'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { chatModelEffortLevels } from './chat-model-effort-levels'
import { effortRoute, type ChatRole } from './chat-role-effort'

export const AUTO_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh'] as const
export type AutoEffortLevel = (typeof AUTO_EFFORT_LEVELS)[number]

// Why: a level outside the range was picked by hand on purpose; the classifier leaves it alone.
// Low is in the range: a pick is saved as the chat's effort, and a low one must not stop the next.
const HAND_PICKED_EFFORTS = new Set(['none', 'minimal', 'max'])

type MessageOptions = AgentJournalSubmission['options']

export type NativeChatAutoEffortService = {
  enabled: () => boolean
  pick: (input: {
    message: string
    previousAgentMessage: string | null
  }) => Promise<AutoEffortLevel | null>
  /** The chat's role (lead, sub-lead, worker, review); null when it has none. */
  roleOf?: (record: AgentSessionRecord) => Promise<ChatRole | null>
  /** Whether another chat launched this one. */
  startedByChat?: (sessionId: string) => boolean
}

let service: NativeChatAutoEffortService | null = null

/** One message's outcome, so Settings can show that the switch is doing something. */
export type AutoEffortOutcome = ChatAutoEffortOutcome

const OUTCOMES_KEPT = 5
const outcomes: AutoEffortOutcome[] = []

function noteOutcome(outcome: AutoEffortOutcome): void {
  outcomes.unshift(outcome)
  outcomes.length = Math.min(outcomes.length, OUTCOMES_KEPT)
  console.info(`[chat-auto-effort] ${outcome.result} → ${outcome.effort ?? 'chat default'}`)
}

/** Custom build (hq-plus-ladder): every message's effort, for the journal — a hand pick included. */
export type AutoEffortLogEntry = {
  sessionId: string | null
  messageId: string | null
  at: number
  effort: string | null
  result: AutoEffortOutcome['result'] | 'hand-picked'
  /** The chat's role when the pick was made; null for a chat with none. */
  role: ChatRole | null
  message: string
  /** T0 (router v2): the whole message, for what the owner pasted from Slack; never journaled. */
  full?: string
  /** The launch brief of a chat another chat started; its Slack links still name this chat's work. */
  brief?: boolean
}

let log: ((entry: AutoEffortLogEntry) => void) | null = null

export function provideAutoEffortLog(next: ((entry: AutoEffortLogEntry) => void) | null): void {
  log = next
}

/** Newest first. */
export function recentAutoEffortOutcomes(): readonly AutoEffortOutcome[] {
  return outcomes
}

export function provideNativeChatAutoEffort(next: NativeChatAutoEffortService | null): void {
  service = next
}

function messageText(body: AgentJournalItemBody | undefined, role: 'user' | 'assistant'): string {
  if (body?.kind !== 'message' || body.role !== role) {
    return ''
  }
  return body.blocks
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('\n')
    .trim()
}

function lastAgentMessage(items: readonly AgentJournalRenderItem[]): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const text = messageText(items[index]?.body, 'assistant')
    if (text) {
      return text
    }
  }
  return null
}

/** The options a person's message is handed over with: its own, effort replaced by the pick. */
export async function autoEffortMessageOptions(input: {
  provider: string
  options: MessageOptions
  body: AgentJournalItemBody | undefined
  items: () => readonly AgentJournalRenderItem[]
  /** The agent's last answer before this message, when the caller reads it some other way than items. */
  previousAgentMessage?: () => Promise<string | null>
  /** Levels the message's model offers; null when the model list does not say. */
  effortLevels?: () => ReadonlySet<string> | null
  sessionId?: string | null
  messageId?: string | null
  role?: ChatRole | null
  /** False when the journal knows another chat or Orca sent it; absent counts as the person's. */
  fromPerson?: boolean
  /** The chat's launch brief: another chat wrote it, though it is sent as if typed. */
  brief?: boolean
}): Promise<MessageOptions> {
  const current = service
  if (!current || input.provider !== 'claude' || !current.enabled()) {
    return input.options
  }
  if (input.body?.kind === 'message' && input.body.command) {
    return input.options
  }
  const message = messageText(input.body, 'user')
  const handPicked = input.options?.effort
  const logged = (result: AutoEffortLogEntry['result'], effort: string | null): void =>
    log?.({
      sessionId: input.sessionId ?? null,
      messageId: input.messageId ?? null,
      at: Date.now(),
      effort,
      result,
      role: input.role ?? null,
      message: message.slice(0, 80),
      full: message,
      ...(input.brief ? { brief: true } : {})
    })
  const route = effortRoute({
    role: input.role ?? null,
    fromPerson: input.fromPerson !== false && !input.brief,
    text: message
  })
  if (!message || (route.kind !== 'fixed' && handPicked && HAND_PICKED_EFFORTS.has(handPicked))) {
    if (message && handPicked) {
      logged('hand-picked', handPicked)
    }
    return input.options
  }
  const note = (result: AutoEffortOutcome['result'], effort: string | null): void => {
    noteOutcome({ at: Date.now(), effort, result, message: message.slice(0, 80) })
    logged(result, effort)
  }
  // Why: a model with no effort control (Haiku) would refuse the pick, or fail the start it rides on.
  const levels = input.effortLevels?.() ?? null
  if (levels && !AUTO_EFFORT_LEVELS.some((level) => levels.has(level))) {
    note('no-effort-control', handPicked ?? null)
    return input.options
  }
  if (route.kind === 'relayed') {
    note('relayed', handPicked ?? null)
    return input.options
  }
  if (route.kind === 'fixed') {
    if (levels && !levels.has(route.effort)) {
      note('no-effort-control', handPicked ?? null)
      return input.options
    }
    note('role', route.effort)
    return { ...input.options, effort: route.effort }
  }
  const level = await current.pick({
    message,
    previousAgentMessage: input.previousAgentMessage
      ? await input.previousAgentMessage()
      : lastAgentMessage(input.items())
  })
  const usable = level && (!levels || levels.has(level)) ? level : null
  note(usable ? 'picked' : 'no-answer', usable ?? handPicked ?? null)
  return usable ? { ...input.options, effort: usable } : input.options
}

// Why: a message's options are applied before its agent starts and again at handover; ask once.
const picked = new Map<string, Promise<MessageOptions>>()
const PICKED_KEPT = 50

/** The delivery loop's hook: a queued message's options with the picked effort. */
export function withAutoEffort(
  submission: AgentJournalSubmission,
  record: AgentSessionRecord | null,
  journal: AgentSessionJournal | undefined
): Promise<MessageOptions> {
  const options = submission.options
  if (!journal || !record?.provider || !service?.enabled()) {
    return Promise.resolve(options)
  }
  const provider = record.provider
  const id = submission.clientMessageId
  const known = picked.get(id)
  if (known) {
    return known
  }
  const roleOf = service.roleOf
  const key = agentJournalSubmissionKey(id)
  const pending = Promise.all([
    roleOf
      ? roleOf(record).catch((error: unknown) => {
          console.warn('[chat-auto-effort] the chat role could not be read', error)
          return null
        })
      : Promise.resolve(null),
    journal.reads.itemBody(key).catch(() => null),
    submissionFromPerson(journal, submission).catch(() => true),
    isLaunchBrief(record.sessionId, journal, key).catch(() => false)
  ]).then(([role, body, fromPerson, brief]) =>
    autoEffortMessageOptions({
      provider,
      options,
      body: body ?? undefined,
      items: () => [],
      previousAgentMessage: () => previousAgentReply(journal, key),
      effortLevels: () => chatModelEffortLevels(record, options?.model),
      sessionId: record.sessionId,
      messageId: id,
      role,
      fromPerson,
      brief
    })
  )
  picked.set(id, pending)
  if (picked.size > PICKED_KEPT) {
    picked.delete(picked.keys().next().value ?? id)
  }
  return pending
}

// The journal lives in SQLite now: the last agent reply comes from the conversation outline.
const OUTLINE_BUDGET_BYTES = 64 * 1024

async function previousAgentReply(
  journal: AgentSessionJournal,
  key: string
): Promise<string | null> {
  const outline = await journal.reads.conversationOutline(OUTLINE_BUDGET_BYTES).catch(() => null)
  const entries = outline?.entries ?? []
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry && entry.itemId !== key && entry.reply) {
      return entry.reply
    }
  }
  return null
}

/** The first message of a chat another chat launched. That chat wrote it, though it is sent as if typed:
 *  the new chat works on it at the effort it was launched with, not at one picked for the brief's length. */
async function isLaunchBrief(
  sessionId: string,
  journal: AgentSessionJournal,
  key: string
): Promise<boolean> {
  return (
    service?.startedByChat?.(sessionId) === true &&
    (await previousAgentReply(journal, key)) === null
  )
}

/** Whether a person typed the message (not another chat, Orca's mail or an unattended run). */
async function submissionFromPerson(
  journal: AgentSessionJournal,
  submission: AgentJournalSubmission
): Promise<boolean> {
  const card =
    submission.queuedMessageId !== undefined
      ? await journal.queuedMessages.get(submission.queuedMessageId)
      : null
  return journalSubmissionIsPersonal(
    { queue: { cards: new Map(card ? [[card.messageId, card]] : []) } },
    submission
  )
}
