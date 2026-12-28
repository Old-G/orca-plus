// The chat a thread's answer goes to: the one whose message of ours it answers, or the chat that carries
// that one on. The card's route and the check of its «Send» both ask here, so neither refuses the other's.
import { HQ_JOURNAL_ALL_ROOMS, type HqSession } from '../../shared/hq-journal'
import type { HqRoute } from '../../shared/hq-router'
import { hqWordsToSend } from '../../shared/hq-meeting-summary'
import { hqRouterLinkedMessage, hqRouterRefs } from '../../shared/hq-router-refs'
import type { HqIntake } from '../../shared/hq-slack-intake'
import { hqPlanLeadPassedOn, hqPlanLeadRefsOf } from '../hq-journal/hq-lead-plan-line'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { routerPlainSession, routerReopenable, routerWorkSession } from './hq-router-chats'
import { cardBinding, hqChatSession } from './hq-router-hq-chat'
import { routerRepo, type HqRouterScope } from './hq-router-scope'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

type CardPlace = Pick<
  HqIntakeDraft,
  'channel' | 'ts' | 'threadTs' | 'venue' | 'authorSlackId' | 'at' | 'links' | 'newMark'
> &
  Pick<HqIntake, 'lastTs' | 'lastAt'>

export type HqThreadAddress = {
  session: HqSession
  otherWork: boolean
  /** Our message they answer. */
  askedTs: string
  /** It is closed and nobody carries it on: only the owner's «Send» brings it back. */
  reopen: boolean
  why: string
}

export const anchorLookup = (card: CardPlace) => ({
  channel: card.channel,
  ts: card.ts,
  threadTs: card.threadTs,
  venue: card.venue,
  authorId: card.authorSlackId,
  at: card.at
})

/** Whose message of ours the card links, when it is not the one at `askedTs`. */
function linkedOther(runtime: OrcaRuntimeService, card: CardPlace, askedTs: string | undefined) {
  const linked = hqRouterLinkedMessage(card.links)
  return linked?.channel === card.channel && linked.ts !== askedTs
    ? runtime.pulseRouter().binding({ channel: card.channel, threadTs: null, linked, at: card.at })
    : null
}

/** A chat picked by the thread or the anchor waits for «Send» when the answer links another chat's message. */
export function heldForLink(runtime: OrcaRuntimeService, card: CardPlace, route: HqRoute): HqRoute {
  if (
    card.newMark ||
    route.target === 'new' ||
    (route.how !== 'thread' && route.how !== 'anchor')
  ) {
    return route
  }
  const asked = runtime.pulseRouterAnchor().fresh(anchorLookup(card), Date.now())?.anchor
  const linked = linkedOther(runtime, card, asked?.ts)
  if (
    !linked ||
    linked.chat === route.target ||
    linked.task === route.target ||
    cardBinding(runtime, card)?.source === 'choice'
  ) {
    return route
  }
  return {
    ...route,
    auto: false,
    autoClass: null,
    sendFirst: undefined,
    askFirst: true,
    guessedChat: true,
    why: `${route.why} — check: the message it links came from another chat`
  }
}

/** The owner's own choice for the thread, else who asked, also closed when nobody carries it on; null when
 *  neither is a chat of this room or of HQ. */
export function threadAddress(
  runtime: OrcaRuntimeService,
  scope: HqRouterScope,
  card: CardPlace,
  plans: ReadonlyMap<string, string>
): HqThreadAddress | null {
  if (card.newMark || !card.threadTs || card.threadTs === card.ts) {
    return null
  }
  // Why fresh: the hint kept from the mark may name a chat that has handed its work on since.
  // Why the last message: a card of several routes by its last one, and its «Send» must agree.
  const last = { ...card, ts: card.lastTs ?? card.ts, at: card.lastAt ?? card.at }
  const hint = runtime.pulseRouterAnchor().fresh(anchorLookup(last), Date.now())
  if (!hint?.ok || hint.anchor.via !== 'thread') {
    return null
  }
  const chosen = cardBinding(runtime, card)
  // Why above who asked: the owner said whose thread this is.
  const byOwner = chosen?.source === 'choice' ? chosen.chat : null
  // Why: a link to another message of ours says which one they answer; the newest is then no address.
  if (!byOwner && linkedOther(runtime, card, hint.anchor.ts)) {
    return null
  }
  const inPlace = (id: string): boolean => {
    const room = runtime.pulseGetSession(id)?.workspace
    return room === scope.room || room === HQ_JOURNAL_ALL_ROOMS
  }
  const session = runtime.pulseGetSession(byOwner ?? hint.target)
  if (!session) {
    return null
  }
  // Why not of other work: the answer stays with that work's chat.
  const reopen =
    hint.revive &&
    !hint.otherWork &&
    session.sessionId === hint.target &&
    routerReopenable(runtime, scope, session)
  const open =
    !hint.revive &&
    (session.workspace === HQ_JOURNAL_ALL_ROOMS
      ? !scope.watchedLead && !!hqChatSession(runtime, session.sessionId)
      : routerWorkSession(runtime, scope, session) || routerPlainSession(runtime, scope, session))
  if (
    (!open && !reopen) ||
    (!byOwner && !hint.chain.every((step) => inPlace(step.chat))) ||
    hqPlanLeadPassedOn(hqPlanLeadRefsOf(plans), session)
  ) {
    return null
  }
  return {
    session,
    otherWork: !byOwner && hint.otherWork === true,
    askedTs: hint.anchor.ts,
    reopen,
    why: byOwner ? 'You chose this chat for the thread' : hint.why
  }
}

