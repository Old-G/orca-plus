// Custom build (owner 10.12, «я хочу видеть в роутере, что именно мы взяли и в какой чат передали. Или же
// это будет карточка с вопросом, куда это передать»): a ClickUp comment, an email or a GitLab comment as a
// Router card. Orca+ (or an agent) passed it to a chat → «✓ went to <chat>», like a Slack message a chat
// took by itself (hq-ai-marks-card). Nobody has it → «Where to?» with a chat picker and, when the code can
// tell, a chat suggestion. Only work gets a card: «спасибо», «ок», «привет» get none (the small model
// decides; when it fails — no card, the delivery stays as it was). Nothing is sent to people.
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
import { hqExternalRefOfLink, hqIsExternalChannel } from '../../shared/hq-intake-external'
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
  /** When it was written, ms; 0 unknown. */
  at: number
}

export type HqExternalCardDeps = {
  /** Cards of the intake kind; with `includeDone` the closed ones too. */
  cards: (includeDone: boolean) => readonly Pick<PulseInboxItem, 'id' | 'refId' | 'dedupeKey'>[]
  add: (item: PulseBellInput) => void
  rewrite: (id: string, item: PulseBellInput) => void
  chatTitle: (chat: string) => string | null
  /** The small model; null when it failed or is not set up. */
  ask: (prompt: string) => Promise<string | null>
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
    at: source.at,
    ...(source.label ? { source: source.label } : {}),
    repoId: null,
    project: null,
    summary: hqIntakeFallbackSummary(text)
  }
}

/** Does it give a chat work? False for «спасибо» / «ок», null when the check failed. */
async function isWork(
  deps: HqExternalCardDeps,
  intake: HqIntake,
  question: string | null
): Promise<boolean | null> {
  if (!intake.text.trim()) {
    return false
  }
  const where = hqIsExternalChannel(intake.channel) ? WHERE[intake.channel] : 'messages'
  const output = await deps.ask(hqAiWorthPrompt(question, [intake.text], where)).catch(() => null)
  return output === null ? null : parseHqAiWorth(output, 1) === 0
}

function findCard(
  deps: HqExternalCardDeps,
  key: string,
  includeDone: boolean
): { id: string; card: HqIntake } | null {
  for (const item of deps.cards(includeDone)) {
    if (item.dedupeKey !== key) {
      continue
    }
    const card = readHqIntake(item.refId)
    if (card) {
      return { id: item.id, card }
    }
  }
  return null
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
  const open = findCard(deps, hqIntakeKey(intake), false)
  if (open) {
    if (open.card.sent || open.card.taken) {
      return 'kept'
    }
    deps.rewrite(open.id, hqIntakeBellItem({ ...open.card, ...extra }))
    return 'updated'
  }
  const work = await isWork(deps, intake, options.question ?? null)
  if (work === null) {
    deps.warn?.(`[hq-external-card] work check failed: no card for ${source.link}`)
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
  route: HqRoute | null,
  judged: Set<string>
): Promise<HqExternalCardOutcome> {
  const intake = hqExternalIntake(source)
  if (!intake) {
    return 'no-ref'
  }
  const key = hqIntakeKey(intake)
  if (judged.has(key) || findCard(deps, key, true)) {
    return 'kept'
  }
  const work = await isWork(deps, intake, null)
  if (work === null) {
    deps.warn?.(`[hq-external-card] work check failed: no card for ${source.link}`)
    return 'check-failed'
  }
  judged.add(key)
  if (!work) {
    return 'not-work'
  }
  deps.add(
    hqIntakeBellItem({ ...intake, at: intake.at || deps.now(), ...(route ? { route } : {}) })
  )
  return 'added'
}

/** A chat suggestion the code can tell without a model: the router's route shape, asked first. */
export function hqMechanicalRoute(
  target: { chat: string; title: string | null; project: string | null },
  why: string
): HqRoute {
  return {
    target: target.chat,
    targetTitle: target.title,
    repoId: null,
    project: target.project,
    level: 'worker',
    how: 'ref',
    why,
    auto: false,
    askFirst: true,
    alternatives: [],
    confidence: null,
    model: null
  }
}
