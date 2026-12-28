// Custom build (T21, owner 23.12): «Closed · active today» — every chat of the day that is closed now, folded.
import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { formatRelativeTime } from '@/components/activity/threads/activity-thread-presentation'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'
import { hqLastTouchedAt, type HqLiveSession } from '../../../../../shared/hq-sessions'
import { HqPlusOtherProjects } from '../../../../../shared/hq-plus-views/HqPlusBoardCards'
import {
  HQ_PLUS_CLOSED_FIRST,
  HqPlusClosedRow,
  HqPlusClosedRows
} from '../../../../../shared/hq-plus-views/HqPlusWorkParts'
import { hqPlusClosedDraftChip, hqPlusRowChip } from './hq-plus-draft-chip'
import { useHqClosedDid } from './use-hq-closed-did'
import type { HqPlusWorkActions } from './HqPlusWork'
import { HQ_PLUS_WORK_CLOSED_HEADING } from './hq-plus-work-view'

export function HqPlusClosedToday({
  sessions,
  actions,
  hidden
}: {
  sessions: readonly HqLiveSession[]
  actions: HqPlusWorkActions
  /** During a search; mounted still, so the fold is as he left it after. */
  hidden: boolean
}): React.JSX.Element | null {
  const [showClosed, setShowClosed] = useState(false)
  const [allClosed, setAllClosed] = useState(false)
  const didOf = useHqClosedDid(
    allClosed ? sessions : sessions.slice(0, HQ_PLUS_CLOSED_FIRST),
    showClosed && !hidden,
    actions.now
  )
  if (hidden || sessions.length === 0) {
    return null
  }
  return (
    <Collapsible open={showClosed} onOpenChange={setShowClosed}>
      <HqPlusOtherProjects
        label={translate('auto.hqPlus.work.closedActiveToday', HQ_PLUS_WORK_CLOSED_HEADING, {
          count: sessions.length
        })}
        expanded={showClosed}
        onToggle={() => setShowClosed(!showClosed)}
      />
      <CollapsibleContent animation="height">
        <HqPlusClosedRows
          chats={sessions}
          all={allClosed}
          showAllWord={translate('auto.hqPlus.brain.showAll', 'Show all')}
          onShowAll={() => setAllClosed(true)}
          row={(session) => {
            const draft = actions.draftOfSession?.(session.sessionId)
            return (
              <HqPlusClosedRow
                key={session.sessionId}
                name={session.name ?? translate('auto.hqPlus.chat', 'chat')}
                did={didOf(session)}
                draft={hqPlusRowChip(hqPlusClosedDraftChip(draft), draft)}
                project={session.project}
                color={session.project ? actions.colorOfProject(session.project) : null}
                age={formatRelativeTime(hqLastTouchedAt(session), actions.now)}
                title={translate('auto.hqPlus.bringBackChat', 'Bring back chat')}
                onOpen={() => actions.onOpenClosed(session)}
              />
            )
          }}
        />
      </CollapsibleContent>
    </Collapsible>
  )
}
