// Where each project's part of a card stands; null on a card that was not sent to several.
import { useCallback, useEffect, useState } from 'react'
import type { HqCardPart, HqCardParts } from '../../../../../shared/hq-send-to-project'
import type { HqIntake } from '../../../../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { hqInboxCardId, useHqCardSettling } from './hq-card-settling'

const ASK_EVERY_MS = 10_000

export type HqPlusCardPartsState = {
  parts: readonly HqCardPart[] | null
  leaveOut: (slug: string) => void
}

export function useHqPlusCardParts(item: PulseInboxItem, intake: HqIntake): HqPlusCardPartsState {
  const { id, refId } = item
  const held = !!intake.deliveryPending
  const failure = useHqCardSettling().errors.get(hqInboxCardId(id))
  const key = `${id}\n${refId}`
  const [answer, setAnswer] = useState<{ key: string; parts: readonly HqCardPart[] | null }>()
  const take = useCallback(
    (now: HqCardParts | null | undefined) =>
      setAnswer({ key, parts: now?.state === 'parts' ? now.parts : null }),
    [key]
  )
  const known = answer?.key === key ? answer.parts : null
  const waits = !!known?.some(({ state }) => state === 'waiting')
  useEffect(() => {
    if (!held) {
      return
    }
    let live = true
    const ask = (): void =>
      void Promise.resolve(window.api.pulseBell.intakeCardParts?.({ id, refId })).then(
        (now) => live && take(now),
        // The last answer stays; the next look asks again.
        () => undefined
      )
    ask()
    const timer = waits ? setInterval(ask, ASK_EVERY_MS) : undefined
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [held, id, refId, failure, waits, take])
  const leaveOut = useCallback(
    (slug: string) =>
      void Promise.resolve(window.api.pulseBell.leaveIntakeCardPart?.(slug, { id, refId })).then(
        take,
        () => undefined
      ),
    [id, refId, take]
  )
  return { parts: held ? known : null, leaveOut }
}
