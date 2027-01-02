// Custom build (oge-view): the open cards as OGE groups and addresses them. Pure and only for showing: the
// inbox rows stay as they are, so switching back needs no undo.
import { hqDmParts, hqJoinDm } from '../../shared/hq-dm-burst-parts'
import { isIncomingReview } from '../../shared/hq-incoming-review'
import type { HqRoute } from '../../shared/hq-router'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  hqIntakeHasNoSlackMessage,
  hqIntakeIsRouterCard,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import { hqIsExternalChannel } from '../../shared/hq-intake-external'
import {
  ogeLastAt,
  type OgeAnswer,
  type OgeChatOpen,
  type OgeHint,
  type OgeHints,
  type OgeTalk,
  type OgeWhy
} from '../../shared/oge-answer'
import type { PulseInboxItem } from '../../shared/pulse-types'
import { hqCaseAskedAt } from '../../shared/hq-one-case-news'
import { OGE_FOLDS } from './oge-folds'
import { keepNewOgeRef, type OgeViewPolicy } from './oge-routing-policy'

type Card = { item: PulseInboxItem; intake: HqIntake }
type PolicyDecision = { revision: string; createdAt: number }

const policyDecisions = new WeakMap<PulseInboxItem, PolicyDecision>()

export const ogePolicyDecision = (item: PulseInboxItem): PolicyDecision | undefined =>
  policyDecisions.get(item)

/** GitLab and ClickUp; a letter, a note and pasted text are not in OGE's talks. */
const isComment = ({ channel }: HqIntake): boolean =>
  hqIsExternalChannel(channel) && channel !== 'gmail'

/** A card still waiting for the owner; one already with a chat, on review or marked 🆕 stays as it is. */
function cardOf(item: PulseInboxItem): Card | null {
  if (item.kind !== HQ_INTAKE_KIND || item.doneAt !== null || isIncomingReview(item)) {
    return null
  }
  const intake = readHqIntake(item.refId)
  return intake &&
    !intake.sent &&
    !intake.taken &&
    !intake.deliveryPending &&
    !intake.waitingReview &&
    !intake.noChat?.wait &&
    !intake.newMark &&
    !intake.conversationId &&
    (!hqIntakeHasNoSlackMessage(intake) || isComment(intake))
    ? { item, intake }
    : null
}

/** Null for a card in two talks: it stands alone. */
function talksByCard(talks: readonly OgeTalk[]): Map<string, OgeTalk | null> {
  const byCard = new Map<string, OgeTalk | null>()
  for (const talk of talks) {
    for (const id of new Set(talk.cards)) {
      byCard.set(id, byCard.has(id) ? null : talk)
    }
  }
  return byCard
}

function foldKey({ item, intake }: Card, talk: OgeTalk | null | undefined): string {
  // Never the name: two people can share one, and an unread author is «Someone».
  const author = intake.authorSlackId ?? intake.authorId
  // Why notMine: who refused one message has not refused the others.
  return OGE_FOLDS && talk && author && !intake.notMine
    ? JSON.stringify([
        talk.id,
        intake.channel,
        author,
        // Why: a GitLab username belongs to one server.
        isComment(intake) ? intake.permalink?.split('/')[2] : null,
        // Why: the Router page lists only its own cards; under a mention a 👾 would leave it.
        hqIntakeIsRouterCard(intake),
        intake.sourceAccount,
        intake.sourceScope
      ])
    : item.id
}

/** When the card first came: a request that joined it later moved its row's time, not its place in a pile. */
function cameAt({ item, intake }: Card): number {
  if (hqCaseAskedAt(intake) === null) {
    return item.createdAt
  }
  const own = hqDmParts(intake).filter((part) => !part.joined)
  return Math.min(
    item.createdAt,
    ...(own.length ? [Math.max(...own.map((part) => part.dmSeenAt ?? part.at))] : [])
  )
}

const messageIds = ({ intake }: Card): string[] => [intake.ts, ...(intake.more ?? [])]

/** Cards of one key, oldest first, as the piles to show. */
function piles(cards: Card[], hints: OgeHints): Card[][] {
  const exact = new Set(
    cards.flatMap(({ item }) => (hints[item.id]?.trust === 'exact' ? [hints[item.id].chat] : []))
  )
  if (exact.size > 1) {
    return cards.map((card) => [card])
  }
  const pile: Card[] = []
  const alone: Card[][] = []
  const seen = new Set<string>()
  for (const card of cards) {
    // Why: a message in both cards would be joined twice, and the reader drops such parts.
    if (messageIds(card).some((ts) => seen.has(ts))) {
      alone.push([card])
      continue
    }
    messageIds(card).forEach((ts) => seen.add(ts))
    pile.push(card)
  }
  return [pile, ...alone]
}

function joined([head, ...rest]: Card[]): HqIntake {
  if (rest.length === 0) {
    return head.intake
  }
  const later = rest.flatMap(({ intake }) => hqDmParts(intake)).sort((a, b) => a.at - b.at)
  const {
    byHand: _hand,
    noStart: _start,
    ...intake
  } = hqJoinDm([...hqDmParts(head.intake), ...later])
  const all = [head, ...rest].map((card) => card.intake)
  return {
    ...intake,
    ...(all.some((one) => one.byHand) ? { byHand: true as const } : {}),
    ...(all.every((one) => one.noStart) ? { noStart: true as const } : {})
  }
}

function hintOf(pile: Card[], hints: OgeHints): OgeHint | null {
  const found = pile.flatMap(({ item }) => hints[item.id] ?? [])
  return (
    found.find((hint) => hint.trust === 'exact') ??
    found.find((hint) => hint.trust === 'hint') ??
    found[0] ??
    null
  )
}

