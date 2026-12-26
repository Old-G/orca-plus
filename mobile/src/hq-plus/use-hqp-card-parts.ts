// Custom build (hq-send-to-project): where each project's part of a card stands. The Mac keeps the record,
// so the phone only asks: after every press, and again while a lead has yet to take its part.
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react'
import { hqIntakeContent } from '../../../src/shared/hq-intake-content'
import { HQ_SEND_ON_ITS_WAY, type HqCardPart } from '../../../src/shared/hq-send-to-project'
import { readHqIntake } from '../../../src/shared/hq-slack-intake'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  leaveCardPart,
  readCardParts,
  sendCardToProjects,
  type HqpPartsOutcome
} from './hq-card-parts-calls'
import { hqpCardPartsStatesOf, hqpPartsHold, type HqpPartsSaid } from './hqp-card-parts-states'
import { HQP_OFFLINE, HQP_UNCONFIRMED, HqpCardSettling } from './hqp-card-settling'
import type { HqpPressedCard } from './hqp-project-sends'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import { hqpPressedCardOf, hqpProjectOffer } from './use-hqp-project-send'

const ASK_EVERY_MS = 10_000
/** The Mac reads the thread before it notes a first send, so an earlier «no parts» may be too early. */
const UNSENT_AFTER_MS = 30_000

export type HqpCardParts = {
  /** Null on a card that is not out to several projects, or on a Mac that cannot say. */
  parts: readonly HqCardPart[] | null
  said: HqpPartsSaid | null
  busy: boolean
  /** The Mac said it knows of parts, so the card may be sent to several projects. */
  able: boolean
  /** The message as it is now: marks made on other words must not go with these. */
  message: string | undefined
  sendTo: (slugs: readonly string[]) => void
  sendAgain: (slug: string, lead?: string) => void
  leaveOut: (slug: string) => void
  /** Read at the press, not at the draw: two taps in one frame are two presses. */
  locked: () => boolean
  holds: boolean
  /** Asked before another button decides the card: why it may not now, or null. */
  stop: () => Promise<string | null>
}

const waits = (parts: readonly HqCardPart[]): boolean =>
  parts.some(({ state }) => state === 'waiting')

export function useHqpCardParts(
  ctx: HqpFeedContext,
  whole: HqPlusCard,
  /** In a conversation the part answered here: its own message is what went out. */
  acting: HqPlusCard,
  shown: boolean
): HqpCardParts {
  const [own] = useState(() => new HqpCardSettling())
  const settling = ctx.settling ?? own
  const states = hqpCardPartsStatesOf(settling)
  const { client, onChanged } = ctx
  const ref = hqpPressedCardOf(acting)
  const id = ref?.id
  const refId = ref?.refId
  const read = () => states.get(id)
  const state = useSyncExternalStore(states.subscribe, read, read)
  const { parts, busy, said, unansweredFrom } = state
  const [ableOn, setAbleOn] = useState<RpcClient | null>(null)
  const intake = ref && readHqIntake(ref.refId)
  const pending = !!intake?.deliveryPending
  const several = (hqpProjectOffer(acting)?.projects.length ?? 0) > 1
  const asks = pending || several || !!parts || unansweredFrom !== null

  const take = (cardId: string, answer: HqpPartsOutcome): void => {
    const before = states.get(cardId)
    if (answer?.state === 'parts') {
      const { parts } = answer
      const waitingFrom = waits(parts) ? (before.waitingFrom ?? Date.now()) : null
      states.set(cardId, { parts, waitingFrom, unansweredFrom: null })
      return
    }
    if (answer === null || answer.state === 'sent') {
      const edited = answer?.edited && { kind: 'edited' as const, names: answer.names }
      states.set(cardId, {
        parts: null,
        waitingFrom: null,
        unansweredFrom: null,
        ...(edited ? { said: edited } : {})
      })
      if (answer && !edited) {
        const hold = settling.of(whole, null)
        void (hold.begin() && hold.end(null))
      }
      if (answer || before.parts) {
        onChanged()
      }
      return
    }
    if (answer.state === 'unknown') {
      const unansweredFrom = before.parts ? null : Date.now()
      states.set(cardId, { said: { kind: 'unsure' }, unansweredFrom })
      return
    }
    const text =
      answer.state === 'offline'
        ? HQP_OFFLINE
        : answer.state === 'failed'
          ? answer.message
          : answer.error
    states.set(cardId, { said: { kind: 'error', text } })
  }
  const looked = useEffectEvent(take)

  useEffect(() => {
    // Why not during a press: an older look must not come in over what the press came to.
    if (!shown || !client || !asks || !id || !refId || busy) {
      return
    }
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = async (): Promise<void> => {
      const found = await readCardParts(client, { id, refId })
      if (!live || found === 'old') {
        return
      }
      if (found !== 'unknown') {
        setAbleOn(client)
      }
      const open = unansweredFrom !== null
      const early = open && Date.now() - unansweredFrom < UNSENT_AFTER_MS
      const answer = found === null && early ? 'unknown' : found
      if (answer === 'unknown') {
        states.set(id, {})
      } else {
        if (states.get(id).said?.kind === 'unsure') {
          states.set(id, { said: answer === null && open ? { kind: 'unsent' } : null })
        }
        looked(id, answer)
      }
      // Why not for a card at rest: nothing went from it, so there is nothing to wait for.
      const again =
        answer === 'unknown'
          ? pending || open || !!states.get(id).parts
          : answer?.state === 'parts' && waits(answer.parts)
      if (again) {
        timer = setTimeout(() => void look(), ASK_EVERY_MS)
      }
    }
    void look()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [shown, client, states, asks, id, refId, busy, pending, unansweredFrom])

  const run = (call: (rpc: RpcClient, card: HqpPressedCard) => Promise<HqpPartsOutcome>): void => {
    // Why asked now: another button of this card may be on its way since the last draw.
    if (!ref || states.get(ref.id).busy || settling.begun(whole)) {
      return
    }
    if (!client) {
      states.set(ref.id, { said: { kind: 'error', text: HQP_OFFLINE } })
      return
    }
    states.set(ref.id, { busy: true, said: null })
    void call(client, ref)
      .then((answer) => take(ref.id, answer))
      .finally(() => states.set(ref.id, { busy: false }))
  }
  // Why a fresh look: what stands here may be older than a press on the Mac or a send left unanswered.
  const stop = async (): Promise<string | null> => {
    if (!asks || !ref || !client) {
      return null
    }
    const out = !!parts || unansweredFrom !== null
    states.set(ref.id, { busy: true })
    const answer = await readCardParts(client, ref)
    states.set(ref.id, { busy: false })
    if (answer === 'unknown') {
      return out ? HQP_UNCONFIRMED : null
    }
    if (answer === 'old' || answer?.state !== 'parts') {
      return null
    }
    take(ref.id, answer)
    return hqpPartsHold(states.get(ref.id)) ? HQ_SEND_ON_ITS_WAY : null
  }
  return {
    parts,
    said,
    busy,
    able: !!client && ableOn === client,
    message: intake ? `${id}\n${hqIntakeContent(intake)}` : id,
    sendTo: (slugs) => run((rpc, card) => sendCardToProjects(rpc, slugs, card)),
    sendAgain: (slug, lead) => run((rpc, card) => sendCardToProjects(rpc, [slug], card, lead)),
    leaveOut: (slug) => run((rpc, card) => leaveCardPart(rpc, slug, card)),
    locked: () => hqpPartsHold(states.get(id)),
    holds: hqpPartsHold(state),
    stop
  }
}
