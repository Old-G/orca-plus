// Custom build (owner 10.12, «я хочу видеть в роутере, что именно мы взяли и в какой чат передали. Или же
// это будет карточка с вопросом, куда это передать»): a ClickUp comment, an email or a GitLab comment as a
// Router card. Orca+ (or an agent) passed it to a chat → «✓ went to <chat>», like a Slack message a chat
// took by itself (hq-ai-marks-card). Nobody has it → «Where to?» with a chat picker and, when the code can
// tell, a chat suggestion. Only work gets a card: «спасибо», «ок», «привет» get none (the small model
// decides; repeated failures go to the owner). Nothing is sent to people.
import {
  HQ_INTAKE_TEXT_MAX,
  hqIntakeBellItem,
  hqIntakeKey,
  readHqIntake,
  type HqIntake,
  type HqIntakeAiVia
} from '../../shared/hq-slack-intake'
import { hqExternalRefOfLink, hqClickUpCardIds } from '../../shared/hq-intake-external'
import { hqUnassigned } from './hq-router-triage'
import type { HqRouterScope } from './hq-router-scope'
import { hqNamesNoMessage } from './hq-own-message'
import { hqExternalHandMark } from './hq-external-hand-mark'
import type {
  HqExternalCardDeps,
  HqExternalCardOutcome,
  HqExternalSource
} from './hq-external-card-types'
import type { HqRoute } from '../../shared/hq-router'
import { checkKey, isWork } from './hq-external-work-check'
import { hqIntakeFallbackSummary } from './hq-slack-intake-suggest'

export type {
  HqExternalCardDeps,
  HqExternalCardOutcome,
  HqExternalSource
} from './hq-external-card-types'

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
    ...(source.authorId ? { authorId: source.authorId } : {}),
    venue: ref.channel === 'gmail' ? 'dm' : 'channel',
    text,
    links: [],
    files: [],
    permalink: source.link,
    ...(source.sourceAccount ? { sourceAccount: source.sourceAccount } : {}),
    at: source.at,
    ...(source.label ? { source: source.label } : {}),
    ...hqExternalHandMark(source),
    repoId: null,
    project: null,
    summary: hqIntakeFallbackSummary(text)
  }
}

const MAX_CHECKS = 3

async function isOwn(
  deps: HqExternalCardDeps,
  intake: HqIntake,
  source: HqExternalSource
): Promise<boolean> {
  const parts = intake.channel === 'clickup' ? hqClickUpCardIds(intake.permalink) : []
  const ts = source.linkIsQuestion ? [] : parts.length > 0 ? parts : [intake.ts]
  const said = { channel: intake.channel, ts, authorId: source.authorId ?? null }
  return (await deps.own?.(said)) ?? false
}

function findCard(
  deps: HqExternalCardDeps,
  intake: HqIntake,
  includeDone: boolean,
  folded?: string[]
) {
  let first: { id: string; card: HqIntake; refId: string | null } | null = null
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
        return { id: item.id, card, refId: item.refId }
      }
      if (card.sent || card.taken) {
        continue
      }
      if (first) {
        folded.push(item.id)
      } else {
        first = { id: item.id, card, refId: item.refId }
      }
    }
  }
  return first
}