/** OGE's address over the router's, which stays the first alternative; null keeps the router's. */
function routeTo(intake: HqIntake, hint: OgeHint | null, closed: boolean): HqRoute | null {
  const chat = hint?.trust === 'sort' ? null : hint?.chat
  const old = intake.route
  // Why GitLab: such a card has no room to check OGE's address against (hqRouterAdmission).
  if (closed || hint?.work || intake.channel === 'gitlab') {
    return null
  }
  if (!hint || !chat || old?.target === chat || intake.notMine?.some((no) => no.chat === chat)) {
    return null
  }
  const { repoId = null, worktreeId = null } = old ?? {}
  const before =
    old && old.target !== 'new'
      ? [{ sessionId: old.target, title: old.targetTitle ?? old.target, repoId, worktreeId }]
      : []
  return {
    target: chat,
    targetTitle: hint.name,
    repoId: null,
    worktreeId: null,
    project: null,
    level: 'worker',
    how: hint.trust === 'exact' ? 'ref' : 'model',
    why: hint.trust === 'exact' ? 'OGE: a record names this chat' : 'OGE: a guess',
    auto: false,
    ...(hint.trust === 'exact' ? { exact: true } : {}),
    ...(hint.trust === 'hint' ? { guessedChat: true } : {}),
    alternatives: [
      ...before,
      ...(old?.alternatives ?? []).filter((other) => other.sessionId !== chat)
    ],
    ...(old?.dmContext ? { dmContext: old.dmContext } : {}),
    confidence: null,
    model: null
  }
}

function drawn(
  pile: Card[],
  hints: OgeHints,
  talk: OgeTalk | null,
  isOpen: OgeChatOpen,
  policy: OgeViewPolicy | null
): PulseInboxItem {
  const head = pile[0].item
  const hint = hintOf(pile, hints)
  if (!hint && !talk) {
    return head
  }
  const intake = joined(pile)
  // Why asked here: OGE's file is older than this moment, and it names no work it does not know.
  const chatOpen = hint?.chat ? isOpen(hint.chat) : null
  const route = routeTo(intake, hint, chatOpen === false)
  const item: PulseInboxItem = {
    ...head,
    // Why the pile's newest: a request that lifted another of its cards must pop this one.
    createdAt: Math.max(...pile.map((card) => card.item.createdAt)),
    engine: {
      kind: 'oge',
      members: pile.map(({ item: { id, refId } }) => ({ id, refId })),
      chat: hint?.chat ?? null,
      trust: hint?.trust ?? null,
      needs: talk?.needs ?? 'unsure',
      ...(hint?.work && chatOpen !== true ? { work: hint.work } : {}),
      ...(chatOpen === false ? { closed: true as const } : {}),
      lastAt: Math.max(...pile.flatMap((card) => [card.item.createdAt, card.intake.lastAt ?? 0]))
    }
  }
  if (policy && pile.length === 1 && route && hint && chatOpen === true) {
    const refId = keepNewOgeRef(head, intake, hint, policy)
    if (refId) {
      item.refId = refId
      policyDecisions.set(item, { revision: policy.revision, createdAt: head.createdAt })
      return item
    }
  }
  if (pile.length === 1 && !route) {
    return item
  }
  const card = route ? { ...intake, route } : intake
  const { title, body: short, refId } = hqIntakeBellItem(card)
  // Why whole: Skip and Done close every row of the pile, so each must be there to read.
  const body =
    pile.length > 1 ? `${hqIntakeBellItem({ ...card, text: '' }).body ?? ''}${intake.text}` : short
  const readAt = pile.every((card) => card.item.readAt !== null) ? head.readAt : null
  return { ...item, title, body: body ?? null, refId: refId ?? null, readAt }
}

/**
 * `rows` as the owner sees them; `answer` null is the old router. `open` is every open incoming card when
 * `rows` is a narrower read: a card folded into one outside `rows` brings that one in, never disappears.
 */
export function ogeView(
  rows: PulseInboxItem[],
  answer: OgeAnswer | null,
  open: readonly PulseInboxItem[] = rows,
  isOpen: OgeChatOpen = () => null,
  policy: OgeViewPolicy | null = null
): { rows: PulseInboxItem[]; why: OgeWhy | null } {
  if (!answer?.ok) {
    return { rows, why: answer?.why ?? null }
  }
  const talks = talksByCard(answer.talks)
  const byKey = new Map<string, Card[]>()
  // Why by the card's own time, not the message's: a late-found older message must not take the head's place.
  const cards = open.toReversed().flatMap((item) => cardOf(item) ?? [])
  for (const card of cards.sort((a, b) => cameAt(a) - cameAt(b))) {
    const key = foldKey(card, talks.get(card.item.id))
    byKey.set(key, [...(byKey.get(key) ?? []), card])
  }
  const seenAs = new Map<string, PulseInboxItem>()
  for (const cards of byKey.values()) {
    for (const pile of piles(cards, answer.hints)) {
      const item = drawn(pile, answer.hints, talks.get(pile[0].item.id) ?? null, isOpen, policy)
      pile.forEach((card) => seenAs.set(card.item.id, item))
    }
  }
  const seen = new Map(rows.map((row) => seenAs.get(row.id) ?? row).map((item) => [item.id, item]))
  const urgent = (item: PulseInboxItem): number => Number(item.urgency === 'urgent')
  return {
    // The inbox's own order, by the newest message of a card.
    rows: [...seen.values()].sort((a, b) => urgent(b) - urgent(a) || ogeLastAt(b) - ogeLastAt(a)),
    why: null
  }
}
