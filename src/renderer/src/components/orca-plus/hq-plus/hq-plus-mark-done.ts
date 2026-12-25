import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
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

export async function markHqPlusDone(
  card: HqPlusCard,
  action: string,
  overAutoClose = false
): Promise<HqPlusResult> {
  if (!card.inbox || (card.inbox.doneAt && !overAutoClose)) {
    return OK
  }
  if (isIncomingReview(card.inbox)) {
    return { ok: false, message: translate('auto.hqIncoming.open', 'Review in Board → Approve') }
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
    } catch {
      return {
        ok: false,
        message: translate(
          'auto.hqPlus.intake.changed',
          'Could not close this request. Check its latest update.'
        )
      }
    }
  }
  await bell.markDone(card.inbox.id, action, card.inbox.refId)
  return OK
}