/** Rebuild only a single verified event. Never carry over an old route or other account's text. */
async function refreshClickUpCard(
  deps: HqExternalCardDeps,
  intake: HqIntake,
  prior: NonNullable<ReturnType<typeof findCard>>,
  current: () => boolean
): Promise<HqExternalCardOutcome> {
  const { card } = prior
  if (card.sent || card.taken || card.waitingReview || card.pasted || card.notMine?.length) {
    return 'kept'
  }
  if (card.sourceAccount) {
    return card.sourceAccount === intake.sourceAccount ? 'kept' : 'unverified'
  }
  if (
    !current() ||
    !intake.sourceAccount ||
    card.sourceScope ||
    card.route?.scope ||
    card.channel !== 'clickup' ||
    card.ts !== intake.ts ||
    card.permalink !== intake.permalink ||
    hqClickUpCardIds(intake.permalink).length !== 1 ||
    !intake.at ||
    card.at !== intake.at ||
    card.author !== intake.author
  ) {
    return 'unverified'
  }
  const room = await deps.scopeOf?.(intake).catch(() => null)
  if (!current() || room?.currentSource?.() === false) {
    return 'unverified'
  }
  const open = findCard(deps, intake, false)
  if (open?.id !== prior.id || open.refId !== prior.refId) {
    return 'kept'
  }
  const marked = { ...intake, ...hqExternalHandMark(intake, open.card) }
  deps.rewrite(
    open.id,
    hqIntakeBellItem(
      room
        ? { ...marked, sourceScope: room.key }
        : { ...marked, summary: 'Confirm the source room before choosing a chat.' }
    )
  )
  return 'updated'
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
  const ours = options.via === 'agent' && hqNamesNoMessage(intake.ts)
  if (ours || (await isOwn(deps, intake, source))) {
    return 'own'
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
  judged: Set<string>,
  refreshOnly = false
): Promise<HqExternalCardOutcome> {
  const intake = hqExternalIntake(source)
  if (!intake) {
    return 'no-ref'
  }
  const prior = findCard(deps, intake, !refreshOnly)
  if (prior && intake.channel === 'clickup' && source.current) {
    return refreshClickUpCard(deps, intake, prior, source.current)
  }
  const version = checkKey(intake, null, source.parentText)
  if (refreshOnly || prior || judged.has(version)) {
    return 'kept'
  }
  if (await isOwn(deps, intake, source)) {
    return 'own'
  }
  const readScope = () => deps.scopeOf?.(intake).catch(() => null)
  const scoped = typeof route === 'function'
  const room = scoped && intake.sourceAccount ? await readScope() : null
  if (source.current?.() === false) {
    return 'unverified'
  }
  if (scoped && !room) {
    if (findCard(deps, intake, true)) {
      return 'kept'
    }
    deps.add(
      hqIntakeBellItem({
        ...intake,
        ...hqExternalHandMark(intake),
        summary: 'Confirm the source room before choosing a chat.'
      })
    )
    return 'added'
  }
  if (room) {
    intake.sourceScope = room.key
  }
  const work = await isWork(deps, intake, null, source.parentText, source.current)
  if (room && (await readScope())?.key !== room.key) {
    return 'check-failed'
  }
  if (source.current?.() === false) {
    return 'unverified'
  }
  if (judged.has(version) || findCard(deps, intake, true)) {
    return 'kept'
  }
  Object.assign(intake, hqExternalHandMark(intake))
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
  const current = source.current
  const triage = intake.channel === 'clickup' && !pick && room?.dmHistory && !room.watchedLead
  if (triage && deps.triage && current?.()) {
    const route = { ...hqUnassigned('No active chat for this comment'), scope: room.key }
    const sent = await deps.triage({ ...intake, route }, current).catch(() => null)
    const open = findCard(deps, intake, false)
    // Why the open card: a receipt may have settled it while the queued send was coming back; and a card
    // no chat took only gains the reason, it stays the owner's to place.
    const next = sent?.sent
      ? { ...sent, aiVia: 'forward' as const }
      : sent?.deliveryPending
        ? sent.noChat && open?.card.deliveryPending && sent
        : sent?.noChat?.stop && open && { ...open.card, noChat: sent.noChat }
    if (
      next &&
      current() &&
      open &&
      open.card.text === intake.text &&
      open.card.sourceAccount === intake.sourceAccount &&
      open.card.sourceScope === intake.sourceScope &&
      !open.card.sent &&
      !open.card.taken &&
      !open.card.waitingReview
    ) {
      deps.rewrite(open.id, hqIntakeBellItem(next))
    }
  }
  return 'added'
}
