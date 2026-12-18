// Custom build (owner 10.12, «я хочу видеть в роутере, что именно мы взяли и в какой чат передали. Или же
// это будет карточка с вопросом, куда это передать»): a ClickUp comment, an email or a GitLab comment as a
// Router card. Orca+ (or an agent) passed it to a chat → «✓ went to <chat>», like a Slack message a chat
// took by itself (hq-ai-marks-card). Nobody has it → «Where to?» with a chat picker and, when the code can
// tell, a chat suggestion. Only work gets a card: «спасибо», «ок», «привет» get none (the small model
// decides; repeated failures go to the owner). Nothing is sent to people.
import { createHash } from 'node:crypto'
import type { PulseBellInput } from '../../shared/pulse-bell'
import type { PulseInboxItem } from '../../shared/pulse-types'
import {
  HQ_INTAKE_TEXT_MAX,
  hqIntakeBellItem,
  hqIntakeKey,
  readHqIntake,
  type HqIntake,
  type HqIntakeAiVia
} from '../../shared/hq-slack-intake'
import {
  hqExternalRefOfLink,
  hqIsExternalChannel,
  hqClickUpCardIds
} from '../../shared/hq-intake-external'
import { hqUnassigned } from './hq-router-triage'
import type { HqRouterScope } from './hq-router-scope'
import type { HqRoute } from '../../shared/hq-router'
import { hqAiWorthPrompt, parseHqAiWorth } from './hq-ai-marks-worth'
import { hqIntakeFallbackSummary } from './hq-slack-intake-suggest'

/** What a card knows of its source. */
export type HqExternalSource = {
  /** The comment's, letter's or note's own link — the card's key comes from it. */
  link: string
  author: string
  text: string
  /** «DEV-123: title», a letter's subject, «!12 title». */
  label: string | null
  /** A verified parent in the same discussion, visible before this reply. */
  parentText?: string
  sourceAccount?: string
  /** When it was written, ms; 0 unknown. */
  at: number
}

export type HqExternalCardDeps = {
  /** Cards of the intake kind; with `includeDone` the closed ones too. */
  cards: (includeDone: boolean) => readonly Pick<PulseInboxItem, 'id' | 'refId' | 'dedupeKey'>[]
  add: (item: PulseBellInput) => void
  rewrite: (id: string, item: PulseBellInput) => void
  retire?: (id: string) => void
  triage?: (card: HqIntake) => Promise<HqIntake | null>
  scopeOf?: (card: HqIntake) => Promise<HqRouterScope | null>
  chatTitle: (chat: string) => string | null
  /** The small model; null when it failed or is not set up. */
  ask: (prompt: string) => Promise<string | null>
  noteCheck: (provider: string, fingerprint: string, reason: CheckFailure | null) => number
  now: () => number
  warn?: (message: string) => void
}

/** `check-failed`: the small model did not answer (no card, asked again on the next read). */
export type HqExternalCardOutcome =
  | 'added'
  | 'updated'
  | 'kept'
  | 'not-work'
  | 'check-failed'
  | 'no-ref'

const WHERE = { clickup: 'ClickUp comments', gmail: 'emails', gitlab: 'GitLab comments' } as const

/** The card for a source before it has a chat; null for a link no card can stand for. */
export function hqExternalIntake(source: HqExternalSource): HqIntake | null {
  const ref = hqExternalRefOfLink(source.link)
  if (!ref) {
    return null
  }
  const text = source.text.slice(0, HQ_INTAKE_TEXT_MAX)
  return {
    channel: ref.channel,
    ts: ref.ts,
    threadTs: null,
    author: source.author || 'Someone',
    authorSlackId: null,
    venue: ref.channel === 'gmail' ? 'dm' : 'channel',
    text,
    links: [],
    files: [],
    permalink: source.link,
    ...(source.sourceAccount ? { sourceAccount: source.sourceAccount } : {}),
    at: source.at,
    ...(source.label ? { source: source.label } : {}),
    repoId: null,
    project: null,
    summary: hqIntakeFallbackSummary(text)
  }
}

