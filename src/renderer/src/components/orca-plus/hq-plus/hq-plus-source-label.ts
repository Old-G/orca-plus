// Custom build (hq-plus-round6): the words on a button that opens where something came from.
import { hqSourceService } from '../../../../../shared/hq-source-link'
import {
  hqExternalServiceName,
  hqIsExternalChannel
} from '../../../../../shared/hq-intake-external'
import { hqIntakeVenueLabel, type HqIntake } from '../../../../../shared/hq-slack-intake'
import { translate } from '@/i18n/i18n'

export function hqPlusSourceLabel(url: string): string {
  switch (hqSourceService(url)) {
    case 'slack':
      return translate('auto.hqPlus.source.slack', 'Open in Slack')
    case 'clickup':
      return translate('auto.hqPlus.source.clickup', 'Open in ClickUp')
    case 'gmail':
      return translate('auto.hqPlus.source.gmail', 'Open in Gmail')
    case 'gitlab':
      return translate('auto.hqPlus.source.gitlab', 'Open in GitLab')
    case null:
      return translate('auto.hqPlus.source.other', 'Open external site')
  }
}

/** Owner 10.12: a ClickUp / mail / GitLab card's source line — «ClickUp · DEV-123: title · from «chat»». */
export function hqPlusExternalSource(intake: HqIntake): string | null {
  if (intake.directRequest) {
    return `Slack · ${intake.venue === 'dm' ? hqIntakeVenueLabel(intake) : '@mention'}`
  }
  if (!hqIsExternalChannel(intake.channel)) {
    return null
  }
  const source = intake.source ? ` · ${intake.source}` : ''
  const from = intake.forwardedBy ? ` · from «${intake.forwardedBy}»` : ''
  return `${hqExternalServiceName(intake.channel)}${source}${from}`
}
