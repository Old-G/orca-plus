// Custom build (headquarters): the paired phone and desktop use the same read-only work projection.
import {
  CONNECTOR_SOURCES,
  CONNECTOR_SOURCE_NAMES,
  type ConnectorSource
} from './connectors/external-conversation-link'
import { workSource } from './hq-intake-event'
import { workReview } from './hq-work-review'
import { resolveProjectIdentity } from './hq-project-key'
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
  decisions: z.array(z.object({ id: z.string(), title: z.string(), source: z.string() }))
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

export function needsReview(card: HeadquartersCard): boolean {
  return (
    !!card.result?.stale ||
    card.result?.phase === 'reported' ||
    card.review ||
    card.decisions.length > 0 ||
    card.questions.some((q) => q.pending)
  )
}

export function sourceLabel(card: HeadquartersCard) {
  return card.connectors?.map((name) => CONNECTOR_SOURCE_NAMES[name]).join(' · ') || null
}

export function workStatus(card: HeadquartersCard): string {
  if (card.review) {
    return 'Check routing'
  }
  if (needsReview(card)) {
    return 'Needs you'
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
  if (card.result?.stale) {
    return 'Review changes since the last decision'
  }
  if (card.result?.phase === 'reported') {
    return 'Check the reported evidence'
  }
  if (card.review) {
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
    if (section === 'Decisions' && !needsReview(card)) {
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

export type OpenWorkChat = {
  room?: string
  session: string
  connectors?: ConnectorSource[]
  title: string
  project: string
  /** The repo's HQ slug, when the screen knows it; the key is looked up by it first. */
  slug?: string
  at: number
  needsOwner: boolean
  group: string
  lead: boolean
}

function projectOfChat(index: HeadquartersSnapshot['projectIndex'], chat: OpenWorkChat) {
  for (const project of [chat.slug, chat.project]) {
    const found = index && resolveProjectIdentity(index, { project, hqProject: index.hqProject })
    if (found) {
      return { projectKey: found.key, projectLabel: found.label }
    }
  }
  return {}
}

export function withOpenChats(snapshot: HeadquartersSnapshot, chats: OpenWorkChat[]) {
  const claimed = new Set(
    snapshot.cards.flatMap((card) => (card.lead ? [card.lead, ...card.members] : card.members))
  )
  const live = new Map(chats.map((item) => [item.session, item]))
  const cards = snapshot.cards.map((card) => {
    const lead = card.lead ? live.get(card.lead) : undefined
    if (!lead) {
      return card
    }
    const decisions =
      lead.needsOwner && !card.decisions.length
        ? [{ id: lead.session, title: 'Review the lead chat', source: 'Chat' }]
        : card.decisions
    return {
      ...card,
      connectors: lead.connectors,
      at: Math.max(lead.at, card.at),
      closed: false,
      decisions
    }
  })
  for (const chat of chats) {
    if (claimed.has(chat.session)) {
      continue
    }
    claimed.add(chat.session)
    cards.push({
      workId: `chat:${chat.session}`,
      revision: 0,
      lead: chat.session,
      connectors: chat.connectors,
      room: snapshot.room ?? chat.room ?? null,
      project: chat.project,
      ...projectOfChat(snapshot.projectIndex, chat),
      title: chat.title,
      goal: '',
      origin: 'Chat',
      plan: null,
      worktreeId: null,
      address: null,
      members: [chat.session],
      closed: false,
      review: false,
      state: chat.group === 'done' ? 'done' : chat.group === 'working' ? 'going' : 'idle',
      finished: 0,
      total: 0,
      next: chat.lead ? 'Project lead' : 'Open chat',
      decision: '',
      at: chat.at,
      questions: [],
      decisions: chat.needsOwner
        ? [{ id: chat.session, title: 'Review the chat', source: 'Chat' }]
        : []
    })
  }
  return cards.sort((a, b) => Number(needsReview(b)) - Number(needsReview(a)) || b.at - a.at)
}
