// Custom build (hq-intake-light): the switch for chats Orca+ opens in HQ for an incoming message.
import React from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { hqIntakeStart, type HqIntakeStart } from '../../../../../shared/hq-intake-light'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { translate } from '@/i18n/i18n'

export const HQ_INTAKE_START_KEYWORDS = ['hq', 'incoming', 'router', 'light', 'context', 'tokens']

export function hqIntakeStartSettingText(): { title: string; description: string } {
  return {
    title: translate('auto.hq.intakeStart.settingTitle', 'Chats for incoming messages'),
    description: translate(
      'auto.hq.intakeStart.settingDescription',
      'Full starts them with every tool, as before. Light starts the chats Orca+ opens in the HQ workspace for a Slack or ClickUp message without subagents, workflows, question cards, artifacts and the PR review plugin, so they use fewer tokens. Skills, other plugins and MCP servers stay. Applies to chats opened while Light is on; switching back to Full gives a chat everything the next time its agent starts.'
    )
  }
}

export function HqIntakeStartSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const { title, description } = hqIntakeStartSettingText()
  return (
    <SearchableSetting title={title} description={description} keywords={HQ_INTAKE_START_KEYWORDS}>
      <SettingsRow
        label={title}
        description={description}
        control={
          <SettingsSegmentedControl<HqIntakeStart>
            ariaLabel={title}
            value={hqIntakeStart(settings)}
            onChange={(next) => updateSettings({ hqIntakeStart: next })}
            options={[
              { value: 'full', label: translate('auto.hq.intakeStart.full', 'Full') },
              { value: 'light', label: translate('auto.hq.intakeStart.light', 'Light') }
            ]}
          />
        }
      />
    </SearchableSetting>
  )
}
