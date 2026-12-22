// Custom build (headquarters): the paired phone and desktop use the same read-only work projection.
import { CONNECTOR_SOURCES, CONNECTOR_SOURCE_NAMES } from './connectors/external-conversation-link'
import { workSource } from './hq-intake-event'
import { workReview } from './hq-work-review'
import * as z from 'zod'

const answer = z.object({
  id: z.string(),
  at: z.number(),
  text: z.string(),
  correction: z.boolean()
})
const question = z.object({
  id: z.string(),
  title: z.string(),
  source: z.string(),
  reading: z
    .object({
      scope: z.string(),
      checkedAt: z.number().nullable(),
      attemptedAt: z.number().nullable(),
      reason: z.string().nullable()
    })
    .optional(),
  clickupTask: z.string().optional(),
  observedAt: z.number().nullable().optional(),
  pending: z.boolean(),
  /** Its answer's bell card is still open; absent from older hosts. */
  live: z.boolean().optional(),
  pendingId: z.string().optional(),
  pendingTs: z.string().optional(),
  asker: z.string().optional(),
  waitingOn: z.string().optional(),
  open: z.boolean(),
  answers: z.array(answer)
})
export const headquartersCard = z.object({
  workId: z.string(),
  connectors: z.array(z.enum(CONNECTOR_SOURCES)).optional(),
  sources: z.array(workSource).optional(),
  result: workReview.optional(),
  revision: z.number(),
  measuredAt: z.number().optional(),
  previous: z.object({ finished: z.number(), total: z.number(), at: z.number() }).optional(),
  room: z.string().nullable(),
  project: z.string().nullable(),
  projectLabel: z.string().optional(),
  /** One key per project (board-projects.json); absent on cards from older hosts. */
  projectKey: z.string().optional(),
  title: z.string(),
  goal: z.string(),
  origin: z.string(),
  plan: z.string().nullable(),
  lead: z.string().nullable(),
  worktreeId: z.string().nullable(),
  executionHostId: z.string().nullable().optional(),
  address: z.string().nullable(),
  members: z.array(z.string()),
  related: z
    .array(
      z.object({
        sessionId: z.string(),
        worktreeId: z.string(),
        label: z.string(),
        executionHostId: z.string().nullable().optional()
      })
    )
    .optional(),
  closed: z.boolean(),
  review: z.boolean(),
  state: z.enum(['going', 'waiting', 'done', 'dormant', 'idle']),
  finished: z.number(),
  total: z.number(),
  next: z.string(),
  decision: z.string(),
  at: z.number(),
  questions: z.array(question),
  decisions: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      source: z.string(),
      /** Its bell card is still open, so it asks even with the chat closed; absent from older hosts. */
      live: z.boolean().optional()
    })
  ),
  /** Its chat was closed, stopped or went silent, and the owner has not looked; absent from older hosts. */
  stopped: z
    .object({
      text: z.string(),
      at: z.number(),
      closed: z.boolean(),
      silent: z.boolean().optional()
    })
    .optional(),
  /** One of the work's chats is open; only the screen knows (withOpenChats). */
  chatOpen: z.boolean().optional()
})
export type HeadquartersCard = z.infer<typeof headquartersCard>
export const headquartersSnapshot = z.object({
  room: z.string().nullable(),
  cards: z.array(headquartersCard),
  /** board-projects.json as the host read it, so the screen keys the chats it adds the same way. */
  projectIndex: z
    .object({
      projects: z.record(z.string(), z.string()),
      parents: z.record(z.string(), z.string()),
      hqProject: z.string().nullable()
    })
    .optional()
})
export type HeadquartersSnapshot = z.infer<typeof headquartersSnapshot>

export function questionReading(
  reading: NonNullable<HeadquartersCard['questions'][number]['reading']>,
  format = (at: number) => new Date(at).toLocaleString()
) {
  const { scope, checkedAt, attemptedAt, reason } = reading
  return [
    scope,
    reason,
    reason && attemptedAt ? `Attempted ${format(attemptedAt)}` : null,
    checkedAt ? `Last read ${format(checkedAt)}` : 'No confirmed read'
  ]
    .filter(Boolean)
    .join(' · ')
}

export function readHeadquarters(value: unknown): HeadquartersSnapshot | null {
  const parsed = headquartersSnapshot.safeParse(value)
  return parsed.success ? parsed.data : null
}

