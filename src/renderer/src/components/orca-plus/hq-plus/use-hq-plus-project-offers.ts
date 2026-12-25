// The projects a card may go to and what a press on each would do now; none on a card that cannot be sent so.
import { useCallback, useEffect, useRef, useState } from 'react'
import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import type { HqRouteProject } from '../../../../../shared/hq-router-projects'
import type { HqProjectLeadState } from '../../../../../shared/hq-send-to-project'
import { hqIntakeHasNoSlackMessage, type HqIntake } from '../../../../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { hqInboxCardId, useHqCardSettling } from './hq-card-settling'

const NONE: readonly HqRouteProject[] = []
const STALE_MS = 30_000

export type HqPlusProjectOffers = {
  projects: readonly HqRouteProject[]
  /** Empty until main has answered. */
  states: readonly HqProjectLeadState[]
  /** Asks again when the last answer is old: a lead opens or closes while the card waits. */
  refresh: () => void
}

function projectsOf(item: PulseInboxItem, intake: HqIntake): readonly HqRouteProject[] {
  const { pulseBell } = window.api
  const handled =
    intake.sent || intake.taken || intake.deliveryPending || intake.noChat?.wait || item.doneAt
  return handled ||
    isIncomingReview(item) ||
    // The same cards main refuses as unsupported.
    (intake.channel !== 'clickup' && hqIntakeHasNoSlackMessage(intake)) ||
    !pulseBell.projectLeadStates ||
    !pulseBell.sendIntakeToProject
    ? NONE
    : (intake.route?.projects ?? NONE)
}

/** No project can take this very card, whichever is picked. */
const cannotSend = (states: readonly HqProjectLeadState[]): boolean =>
  states.length > 0 &&
  states.every(
    (one) => one.state === 'blocked' && (one.reason === 'unsupported' || one.reason === 'gone')
  )

export function useHqPlusProjectOffers(
  item: PulseInboxItem,
  intake: HqIntake
): HqPlusProjectOffers {
  const { id, refId } = item
  const projects = projectsOf(item, intake)
  const slugs = projects.map(({ slug }) => slug).join('\n')
  const failure = useHqCardSettling().errors.get(hqInboxCardId(id))
  const key = `${id}\n${refId}\n${slugs}`
  const [answer, setAnswer] = useState<{
    key: string
    states: readonly HqProjectLeadState[] | null
  } | null>(null)
  const live = useRef('')
  const askedAt = useRef(0)
  const ask = useCallback(() => {
    if (!slugs) {
      return
    }
    askedAt.current = Date.now()
    void Promise.resolve(window.api.pulseBell.projectLeadStates?.(slugs.split('\n'), { id, refId }))
      .catch(() => null)
      .then((states) => {
        if (live.current === key) {
          // Why null: a host without the method answers with something else, and its buttons would be dead.
          setAnswer({ key, states: Array.isArray(states) ? states : null })
        }
      })
  }, [id, refId, slugs, key])
  useEffect(() => {
    live.current = key
    ask()
    return () => {
      live.current = ''
    }
  }, [ask, key, failure])
  const refresh = useCallback(() => {
    if (Date.now() - askedAt.current > STALE_MS) {
      ask()
    }
  }, [ask])
  const known = answer?.key === key ? answer : null
  const off = !!known && (!known.states || cannotSend(known.states))
  return { projects: off ? NONE : projects, states: known?.states ?? [], refresh }
}
