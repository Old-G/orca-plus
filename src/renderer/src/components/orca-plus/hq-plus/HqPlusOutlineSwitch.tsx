// Custom build (owner-asks, owner 25.12: «бордер должен уметь включаться и отключаться»): turns the outline
// around chats with his open questions on and off; the host keeps the choice.
import { useState } from 'react'
import { SquareDashed } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { setHqOutlineShown, useHqOutlineSwitch } from './hq-owner-asks-store'

export function HqPlusOutlineSwitch(): React.JSX.Element | null {
  const t = useTranslate()
  const on = useHqOutlineSwitch()
  const [saving, setSaving] = useState(false)
  if (on === null) {
    return null
  }
  const label = t('auto.hqPlus.board.outline', 'Outline chats where my question is open')
  const turn = async (): Promise<void> => {
    setSaving(true)
    if (!(await setHqOutlineShown(!on))) {
      toast.error(t('auto.hqPlus.board.outlineUnsaved', 'The outline was not switched. Try again.'))
    }
    setSaving(false)
  }
  return (
    <button
      type="button"
      className="hqw-outline-switch"
      aria-pressed={on}
      aria-label={label}
      title={label}
      disabled={saving}
      onClick={() => void turn()}
    >
      <SquareDashed size={14} aria-hidden="true" />
    </button>
  )
}
