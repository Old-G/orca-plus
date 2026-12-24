import { translate } from '@/i18n/i18n'
import { hqPlusDaysAgo } from '../../../../../shared/hq-plus-feed-days'

export function hqPlusDayLabel(at: number, now: number): string {
  const ago = hqPlusDaysAgo(at, now)
  if (ago === 0) {
    return translate('auto.hqPlus.day.today', 'Today')
  }
  if (ago === 1) {
    return translate('auto.hqPlus.day.yesterday', 'Yesterday')
  }
  return new Date(at).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short'
  })
}
