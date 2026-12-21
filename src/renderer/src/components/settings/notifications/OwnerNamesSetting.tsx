// Custom build (quiet-notifications): the names that make «Не закрывай: жду …» ring as asking the owner.
import React, { useEffect, useId, useState } from 'react'
import { parseOwnerNamesText } from '../../../../../shared/notifications/owner-names'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { translate } from '@/i18n/i18n'

export function OwnerNamesSetting({
  ownerNames,
  onCommit
}: {
  ownerNames: readonly string[]
  onCommit: (names: string[]) => void
}): React.JSX.Element {
  const inputId = useId()
  const saved = ownerNames.join(', ')
  const [draft, setDraft] = useState(saved)
  useEffect(() => setDraft(saved), [saved])
  const commit = (): void => {
    const names = parseOwnerNamesText(draft)
    setDraft(names.join(', '))
    if (names.join(', ') !== saved) {
      onCommit(names)
    }
  }
  return (
    <div className="space-y-1.5 pb-2">
      <Label htmlFor={inputId}>
        {translate('auto.orcaPlus.ownerNames.label', 'Names that mean you')}
      </Label>
      <Input
        id={inputId}
        value={draft}
        placeholder="Ann, Anna"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            commit()
          }
        }}
      />
      <p className="text-xs text-muted-foreground">
        {translate(
          'auto.orcaPlus.ownerNames.hint',
          'Comma-separated. An agent line «Не закрывай: жду <name>» rings as needing you.'
        )}
      </p>
    </div>
  )
}
