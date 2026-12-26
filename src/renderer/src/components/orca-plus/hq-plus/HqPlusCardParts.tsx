// A card sent to several projects: who has it, who does not and why; only those are sent to again.
import { translate } from '@/i18n/i18n'
import type { HqCardPart } from '../../../../../shared/hq-send-to-project'
import { HqPlusProjectChoice } from './HqPlusProjectChoice'
import type { HqPlusProjectPick } from './hq-plus-project-send'
import type { HqPlusCardPartsState } from './use-hq-plus-card-parts'

function stands(part: HqCardPart): string {
  switch (part.state) {
    case 'sent':
      return translate('auto.hqPlus.parts.has', '{{name}}: sent', { name: part.name })
    case 'waiting':
      return translate('auto.hqPlus.parts.waits', '{{name}}: waiting for its lead to take it', {
        name: part.name
      })
    case 'stopped':
      return translate('auto.hqPlus.parts.not', '{{name}}: not sent. {{why}}', {
        name: part.name,
        why: part.error
      })
  }
}

export function HqPlusCardParts({
  state: { parts, leaveOut },
  busy = false,
  popup = false,
  onSend
}: {
  state: HqPlusCardPartsState
  busy?: boolean
  popup?: boolean
  onSend: (project: HqPlusProjectPick, lead?: string) => void
}): React.JSX.Element | null {
  if (!parts) {
    return null
  }
  const look = { popup, disabled: busy }
  return (
    <ul className="flex flex-col gap-1.5">
      {parts.map((part) => (
        <li key={part.slug} className="flex flex-col gap-1">
          <span className={popup ? 'text-xs text-muted-foreground' : 'hqr-why'}>
            {stands(part)}
          </span>
          {part.state === 'stopped' ? (
            <div className={popup ? 'flex flex-wrap items-center gap-1' : 'hqr-acts'}>
              {part.leads?.length ? (
                part.leads.map((lead) => (
                  <HqPlusProjectChoice
                    key={lead.sessionId}
                    {...look}
                    onClick={() => onSend(part, lead.sessionId)}
                  >
                    {`→ ${lead.name}`}
                  </HqPlusProjectChoice>
                ))
              ) : (
                <HqPlusProjectChoice {...look} primary onClick={() => onSend(part)}>
                  {translate('auto.hqPlus.parts.again', 'Send again')}
                </HqPlusProjectChoice>
              )}
              <HqPlusProjectChoice {...look} onClick={() => leaveOut(part.slug)}>
                {translate('auto.hqPlus.parts.leave', 'Leave out')}
              </HqPlusProjectChoice>
            </div>
          ) : null}
        </li>
      ))}
      {popup && parts.some(({ state }) => state === 'stopped') ? (
        <li className="text-xs text-muted-foreground">
          {translate(
            'auto.hqPlus.parts.firstWords',
            'A repeat brings the words of the first press.'
          )}
        </li>
      ) : null}
    </ul>
  )
}
