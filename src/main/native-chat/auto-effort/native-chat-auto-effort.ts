import { journalSubmissionIsPersonal } from '../agent-session-journal/submissions/journal-submission-fold'
// Custom build (chat-auto-effort): a Claude chat's effort follows each message the person sends —
// low for a trivial reply, medium for a quick step, high for ordinary work, xhigh for hard or risky
// work — picked as the message is handed over (effort-by-rules.ts).
// Custom build (chat-auto-effort-roles): a head or review chat is always medium and a relayed message
// keeps the chat's effort; neither asks the classifier (chat-role-effort.ts).
import type {
  AgentJournalItemBody,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionJournal } from '../agent-session-journal/store/journal-store'
import type { ChatAutoEffortOutcome } from '../../../shared/chat-auto-effort-status'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { chatModelEffortLevels } from './chat-model-effort-levels'
import { effortRoute, type ChatRole } from './chat-role-effort'
import { isLaunchBrief } from './launch-briefs'

export const AUTO_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh'] as const
export type AutoEffortLevel = (typeof AUTO_EFFORT_LEVELS)[number]

// Why: a level outside the range was picked by hand on purpose; the classifier leaves it alone.
// Low is in the range: a pick is saved as the chat's effort, and a low one must not stop the next.
const HAND_PICKED_EFFORTS = new Set(['none', 'minimal', 'max'])

type MessageOptions = AgentJournalSubmission['options']

export type NativeChatAutoEffortService = {
  enabled: () => boolean
  pick: (message: string) => AutoEffortLevel
  /** The chat's role (lead, sub-lead, worker, review); null when it has none. */
  roleOf?: (record: AgentSessionRecord) => Promise<ChatRole | null>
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
  /** The chat's launch brief (launch-briefs.ts); a Slack link in it still names this chat's work. */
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

function messageText(body: AgentJournalItemBody | undefined): string {
  if (body?.kind !== 'message' || body.role !== 'user') {
    return ''
  }
  return body.blocks
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('\n')
    .trim()
}

/** The options a person's message is handed over with: its own, effort replaced by the pick. */
export async function autoEffortMessageOptions(input: {
  provider: string
  options: MessageOptions
  body: AgentJournalItemBody | undefined
  /** Levels the message's model offers; null when the model list does not say. */
  effortLevels?: () => ReadonlySet<string> | null
  sessionId?: string | null
  messageId?: string | null
  role?: ChatRole | null
  /** False when the journal knows another chat or Orca sent it; absent counts as the person's. */
  fromPerson?: boolean
  /** The chat's launch brief (launch-briefs.ts): sent as if typed, though no person typed it. */
  brief?: boolean
}): Promise<MessageOptions> {
  const current = service
  if (!current || input.provider !== 'claude' || !current.enabled()) {
    return input.options
  }
  if (input.body?.kind === 'message' && input.body.command) {
    return input.options
  }
  const message = messageText(input.body)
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
  const pick = current.pick(message)
  // Why downwards: a model with no extra high still takes its high for a large task.
  const usable = AUTO_EFFORT_LEVELS.slice(0, AUTO_EFFORT_LEVELS.indexOf(pick) + 1).findLast(
    (level) => !levels || levels.has(level)
  )
  note(usable ? 'picked' : 'no-effort-control', usable ?? handPicked ?? null)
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
  const pending = Promise.all([
    roleOf
      ? roleOf(record).catch((error: unknown) => {
          console.warn('[chat-auto-effort] the chat role could not be read', error)
          return null
        })
      : Promise.resolve(null),
    journal.reads.itemBody(agentJournalSubmissionKey(id)).catch(() => null),
    submissionFromPerson(journal, submission).catch(() => true)
  ]).then(([role, body, fromPerson]) =>
    autoEffortMessageOptions({
      provider,
      options,
      body: body ?? undefined,
      effortLevels: () => chatModelEffortLevels(record, options?.model),
      sessionId: record.sessionId,
      messageId: id,
      role,
      fromPerson,
      brief: isLaunchBrief(id)
    })
  )
  picked.set(id, pending)
  if (picked.size > PICKED_KEPT) {
    picked.delete(picked.keys().next().value ?? id)
  }
  return pending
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