type CheckFailure = 'invalid' | 'unavailable'
type WorkCheck = boolean | { reason: CheckFailure; attempts: number }
const MAX_CHECKS = 3
const checks = new WeakMap<HqExternalCardDeps['ask'], Map<string, Promise<WorkCheck>>>()

function checkKey(intake: HqIntake, question: string | null, parent?: string) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        hqIntakeKey(intake),
        intake.permalink,
        intake.sourceAccount,
        intake.text,
        intake.source,
        question,
        parent
      ])
    )
    .digest('hex')
}

function isWork(
  deps: HqExternalCardDeps,
  intake: HqIntake,
  question: string | null,
  parent?: string
) {
  const pending = checks.get(deps.ask) ?? new Map<string, Promise<WorkCheck>>()
  checks.set(deps.ask, pending)
  const key = checkKey(intake, question, parent)
  const existing = pending.get(key)
  if (existing) {
    return existing
  }
  const check = classify(deps, intake, key, question, parent).finally(() => pending.delete(key))
  pending.set(key, check)
  return check
}

/** Count a shared check once, even if two readers are waiting for it. */
async function classify(
  deps: HqExternalCardDeps,
  intake: HqIntake,
  key: string,
  question: string | null,
  parent?: string
): Promise<WorkCheck> {
  if (!intake.text.trim()) {
    return false
  }
  const where = hqIsExternalChannel(intake.channel) ? WHERE[intake.channel] : 'messages'
  const context = [intake.source, parent].filter(Boolean).join('\n')
  const output = await deps
    .ask(hqAiWorthPrompt(question, [intake.text], where, context))
    .catch(() => null)
  const index = output === null ? undefined : parseHqAiWorth(output, 1)
  if (index === undefined) {
    const reason = output === null ? 'unavailable' : 'invalid'
    const attempts = deps.noteCheck(intake.channel, key, reason)
    deps.warn?.(`[hq-external-card] ${intake.channel} work check ${reason} (attempt ${attempts})`)
    return { reason, attempts }
  }
  deps.noteCheck(intake.channel, key, null)
  return index === 0
}

function findCard(
  deps: HqExternalCardDeps,
  intake: HqIntake,
  includeDone: boolean,
  folded?: string[]
): { id: string; card: HqIntake } | null {
  let first: { id: string; card: HqIntake } | null = null
  const key = hqIntakeKey(intake)
  const ids = intake.channel === 'clickup' ? hqClickUpCardIds(intake.permalink) : []
  for (const item of deps.cards(includeDone)) {
    const exact = item.dedupeKey === key
    if (!exact && (!ids.length || !item.dedupeKey?.startsWith('hq-intake:clickup:'))) {
      continue
    }
    const card = readHqIntake(item.refId)
    if (card && (exact || hqClickUpCardIds(card.permalink).some((id) => ids.includes(id)))) {
      if (!folded || ids.length < 2) {
        return { id: item.id, card }
      }
      if (card.sent || card.taken) {
        continue
      }
      if (first) {
        folded.push(item.id)
      } else {
        first = { id: item.id, card }
      }
    }
  }
  return first
}

/** «✓ went to <chat>»: a source Orca+ or an agent passed to a chat. An open «Where to?» card of the same
 *  source learns the chat instead of a second card. */
