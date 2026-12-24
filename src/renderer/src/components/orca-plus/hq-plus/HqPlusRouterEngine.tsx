// Custom build (oge-view, owner 24.12): Old / OGE in the Router header — whose grouping and address the
// incoming cards show — and under it why they are still drawn the old way.
import { useState } from 'react'
import { toast } from 'sonner'
import type { OgeWhy } from '../../../../../shared/oge-answer'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useOgeWhy } from './use-oge-hint'

const useEngine = (): 'orca' | 'oge' =>
  useAppStoreKey('settings', (settings) => (settings?.hqRouterEngine === 'oge' ? 'oge' : 'orca'))

export function HqPlusRouterEngine(): React.JSX.Element {
  const t = useTranslate()
  const engine = useEngine()
  const [saving, setSaving] = useState(false)
  const pick = (next: 'orca' | 'oge'): void => {
    setSaving(true)
    void window.api.pulseBell
      .setRouterEngine(next)
      .catch((error: unknown) =>
        toast.error(
          t(
            'auto.hqIncoming.engineUnsaved',
            'The choice was not saved and may not last after a restart: {{error}}',
            { error: String(error) }
          )
        )
      )
      .finally(() => setSaving(false))
  }
  const sides = [
    {
      side: 'orca' as const,
      label: t('auto.hqIncoming.engineOld', 'Old'),
      tip: t(
        'auto.hqIncoming.engineOldTip',
        'The cards as the old router groups and addresses them'
      )
    },
    {
      side: 'oge' as const,
      label: t('auto.hqIncoming.engineOge', 'OGE'),
      tip: t('auto.hqIncoming.engineOgeTip', 'The cards as OGE groups and addresses them')
    }
  ]
  return (
    <div
      className="hqr-mode"
      role="group"
      aria-label={t('auto.hqIncoming.engine', 'Whose cards to show')}
    >
      {sides.map(({ side, label, tip }) => (
        <button
          key={side}
          type="button"
          aria-pressed={engine === side}
          title={tip}
          disabled={saving}
          onClick={() => pick(side)}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

export function HqPlusOgeWhy(): React.JSX.Element | null {
  const t = useTranslate()
  const why = useOgeWhy()
  const engine = useEngine()
  if (engine !== 'oge' || !why) {
    return null
  }
  const lines: Record<OgeWhy, string> = {
    'no-file': t(
      'auto.hqIncoming.whyNoFile',
      'Shown the old way: OGE is off or its answers are turned off'
    ),
    stale: t(
      'auto.hqIncoming.whyStale',
      'Shown the old way: OGE stopped, its last answer is over 2 minutes old'
    ),
    'not-reading': t(
      'auto.hqIncoming.whyNotReading',
      'Shown the old way: OGE runs but has not read the new messages for over 2 minutes'
    ),
    'old-format': t(
      'auto.hqIncoming.whyOldFormat',
      'Shown the old way: OGE is an older version and has to be updated'
    ),
    broken: t('auto.hqIncoming.whyBroken', 'Shown the old way: OGE’s answer cannot be read')
  }
  return (
    <p className="hqr-engine-why" role="status">
      {lines[why]}
    </p>
  )
}