/**
 * The one rule for «Needs you»: `now` for a live card or any ask of work whose chat is open, `later` for an
 * old record nobody is behind any more («Reminder»). A finished report without a question asks nothing.
 */
export function ownerNeed(card: HeadquartersCard): 'now' | 'later' | null {
  if ([...card.decisions, ...card.questions].some((ask) => ask.live)) {
    return 'now'
  }
  const asks =
    !!card.result?.stale || card.decisions.length > 0 || card.questions.some((q) => q.pending)
  return asks ? (card.chatOpen ? 'now' : 'later') : null
}

function attention(card: HeadquartersCard): number {
  const need = ownerNeed(card)
  return need === 'now' || card.review ? 0 : need === 'later' ? 2 : 1
}

/** Work that asks first, reminders last, newest first inside each. */
export function byAttention(a: HeadquartersCard, b: HeadquartersCard): number {
  return attention(a) - attention(b) || b.at - a.at
}

export function sourceLabel(card: HeadquartersCard) {
  return card.connectors?.map((name) => CONNECTOR_SOURCE_NAMES[name]).join(' · ') || null
}

export function workStatus(card: HeadquartersCard): string {
  const need = ownerNeed(card)
  if (need === 'now') {
    return 'Needs you'
  }
  if (card.stopped) {
    return card.stopped.closed
      ? 'Chat closed'
      : card.stopped.silent
        ? 'Chat silent'
        : 'Chat stopped'
  }
  if (card.review) {
    return 'Check routing'
  }
  if (need === 'later') {
    return 'Reminder'
  }
  if (card.result?.phase === 'reported') {
    return 'Reported'
  }
  if (card.result?.phase === 'verified') {
    return 'Verified'
  }
  if (card.result?.phase === 'declined') {
    return 'Declined'
  }
  if (card.state === 'done') {
    return card.plan ? 'Plan closed' : 'Chat finished'
  }
  if (card.questions.some((q) => q.open) || card.state === 'waiting') {
    return 'Waiting'
  }
  if (card.state === 'dormant') {
    return 'Inactive'
  }
  if (card.state === 'idle') {
    return 'Open chat'
  }
  if (card.closed) {
    return 'Chat closed'
  }
  return 'In progress'
}

export function nextStep(card: HeadquartersCard): string {
  const question = card.questions.find((q) => q.pending)
  if (card.stopped?.text && ownerNeed(card) !== 'now') {
    return card.stopped.text
  }
  if (card.result?.stale) {
    return 'Review changes since the last decision'
  }
  if (card.result?.phase === 'reported') {
    return 'Check the reported evidence'
  }
  if (card.review && ownerNeed(card) !== 'now') {
    return 'Confirm the work and its lead in HQ'
  }
  if (card.decisions.length) {
    return card.decisions[0].title
  }
  if (question) {
    return question.answers.at(-1)?.text || question.title
  }
  const recent = card.sources?.find((s) => s.last && s.last >= (card.result?.at ?? 0))
  if (recent) {
    return `${recent.provider} · ${recent.count} thread updates`
  }
  return card.questions.find((q) => q.open)?.title || card.next || card.decision || card.goal
}

export const HQ_SECTIONS = ['Feed', 'Decisions', 'Goals', 'Projects', 'Agents'] as const
export type HeadquartersSection = (typeof HQ_SECTIONS)[number]

export function worksFor(cards: HeadquartersCard[], section: HeadquartersSection, search: string) {
  const query = search.trim().toLowerCase()
  const result = cards.filter((card) => {
    if (section === 'Decisions' && !ownerNeed(card) && !card.review) {
      return false
    }
    if (section === 'Goals' && !card.goal) {
      return false
    }
    if (section === 'Agents' && !card.lead) {
      return false
    }
    if (section === 'Projects' && !card.project && !card.projectLabel) {
      return false
    }
    return (
      !query ||
      [
        card.title,
        sourceLabel(card),
        card.project,
        card.projectLabel,
        card.address,
        card.goal,
        card.next,
        card.plan,
        card.decision,
        ...card.decisions.map((d) => d.title),
        ...card.questions.flatMap((q) => [q.title, q.waitingOn])
      ].some((s) => s?.toLowerCase().includes(query))
    )
  })
  if (section === 'Projects') {
    result.sort((a, b) =>
      (a.projectLabel || a.project || '').localeCompare(b.projectLabel || b.project || '')
    )
  }
  return result
}
