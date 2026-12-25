// Custom build (hq-plus-round6): the words on a button that opens where something came from.
import { hqPlusSourceWords } from '../../../../../shared/hq-plus-card-words'
import {
  hqExternalServiceName,
  hqIsExternalChannel
} from '../../../../../shared/hq-intake-external'
import { hqIntakeVenueLabel, type HqIntake } from '../../../../../shared/hq-slack-intake'
import { translate } from '@/i18n/i18n'

export function hqPlusSourceLabel(url: string): string {
  return hqPlusSourceWords(url, translate)
}

/** Owner 10.12: a ClickUp / mail / GitLab card's source line — «ClickUp · DEV-123: title · from «chat»». */
export function hqPlusExternalSource(intake: HqIntake): string | null {
  if (intake.directRequest) {
    return `Slack · ${intake.venue === 'dm' ? hqIntakeVenueLabel(intake) : intake.ownerTasks?.length ? 'Meeting summary' : '@mention'}`
  }
  if (!hqIsExternalChannel(intake.channel)) {
    return null
  }
  const source = intake.source ? ` · ${intake.source}` : ''
  const from = intake.forwardedBy ? ` · from «${intake.forwardedBy}»` : ''
  return `${hqExternalServiceName(intake.channel)}${source}${from}`
}
