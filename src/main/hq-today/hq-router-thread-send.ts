// Custom build (hq-router, owner 22.12): a person's message in a thread whose chat is known for certain goes
// to that chat without «Send», as a 👾 does. A guess, a hint and a card he already saw routed keep «Send».
import type { HqRoute } from '../../shared/hq-router'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hqRouterLogKey } from './hq-intake-close-route'
import { answersWaiting } from './hq-intake-answers'
import { withSendFirst } from './hq-router-auto-gate'
import { sendFirstCard } from './hq-router-send-first'
import { hqIntakeMessages } from './hq-router-taken'
import type { HqSlackIntakeDeps } from './hq-slack-intake'
import { hqForwarderMayTake } from './hq-slack-request-cards'

type ThreadCard = HqIntake & { route: HqRoute }

/** The thread itself names the chat: no guess, no question to the owner, no other chat in the evidence. */
function exactThread(card: HqIntake): card is ThreadCard {
  const { route } = card
  return (
    card.via === 'mention' &&
    !!card.threadTs &&
    card.threadTs !== card.ts &&
    route?.how === 'thread' &&
    !route.manual &&
    !route.guessedChat &&
    !card.sent &&
    !card.taken &&
    !card.deliveryPending &&
    !card.notMine?.length &&
    withSendFirst(route, true, {}).sendFirst === true
  )
}

/** Our own messages in the thread name no chat but the card's. An anchor not read, or two chats, is no proof. */
export function hqThreadAnchorAgrees(
  runtime: Pick<OrcaRuntimeService, 'pulseRouterAnchor'>,
  card: HqIntake
): boolean {
  const { channel, threadTs, venue, authorSlackId: authorId } = card
  // Why the last line: a message of ours between the lines of a burst counts too.
  const ts = card.more?.at(-1) ?? card.ts
  const hint = runtime
    .pulseRouterAnchor()
    .fresh({ channel, ts, threadTs, venue, authorId, at: card.lastAt ?? card.at }, Date.now())
  return hint?.ok ? hint.target === card.route?.target : !!hint && hint.reason !== 'two-chats'
}

/** Keeps the sent card in the feed now, over the open row it came from. */
export function keepSentCard(
  runtime: Pick<OrcaRuntimeService, 'pulseListInbox' | 'pulseSetInboxCard' | 'pulseAddInboxItem'>,
  card: HqIntake
): void {
  const item = hqIntakeBellItem(card)
  const row = runtime
    .pulseListInbox(false, { kind: HQ_INTAKE_KIND })
    .find((open) => open.dedupeKey === item.dedupeKey)
  if (row) {
    runtime.pulseSetInboxCard(row.id, {
      title: item.title,
      body: item.body ?? null,
      refId: item.refId ?? null
    })
  } else {
    runtime.pulseAddInboxItem({ ...item, kind: HQ_INTAKE_KIND })
  }
}

/** Why the raised card: one already up with its route waits for the owner, so an upgrade or a new Lead
 *  never sends the old cards of the feed all at once. */
export function hqThreadSends(
  deps: Pick<HqSlackIntakeDeps, 'sendFirst' | 'threadSends'>,
  card: HqIntake | undefined,
  raised: string | null | undefined
): card is ThreadCard {
  return (
    !!deps.sendFirst &&
    !!card &&
    exactThread(card) &&
    !readHqIntake(raised ?? null)?.route &&
    deps.threadSends?.(card) === true
  )
}

/** Nobody has the message yet: not the owner's click, not a chat, not the forwarder of answers. */
function stillFree(deps: HqSlackIntakeDeps, key: string, card: HqIntake): boolean {
  const answers = deps.answers?.() ?? []
  const [, ...tail] = hqIntakeMessages(card)
  return (
    deps.threadSends?.(card) === true &&
    deps.sendFirst?.logOpen?.(hqRouterLogKey(card)) === true &&
    !deps.handled?.().has(key) &&
    !(deps.dmWaitings?.() ?? []).some((waiting) => hqForwarderMayTake(card, waiting)) &&
    hqIntakeMessages(card).every(
      ({ ts }) =>
        !deps.ownerChoice?.({ ...card, ts }) &&
        !deps.aiHas?.({ ...card, ts }) &&
        !answersWaiting({ ...card, ts }, answers, { loose: false })
    ) &&
    tail.every((message) => !deps.sendFirst?.sends(hqRouterLogKey(message)).length)
  )
}

/** The poll's part, before send-first: from there on the card is followed as any the router sent. */
export async function sendThreadCards(
  deps: HqSlackIntakeDeps,
  cards: Map<string, HqIntake>,
  raised: ReadonlyMap<string, string | null>,
  upgraded: Set<string>,
  skip: ReadonlySet<string>
): Promise<void> {
  const sender = deps.sendFirst
  if (!sender) {
    return
  }
  for (const [key, card] of cards) {
    // Why the pending turn here only: the send claims one itself before its last check.
    if (skip.has(key) || !hqThreadSends(deps, card, raised.get(key)) || deps.pendingTurn?.(card)) {
      continue
    }
    const logKey = hqRouterLogKey(card)
    // Why: a poll that sent it but never saved the card — the record has the send, so nothing goes twice.
    const known = sender.sends(logKey).length > 0
    if (!known && !stillFree(deps, key, card)) {
      continue
    }
    const sent = await sendFirstCard(
      { ...card, route: { ...card.route, sendFirst: true } },
      sender,
      (outcome) => deps.noteMark?.(key, `${outcome} (known thread)`),
      () => stillFree(deps, key, card)
    )
    cards.set(key, sent)
    upgraded.add(key)
    if (sent.sent) {
      deps.keepSent?.(sent)
    }
  }
}
