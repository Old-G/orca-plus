// Custom build (hq-router mode, owner 23.12): Auto / Manual in the Router header — whether the router sends
// by itself or only offers the buttons. Main keeps the mode; the pressed side is what the settings say.
import { useState } from 'react'
import { toast } from 'sonner'
import { hqRouterModeOf } from '../../../../../shared/hq-router-mode'
import { translate } from '@/i18n/i18n'
import { useAppStoreKey } from '@/store/use-app-store-keys'

/** Null while the settings are not here, or while the old switch keeps the router off. */
export function useHqRouterSide(): 'auto' | 'manual' | null {
  return useAppStoreKey('settings', (settings) => {
    const mode = settings ? hqRouterModeOf(settings).mode : 'off'
    return mode === 'off' ? null : mode === 'auto' ? 'auto' : 'manual'
  })
}

export function HqPlusRouterMode(): React.JSX.Element {
  const side = useHqRouterSide()
  const [saving, setSaving] = useState(false)
  const pick = (mode: 'auto' | 'manual'): void => {
    setSaving(true)
    void window.api.pulseBell
      .setRouterMode(mode)
      .catch((error: unknown) =>
        toast.error(
          translate(
            'auto.hqPlus.router.modeUnsaved',
            'The router mode was not saved and may not last after a restart: {{error}}',
            { error: String(error) }
          )
        )
      )
      .finally(() => setSaving(false))
  }
  const sides = [
    {
      mode: 'auto' as const,
      label: translate('auto.hqPlus.router.auto', 'Auto'),
      tip: translate('auto.hqPlus.router.autoTip', 'The router sends messages to chats by itself')
    },
    {
      mode: 'manual' as const,
      label: translate('auto.hqPlus.router.manual', 'Manual'),
      tip: translate(
        'auto.hqPlus.router.manualTip',
        'Every message waits on its card until you pick where it goes'
      )
    }
  ]
  return (
    <div
      className="hqr-mode"
      role="group"
      aria-label={translate('auto.hqPlus.router.mode', 'Router mode')}
    >
      {sides.map(({ mode, label, tip }) => (
        <button
          key={mode}
          type="button"
          aria-pressed={side === mode}
          title={tip}
          disabled={saving}
          onClick={() => pick(mode)}
        >
          {label}
        </button>
      ))}
    </div>
  )
}
