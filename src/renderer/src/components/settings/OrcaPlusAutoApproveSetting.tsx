// Custom build (auto-approve, owner 21.12): agent actions run without an Approve card; people and prod can stay on one.
import React from 'react'
import { ShieldCheck } from 'lucide-react'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  orcaPlusAutoApprove,
  type OrcaPlusAutoApprove
} from '../../../../shared/outgoing-approval/outgoing-auto-approve'
import { NotificationSettingToggle } from './notifications/NotificationSettingToggle'
import { translate } from '@/i18n/i18n'

export function OrcaPlusAutoApproveSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const current = orcaPlusAutoApprove(settings)
  const toggle = (key: keyof OrcaPlusAutoApprove): void => {
    void updateSettings({ orcaPlusAutoApprove: { ...current, [key]: !current[key] } })
  }
  return (
    <div className="pb-2">
      <NotificationSettingToggle
        icon={<ShieldCheck className="size-4" />}
        label={translate('auto.orcaPlus.autoApprove.title', 'Auto-approve agent actions')}
        description={translate(
          'auto.orcaPlus.autoApprove.description',
          'Shell, git, deletes and .env access by agents run without an Approve card; each one is still kept in HQ. Turn off to get a card for every action again.'
        )}
        checked={current.agentActions}
        onToggle={() => toggle('agentActions')}
      />
      {current.agentActions ? (
        <div className="pl-6">
          <NotificationSettingToggle
            label={translate(
              'auto.orcaPlus.autoApprove.holdMessages.title',
              'Keep messages to people on a card'
            )}
            description={translate(
              'auto.orcaPlus.autoApprove.holdMessages.description',
              'Slack, ClickUp and email sent by agents still wait for your Approve.'
            )}
            checked={current.holdMessages}
            onToggle={() => toggle('holdMessages')}
          />
          <NotificationSettingToggle
            label={translate(
              'auto.orcaPlus.autoApprove.holdProd.title',
              'Keep irreversible prod on a card'
            )}
            description={translate(
              'auto.orcaPlus.autoApprove.holdProd.description',
              'Server database writes and migrations, server, volume and database deletes, deploy destroy.'
            )}
            checked={current.holdProd}
            onToggle={() => toggle('holdProd')}
          />
        </div>
      ) : null}
    </div>
  )
}