const GUESSED: ReadonlySet<HqRoute['how']> = new Set(['model', 'topic', 'topics'])

const refsOf = (text: string): string[] => {
  const { tasks, mrs, branches } = hqRouterRefs(text)
  return [...tasks, ...mrs.map((mr) => `!${mr}`), ...branches]
}

/** The answer itself names one task, MR or branch, and the thread, read up to the answer, names no other:
 *  only then may that work's chat take the answer from who asked. */
export function answerNamesWork(
  draft: Pick<HqIntakeDraft, 'ts' | 'text' | 'links' | 'ownerTasks'>,
  thread: readonly { ts: string; text: string }[] | null | undefined
): boolean {
  const named = refsOf([hqWordsToSend(draft), ...draft.links].join('\n'))
  return (
    named.length === 1 &&
    !!thread?.some(({ ts }) => ts === draft.ts) &&
    thread.every(({ text }) => refsOf(text).every((ref) => ref === named[0]))
  )
}

type RouteChoice = HqRoute['alternatives'][number]

/** Who asked, as a choice on the card. */
export function askerChoice(runtime: OrcaRuntimeService, session: HqSession): RouteChoice {
  const hq = session.workspace === HQ_JOURNAL_ALL_ROOMS
  return {
    sessionId: session.sessionId,
    title: hq
      ? `HQ · ${session.sessionId.slice(0, 8)}`
      : runtime.openedAgentSessionRecordStore()?.getRecord(session.sessionId)?.conversationName ||
        session.address ||
        session.sessionId,
    repoId: hq ? null : routerRepo(session.worktreeId),
    worktreeId: session.worktreeId || null
  }
}

/** Another chat takes the answer: who asked stays the first other choice on the card. */
export function withAskerKept(route: HqRoute, asker: RouteChoice): HqRoute {
  return {
    ...route,
    alternatives: [
      asker,
      ...route.alternatives.filter((other) => other.sessionId !== asker.sessionId)
    ].slice(0, 2)
  }
}

/** The route with the thread's address as its target; it waits for the owner's «Send», the route's own
 *  pick stays as an alternative. A route that already goes there keeps how it goes, and a chat the thread is
 *  bound to is not displaced by a one-off chat of its own work. */
export function withThreadAddress(
  runtime: OrcaRuntimeService,
  route: HqRoute,
  address: HqThreadAddress | null,
  namesWork: boolean
): HqRoute {
  if (!address || (route.target === address.session.sessionId && !address.otherWork)) {
    return route
  }
  const { session, why } = address
  const asker = askerChoice(runtime, session)
  // Why: an open chat the thread is bound to or the answer itself names goes on with the work; a guess gives way.
  if (
    address.reopen &&
    route.target !== 'new' &&
    !GUESSED.has(route.how) &&
    (route.how !== 'ref' || namesWork)
  ) {
    return withAskerKept(route, asker)
  }
  const role = runtime.pulseRouter().roleOf(session.sessionId)
  // Why: a one-off chat asks for the work the thread is already bound to; that work's chat keeps the answer,
  // and the anchor naming the one-off chat still holds the send (conflictsWithThread).
  if (address.otherWork && route.how === 'thread' && route.target !== 'new') {
    return route.target === session.sessionId
      ? route
      : { ...withAskerKept(route, asker), waitsForSend: true }
  }
  const before =
    route.target === 'new'
      ? []
      : [
          {
            sessionId: route.target,
            title: route.targetTitle ?? route.target,
            repoId: route.repoId,
            worktreeId: route.worktreeId ?? null
          }
        ]
  return {
    ...route,
    target: session.sessionId,
    targetTitle: asker.title,
    repoId: asker.repoId,
    worktreeId: asker.worktreeId,
    project: session.project,
    level: role === 'lead' || role === 'sublead' ? 'lead' : 'worker',
    how: 'anchor',
    why,
    auto: false,
    autoClass: null,
    sendFirst: undefined,
    guessedChat: undefined,
    ...(address.reopen ? { reopen: true } : {}),
    anchor: { target: session.sessionId, why },
    alternatives: [...before, ...route.alternatives]
      .filter((other) => other.sessionId !== session.sessionId)
      .slice(0, 2),
    confidence: null,
    model: null
  }
}

/** The route marked exact when its target is proved: the chat of the message they answer, the owner's own
 *  choice for the thread, or the one chat of the task they name. Anything else is a guess. */
export function withExact(
  runtime: OrcaRuntimeService,
  card: CardPlace,
  route: HqRoute,
  asked: HqThreadAddress | null
): HqRoute {
  const chosen = card.newMark ? null : cardBinding(runtime, card)
  const exact =
    route.target !== 'new' &&
    !route.guessedChat &&
    (route.target === asked?.session.sessionId ||
      (chosen?.source === 'choice' && route.target === chosen.chat) ||
      route.autoClass === 'single-ref')
  return { ...route, exact: exact || undefined }
}
