import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import { HQ_PART_ON_ITS_WAY } from '../../../../../shared/hq-send-to-project'
import { HQ_INTAKE_KIND, readHqIntake } from '../../../../../shared/hq-slack-intake'

import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import { translate } from '@/i18n/i18n'
import type { HqPlusResult } from './hq-plus-actions'

const OK: HqPlusResult = { ok: true }
function noBell(): HqPlusResult {
  return {
    ok: false,
    message: translate(
      'auto.hqPlus.noBell',
      'This window cannot reach the bell; answer on the Mac.'
    )
  }
}

/** Main's own reason when it kept the card open for a part on its way; null for any other failure. */
export function hqPartHeldClose(error: unknown): string | null {
  return String(error).includes(HQ_PART_ON_ITS_WAY) ? HQ_PART_ON_ITS_WAY : null
}

export async function markHqPlusDone(
  card: HqPlusCard,
  action: string,
  overAutoClose = false
): Promise<HqPlusResult> {
  if (!card.inbox || (card.inbox.doneAt && !overAutoClose)) {
    return OK
  }
  if (isIncomingReview(card.inbox)) {
    return { ok: false, message: translate('auto.hqIncoming.open', 'Review in Feed → Approve') }
  }
  const bell = window.api.pulseBell
  if (!bell) {
    return noBell()
  }
  if (
    action === 'done' &&
    card.inbox.kind === HQ_INTAKE_KIND &&
    readHqIntake(card.inbox.refId)?.conversationId
  ) {
    if (!bell.closeIntake) {
      return noBell()
    }
    try {
      await bell.closeIntake(card.inbox.id, 'skipped', 'Handled', null, card.inbox.refId)
      return OK
    } catch (error) {
      return {
        ok: false,
        message:
          hqPartHeldClose(error) ??
          translate(
            'auto.hqPlus.intake.changed',
            'Could not close this request. Check its latest update.'
          )
      }
    }
  }
  try {
    await bell.markDone(card.inbox.id, action, card.inbox.refId)
  } catch (error) {
    const message = hqPartHeldClose(error)
    if (!message) {
      throw error
    }
    return { ok: false, message }
  }
  return OK
}
