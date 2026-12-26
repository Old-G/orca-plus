// Custom build (hq-send-to-project): where each project's part of a card stands. The Mac keeps the record,
// so the phone only asks: after every press, and again while a lead has yet to take its part.
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { hqIntakeContent } from '../../../src/shared/hq-intake-content'
import type { HqCardPart } from '../../../src/shared/hq-send-to-project'
import { readHqIntake } from '../../../src/shared/hq-slack-intake'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  leaveCardPart,
  readCardParts,
  sendCardToProjects,
  type HqpPartsOutcome
} from './hq-card-parts-calls'
import { HQP_OFFLINE, HqpCardSettling } from './hqp-card-settling'
import type { HqpPressedCard } from './hqp-project-sends'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import { hqpPressedCardOf, hqpProjectOffer } from './use-hqp-project-send'

const ASK_EVERY_MS = 10_000
/** Then a part still waiting holds the card's other buttons no more. */
const HOLD_MAX_MS = 180_000
/** The Mac reads the thread before it notes a first send, so an earlier «no parts» may be too early. */
const UNSENT_AFTER_MS = 30_000

type Known = {
  key: string
  parts: readonly HqCardPart[]
  /** Since when a part has been waiting, as this page saw it. */
  waitingFrom: number | null
  /** Nothing else may decide the card: a lead may be taking it right now. */
  holds: boolean
}
/** A first send with no answer; `over`: the card's other buttons are free again. */
type Unanswered = { key: string; from: number; over: boolean }
type Said =
  | { kind: 'error'; text: string }
  /** No answer came: told until the Mac says where the parts stand. */
  | { kind: 'unsure' }
  | { kind: 'unsent' }
  | { kind: 'edited'; names?: string[] }

export type HqpCardParts = {
  /** Null on a card that is not out to several projects, or on a Mac that cannot say. */
  parts: readonly HqCardPart[] | null
  said: Said | null
  busy: boolean
  /** The Mac said it knows of parts, so the card may be sent to several projects. */
  able: boolean
  sendTo: (slugs: readonly string[]) => void
  sendAgain: (slug: string, lead?: string) => void
  leaveOut: (slug: string) => void
  /** Read at the press, not at the draw: two taps in one frame are two presses. */
  locked: () => boolean
  holds: boolean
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
  const { client, onChanged } = ctx
  const ref = hqpPressedCardOf(acting)
  const id = ref?.id
  const refId = ref?.refId
  const intake = ref && readHqIntake(ref.refId)
  const pending = !!intake?.deliveryPending
  const several = (hqpProjectOffer(acting)?.projects.length ?? 0) > 1
  // Why the content: a sent card comes back marked as on its way, and its parts must stay in sight.
  const key = ref && intake && (pending || several) ? `${ref.id}\n${hqIntakeContent(intake)}` : null
  const [known, setKnown] = useState<Known | null>(null)
  const [told, setTold] = useState<{ id: string; said: Said } | null>(null)
  const [busy, setBusy] = useState(false)
  const [ableOn, setAbleOn] = useState<RpcClient | null>(null)
  const [unanswered, setUnanswered] = useState<Unanswered | null>(null)
  // Why a ref: two taps in one frame both see the state from before the first.
  const running = useRef(false)
  const now = known && known.key === key ? known : null
  const open = unanswered && unanswered.key === key ? unanswered : null

  const take = (asked: string, cardId: string, answer: HqpPartsOutcome): void => {
    const first = answer?.state === 'unknown' && known?.key !== asked
    setUnanswered(first ? { key: asked, from: Date.now(), over: false } : null)
    if (answer?.state === 'parts') {
      const { parts } = answer
      const at = Date.now()
      setKnown((before) => {
        const from = (before?.key === asked ? before.waitingFrom : null) ?? at
        const waiting = waits(parts)
        return {
          key: asked,
          parts,
          waitingFrom: waiting ? from : null,
          holds: waiting && at - from < HOLD_MAX_MS
        }
      })
      return
    }
    if (answer === null || answer.state === 'sent') {
      const wasOut = known?.key === asked
      setKnown(null)
      if (answer?.edited) {
        setTold({ id: cardId, said: { kind: 'edited', names: answer.names } })
      } else if (answer) {
        const hold = settling.of(whole, null)
        void (hold.begin() && hold.end(null))
      }
      if (answer || wasOut) {
        onChanged()
      }
      return
    }
    const said: Said =
      answer.state === 'unknown'
        ? { kind: 'unsure' }
        : {
            kind: 'error',
            text:
              answer.state === 'offline'
                ? HQP_OFFLINE
                : answer.state === 'failed'
                  ? answer.message
                  : answer.error
          }
    setTold({ id: cardId, said })
  }
  const looked = useEffectEvent(take)

  useEffect(() => {
    // Why not during a press: an older look must not come in over what the press came to.
    if (!shown || !client || !key || !id || !refId || busy) {
      return
    }
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = async (): Promise<void> => {
      const read = await readCardParts(client, { id, refId })
      if (!live || read === 'old') {
        return
      }
      if (read !== 'unknown') {
        setAbleOn(client)
      }
      const age = open ? Date.now() - open.from : 0
      const answer = read === null && open && age < UNSENT_AFTER_MS ? 'unknown' : read
      if (answer !== 'unknown') {
        const unsent = answer === null && open ? { id, said: { kind: 'unsent' as const } } : null
        setTold((before) => (before?.said.kind === 'unsure' ? unsent : before))
        looked(key, id, answer)
      } else if (open && !open.over && age >= HOLD_MAX_MS) {
        setUnanswered({ ...open, over: true })
      }
      // Why not for a card at rest: nothing went from it, so there is nothing to wait for.
      if (
        (answer === 'unknown' && (pending || open)) ||
        (answer !== 'unknown' && answer?.state === 'parts' && waits(answer.parts))
      ) {
        timer = setTimeout(() => void look(), ASK_EVERY_MS)
      }
    }
    void look()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [shown, client, key, id, refId, busy, pending, open])

  const run = (call: (rpc: RpcClient, card: HqpPressedCard) => Promise<HqpPartsOutcome>): void => {
    // Why asked now: another button of this card may be on its way since the last draw.
    if (running.current || !key || !ref || settling.begun(whole)) {
      return
    }
    if (!client) {
      setTold({ id: ref.id, said: { kind: 'error', text: HQP_OFFLINE } })
      return
    }
    running.current = true
    setBusy(true)
    setTold(null)
    void call(client, ref)
      .then((answer) => take(key, ref.id, answer))
      .finally(() => {
        running.current = false
        setBusy(false)
      })
  }
  const holds = busy || !!now?.holds || (!!open && !open.over)
  return {
    parts: now?.parts ?? null,
    said: told && told.id === id ? told.said : null,
    busy,
    able: !!client && ableOn === client,
    sendTo: (slugs) => run((rpc, card) => sendCardToProjects(rpc, slugs, card)),
    sendAgain: (slug, lead) => run((rpc, card) => sendCardToProjects(rpc, [slug], card, lead)),
    leaveOut: (slug) => run((rpc, card) => leaveCardPart(rpc, slug, card)),
    locked: () => running.current || holds,
    holds
  }
}
