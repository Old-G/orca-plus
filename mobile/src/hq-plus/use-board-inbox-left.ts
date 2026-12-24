import { useMemo } from 'react'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import { hqpLeaving } from './hq-plus-phone-column'
import { useHqpCardSettling, type HqpCardSettling } from './hqp-card-settling'

const NONE: readonly HqPlusCard[] = []

/** The open cards less the ones answered here. Why both reads: the Board folds cards in one and not in the other. */
export function useBoardInboxLeft(
  read: HqPlusCard[],
  answered: readonly HqPlusCard[] = NONE,
  settling?: HqpCardSettling
) {
  const moves = useHqpCardSettling(settling)
  return useMemo(() => {
    const leaving = [...answered, ...read.filter((card) => settling?.hidden(card))]
    const gone = hqpLeaving(leaving)
    return { leaving, open: leaving.length ? read.filter((card) => !gone.has(card)) : read }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- moves: a card left or came back
  }, [read, answered, settling, moves])
}
