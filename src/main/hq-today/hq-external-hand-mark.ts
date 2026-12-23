// Custom build (hq-router mode): the by-hand mark of an external card, asked again when the card is saved.
import type { HqIntake } from '../../shared/hq-slack-intake'
import { hqRouterByHand } from './hq-router-mode'

/** Why asked again: the mode may change during the checks before a save, and a mark once given stays. */
export function hqExternalHandMark(
  card: Pick<HqIntake, 'at' | 'byHand'>,
  prior?: Pick<HqIntake, 'byHand'>
): Pick<HqIntake, 'byHand'> {
  const byHand = card.byHand || prior?.byHand || hqRouterByHand(card.at || Date.now())
  return byHand ? { byHand: true } : {}
}
