// A card sent to several projects: who has it, who does not and why; only those are sent to again.
import { translate } from '@/i18n/i18n'
import { hqCardPartLine, hqCardPartsFirstWords } from '../../../../../shared/hq-card-parts-view'
import { HqPlusProjectChoice } from './HqPlusProjectChoice'
import type { HqPlusProjectPick } from './hq-plus-project-send'
import type { HqPlusCardPartsState } from './use-hq-plus-card-parts'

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
            {hqCardPartLine(part, translate)}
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
        <li className="text-xs text-muted-foreground">{hqCardPartsFirstWords(translate)}</li>
      ) : null}
    </ul>
  )
}