export async function hqExternalSentCard(
  deps: HqExternalCardDeps,
  source: HqExternalSource,
  chat: string,
  options: {
    via: Extract<HqIntakeAiVia, 'forward' | 'agent'>
    question?: string | null
    from?: string | null
  }
): Promise<HqExternalCardOutcome> {
  const intake = hqExternalIntake(source)
  if (!intake) {
    return 'no-ref'
  }
  const sent = { chat, title: deps.chatTitle(chat), at: deps.now() }
  const extra = {
    sent,
    aiVia: options.via,
    ...(options.from ? { forwardedBy: options.from } : {})
  }
  const existing = (): HqExternalCardOutcome | null => {
    const folded: string[] = []
    const open = findCard(deps, intake, false, folded)
    if (open) {
      if (open.card.sent || open.card.taken) {
        return 'kept'
      }
      const batch = hqClickUpCardIds(intake.permalink).length > 1
      const card = batch ? { ...intake, ts: open.card.ts } : open.card
      deps.rewrite(open.id, hqIntakeBellItem({ ...card, ...extra }))
      for (const id of folded) {
        deps.retire?.(id)
      }
      return 'updated'
    }
    return findCard(deps, intake, true) ? 'kept' : null
  }
  const prior = existing()
  if (prior) {
    return prior
  }
  const work = await isWork(deps, intake, options.question ?? null)
  const arrived = existing()
  if (arrived) {
    return arrived
  }
  if (typeof work !== 'boolean') {
    return 'check-failed'
  }
  if (!work) {
    return 'not-work'
  }
  deps.add(hqIntakeBellItem({ ...intake, ...extra }))
  return 'added'
}

/** «Where to?»: a source for the owner no chat has. One card per source, ever — a closed one stays closed.
 *  `judged` remembers sources the model already turned down, so a poll that reads the same window again
 *  does not ask it twice. */
export async function hqExternalAskCard(
  deps: HqExternalCardDeps,
  source: HqExternalSource,
  route: HqRoute | null | ((scope: HqRouterScope) => HqRoute | null),
  judged: Set<string>
): Promise<HqExternalCardOutcome> {
  const intake = hqExternalIntake(source)
  if (!intake) {
    return 'no-ref'
  }
  const version = checkKey(intake, null, source.parentText)
  if (judged.has(version) || findCard(deps, intake, true)) {
    return 'kept'
  }
  const readScope = () => deps.scopeOf?.(intake).catch(() => null)
  const scoped = typeof route === 'function'
  const room = scoped && intake.sourceAccount ? await readScope() : null
  if (scoped && !room) {
    if (findCard(deps, intake, true)) {
      return 'kept'
    }
    deps.add(
      hqIntakeBellItem({ ...intake, summary: 'Confirm the source room before choosing a chat.' })
    )
    return 'added'
  }
  if (room) {
    intake.sourceScope = room.key
  }
  const work = await isWork(deps, intake, null, source.parentText)
  if (room && (await readScope())?.key !== room.key) {
    return 'check-failed'
  }
  if (judged.has(version) || findCard(deps, intake, true)) {
    return 'kept'
  }
  if (typeof work !== 'boolean') {
    if (work.attempts < MAX_CHECKS) {
      return 'check-failed'
    }
    const reason = work.reason === 'invalid' ? 'unreadable result' : 'service unavailable'
    const summary = `Review manually · work check failed ${work.attempts} times (${reason})`
    deps.add(hqIntakeBellItem({ ...intake, at: intake.at || deps.now(), summary }))
    return 'added'
  }
  if (!work) {
    judged.add(version)
    return 'not-work'
  }
  const pick = typeof route === 'function' ? room && route(room) : route
  deps.add(
    hqIntakeBellItem({ ...intake, at: intake.at || deps.now(), ...(pick ? { route: pick } : {}) })
  )
  if (deps.triage && !pick && room && !room.watchedLead && intake.channel === 'clickup') {
    const sent = await deps
      .triage({
        ...intake,
        route: { ...hqUnassigned('No active chat for this comment'), scope: room.key }
      })
      .catch(() => null)
    const open = findCard(deps, intake, false)
    if (sent?.sent && open && !open.card.sent && !open.card.taken && !open.card.waitingReview) {
      deps.rewrite(open.id, hqIntakeBellItem({ ...sent, aiVia: 'forward' }))
    }
  }
  return 'added'
}
