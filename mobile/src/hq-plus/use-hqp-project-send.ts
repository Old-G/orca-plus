// Custom build (hq-send-to-project): the «→ project» part of one card: which projects it offers, what each
// would do, and where the press stands.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { isIncomingReview } from '../../../src/shared/hq-incoming-review'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import type { HqRouteProject } from '../../../src/shared/hq-router-projects'
import {
  HQ_INTAKE_KIND,
  hqIntakeHasNoSlackMessage,
  readHqIntake
} from '../../../src/shared/hq-slack-intake'
import { readLeadStates, type HqpLeadState } from './hq-card-to-project-calls'
import { HqpCardSettling } from './hqp-card-settling'
import {
  CHECK_EVERY_MS,
  hqpChecksOver,
  hqpProjectSendLocks,
  hqpProjectSendsOf,
  hqpSendOnCard,
  type HqpPressedCard,
  type HqpProjectPress,
  type HqpProjectSend
} from './hqp-project-sends'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'

type Offer = {
  projects: HqRouteProject[]
  /** A send no answer came for, maybe made before this page was opened. */
  pending: boolean
}

/** The projects a card may go to; null for a card no project can take. */
export function hqpProjectOffer(card: HqPlusCard): Offer | null {
  const item = card.inbox
  if (!card.open || item?.kind !== HQ_INTAKE_KIND || isIncomingReview(item)) {
    return null
  }
  const intake = readHqIntake(item.refId)
  const projects = intake?.route?.projects ?? []
  // Why the channel: the Mac sends on only what came from Slack or ClickUp.
  const takes =
    intake && (intake.channel === 'clickup' || !hqIntakeHasNoSlackMessage(intake)) && !intake.taken
  return takes && !intake.sent && projects.length > 0
    ? { projects, pending: !!intake.deliveryPending }
    : null
}

export function hqpPressedCardOf(card: HqPlusCard): HqpPressedCard | null {
  const item = card.open ? card.inbox : null
  return item?.kind === HQ_INTAKE_KIND && item.refId
    ? { id: item.id, refId: item.refId, createdAt: item.createdAt }
    : null
}

export type HqpProjectPart = {
  projects: HqRouteProject[]
  send: HqpProjectSend | undefined
  /** The projects may be pressed. */
  free: boolean
  /** A send with no answer yet that this page asks about no more, or never did. */
  unasked: boolean
  /** The Mac says the card is on its way by a send this page has no answer about. */
  pending: boolean
  stateOf: (slug: string) => HqpLeadState | undefined
  press: (slug: string) => void
  check: () => void
}

/** A card left while its send was open must show it when it is opened again. */
export function hqpHasProjectSend(
  settling: HqpCardSettling | undefined,
  card: HqPlusCard
): boolean {
  const ref = hqpPressedCardOf(card)
  return !!settling && !!hqpSendOnCard(hqpProjectSendsOf(settling).get(ref?.id), ref).send
}

export function useHqpProjectSend(
  ctx: HqpFeedContext,
  whole: HqPlusCard,
  acting: HqPlusCard,
  /** The card is drawn open, so what its projects would do is worth asking. */
  shown: boolean
) {
  const [own] = useState(() => new HqpCardSettling())
  const settling = ctx.settling ?? own
  const sends = hqpProjectSendsOf(settling)
  const { client, onChanged } = ctx
  const offer = hqpProjectOffer(acting)
  const ref = hqpPressedCardOf(acting)
  const id = ref?.id
  const read = (): HqpProjectSend | undefined => sends.get(id)
  const raw = useSyncExternalStore(sends.subscribe, read, read)
  const { send, free } = hqpSendOnCard(raw, ref)
  const [states, setStates] = useState<HqpLeadState[] | 'old' | 'unknown' | null>(null)

  const refId = ref?.refId
  const slugs = offer?.projects.map(({ slug }) => slug).join('\n')
  const refused = send?.kind === 'refused' ? send : null
  useEffect(() => {
    if (!shown || !client || !id || !refId || !slugs) {
      return
    }
    let live = true
    void readLeadStates(client, slugs.split('\n'), { id, refId }).then((read) => {
      if (live) {
        setStates(read)
      }
    })
    return () => {
      live = false
    }
    // Why a refusal too: what stood in the way changes the hint.
  }, [shown, client, id, refId, slugs, refused])

  const closedId = acting.open ? undefined : acting.inbox?.id
  useEffect(() => {
    if (closedId) {
      sends.forget(closedId)
    }
  }, [closedId, sends])

  const checking = raw?.kind === 'checking' && !raw.asking && !hqpChecksOver(raw) ? raw : null
  useEffect(() => {
    if (!checking || !client) {
      return
    }
    const timer = setTimeout(() => {
      void sends.check(client, checking).then((answered) => answered && onChanged())
    }, CHECK_EVERY_MS)
    return () => clearTimeout(timer)
  }, [checking, client, sends, onChanged])

  const pressOf = (slug: string, card: HqpPressedCard): HqpProjectPress => {
    const hold = settling.of(whole, null)
    return { slug, card, leave: () => void (hold.begin() && hold.end(null)) }
  }
  const known = Array.isArray(states) ? states : []
  // Why nothing before the first answer: an old Mac has no such button, and none may flash there.
  const able = !!states && states !== 'old' && !known.some(({ reason }) => reason === 'unsupported')
  // Why the exact card: an answer to an older press says nothing of a send made elsewhere since.
  const answered =
    send?.kind === 'sending' ||
    send?.kind === 'checking' ||
    send?.card.refId === ref?.refId ||
    // Why: a check must not put «no record» over what is known to have gone in part.
    (send?.kind === 'partial' && !free)
  const pending = !!offer?.pending && !(send && answered)
  const part: HqpProjectPart | null =
    ref && ((offer && able) || send)
      ? {
          projects: (able && offer?.projects) || [],
          send,
          free: free && !pending,
          pending,
          unasked: pending || (!!send && hqpChecksOver(send)),
          stateOf: (slug) => known.find((state) => state.slug === slug),
          press: (slug) => {
            // Why asked now: another button of this card may be on its way since the last draw.
            if (client && !settling.begun(whole)) {
              void sends.press(client, pressOf(slug, ref)).then(onChanged)
            }
          },
          check: () => {
            const slug = offer?.projects[0]?.slug ?? send?.slug
            if (client && slug) {
              void sends
                .check(client, { ...pressOf(slug, ref), unnamed: true })
                .then((answered) => answered && onChanged())
            }
          }
        }
      : null
  return {
    part,
    /** Read at the press, not at the draw: two taps in one frame are two presses. */
    locked: () => hqpProjectSendLocks(sends.get(id)),
    busy: hqpProjectSendLocks(raw)
  }
}
