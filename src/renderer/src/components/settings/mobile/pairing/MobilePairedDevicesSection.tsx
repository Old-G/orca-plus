import { useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { Button } from '../../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { PairedMobileDevice } from '../../../mobile/paired-mobile-devices'
import { LegacyEncryptionNotice } from '../../legacy-encryption-notice'
import { SettingsGroupScrollRows } from '../../section-layout/SettingsGroup'

type MobilePairedDevicesSectionProps = {
  devices: readonly PairedMobileDevice[]
  boardAccess?: boolean
  hasQrCode: boolean
  onRevokeDevice: (deviceId: string) => void
}

export function MobilePairedDevicesSection({
  devices,
  hasQrCode,
  boardAccess,
  onRevokeDevice
}: MobilePairedDevicesSectionProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const title = t('auto.components.settings.MobilePane.5f539ff331', 'Paired phones')
  return (
    <div>
      <h3 className="mb-2 text-sm font-medium">{title}</h3>
      {devices.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {hasQrCode
            ? t(
                'auto.components.settings.MobilePane.1592afcc7a',
                'No phones paired yet. Scan the QR code with the Orca mobile app.'
              )
            : t('auto.components.settings.MobilePane.1b1b70279a', 'No phones paired yet.')}
        </p>
      ) : (
        <div className="space-y-2">
          <SettingsGroupScrollRows
            rowCount={devices.length}
            label={title}
            inset
            rowsClassName="space-y-2"
          >
            {devices.map((device) => (
              <div
                key={device.deviceId}
                className="flex items-center justify-between rounded-lg border border-border/60 px-3 py-2"
              >
                <div>
                  <div className="text-sm font-medium">{device.name}</div>
                  <div className="text-muted-foreground text-xs">
                    {t('auto.components.settings.MobilePane.254a6d09e4', 'Paired')}{' '}
                    {new Date(device.pairedAt).toLocaleDateString(intlLocale)}
                    {device.keyFingerprint ? (
                      <span className="ml-2 font-mono text-[11px]">{device.keyFingerprint}</span>
                    ) : null}
                  </div>
                  {boardAccess && window.api.pulseBell?.boardGrant && (
                    <BoardAccess key={device.pairedAt} device={device} />
                  )}
                  {device.usesLegacyEncryption ? (
                    <LegacyEncryptionNotice
                      message={t(
                        'auto.components.settings.MobilePane.legacyEncryption',
                        'Uses older encryption. Update the Orca app on this device.'
                      )}
                    />
                  ) : device.olderPairingMethod ? (
                    <div className="text-muted-foreground text-xs">
                      {t(
                        'auto.components.settings.MobilePane.olderPairingMethod',
                        'Uses an older pairing method. Update the Orca app on this phone.'
                      )}
                    </div>
                  ) : null}
                </div>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost-destructive"
                      size="sm"
                      onClick={() => onRevokeDevice(device.deviceId)}
                      aria-label={t(
                        'auto.components.mobile.MobileHero.34f878d04f',
                        'Remove {{value0}}',
                        {
                          value0: device.name
                        }
                      )}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {t('auto.components.mobile.phoneRemoval.remove', 'Remove')}
                  </TooltipContent>
                </Tooltip>
              </div>
            ))}
          </SettingsGroupScrollRows>
        </div>
      )}
      {devices.length > 0 && (
        <p className="text-muted-foreground mt-3 text-xs">
          {t(
            'auto.components.settings.MobilePane.3939fd062c',
            'Removing a phone disconnects it immediately.'
          )}
        </p>
      )}
    </div>
  )
}

function BoardAccess({ device }: { device: PairedMobileDevice }) {
  const [allowed, setAllowed] = useState<boolean | null>(null)
  const [failed, setFailed] = useState(false)
  const { deviceId, pairedAt } = device
  useEffect(() => {
    let live = true
    void window.api.pulseBell
      .boardGrant?.(deviceId, pairedAt)
      .then((value) => {
        if (live) {
          setAllowed(value)
        }
      })
      .catch(() => {
        if (live) {
          setFailed(true)
        }
      })
    return () => {
      live = false
    }
  }, [deviceId, pairedAt])
  async function toggle() {
    const next = !allowed
    setAllowed(null)
    try {
      const saved = await window.api.pulseBell.boardGrant?.(deviceId, pairedAt, next)
      setFailed(saved !== next)
      setAllowed(saved ?? null)
    } catch {
      setFailed(true)
    }
  }
  return (
    <div className="mt-1 space-y-1 text-xs">
      <Button size="sm" variant="outline" disabled={allowed === null} onClick={() => void toggle()}>
        {allowed ? 'Revoke Board approvals' : 'Allow Board approvals'}
      </Button>
      <p className="text-muted-foreground">
        {failed
          ? 'Access unavailable. Reopen settings to check.'
          : 'This phone can then send and edit outgoing messages, and answer what chats ask to do: a change on a server, a deletion, a deploy.'}
      </p>
    </div>
  )
}
