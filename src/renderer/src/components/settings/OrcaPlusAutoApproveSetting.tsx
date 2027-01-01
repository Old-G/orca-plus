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
import { useAppStore } from '@/store/index'

export function OrcaPlusAutoApproveSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const current = orcaPlusAutoApprove(settings)
  const toggle = (key: keyof OrcaPlusAutoApprove): void => {
    // Why: only the changed key is sent; main merges it, so two quick clicks do not overwrite each other.
    const live = orcaPlusAutoApprove(useAppStore.getState().settings ?? settings)
    void updateSettings({ orcaPlusAutoApprove: { [key]: !live[key] } })
  }
  return (
    <div className="pb-2">
      <NotificationSettingToggle
        icon={<ShieldCheck className="size-4" />}
        label={translate('auto.orcaPlus.autoApprove.title', 'Auto-approve agent actions')}
        description={translate(
          'auto.orcaPlus.autoApprove.description',
          'Actions the Approve gate would hold run without a card and are kept in HQ. Turn off to get a card for each one again.'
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
              'Held Slack, ClickUp and email sends still wait for your Approve.'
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
              'Held server database writes and migrations, server, volume and database deletes, deploy destroy.'
            )}
            checked={current.holdProd}
            onToggle={() => toggle('holdProd')}
          />
          {current.holdProd ? (
            <NotificationSettingToggle
              label={translate(
                'auto.orcaPlus.autoApprove.judgeProd.title',
                'Let a small model pass harmless ones'
              )}
              description={translate(
                'auto.orcaPlus.autoApprove.judgeProd.description',
                'Haiku reads each held command first. What it sees is harmless runs without a card and is kept in HQ; any doubt or failure gives the card.'
              )}
              checked={current.judgeProd}
              onToggle={() => toggle('judgeProd')}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
