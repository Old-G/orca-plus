// Custom build (T21, owner 23.12): «Closed · active today» — every chat of the day that is closed now, folded.
import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { formatRelativeTime } from '@/components/activity/threads/activity-thread-presentation'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'
import { hqLastTouchedAt, type HqLiveSession } from '../../../../../shared/hq-sessions'
import { hqPlusDraftChip } from './hq-plus-draft-chip'
import type { HqPlusWorkActions } from './HqPlusWork'
import { ProjectChip, StatusChip } from './HqPlusWorkRow'
import { HQ_PLUS_WORK_CLOSED_HEADING } from './hq-plus-work-view'

/** A day closes 80+ chats; the rest wait behind «Show all». */
const SHOWN_FIRST = 20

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
  const closedShown = allClosed ? sessions : sessions.slice(0, SHOWN_FIRST)
  if (hidden || sessions.length === 0) {
    return null
  }
  return (
    <Collapsible open={showClosed} onOpenChange={setShowClosed}>
      <button
        type="button"
        className="hqp-idle-h hqw-closed-h"
        aria-expanded={showClosed}
        onClick={() => setShowClosed(!showClosed)}
      >
        <span className="hqp-caret" data-open={showClosed} aria-hidden="true">
          ▸
        </span>
        {translate('auto.hqPlus.work.closedActiveToday', HQ_PLUS_WORK_CLOSED_HEADING, {
          count: sessions.length
        })}
      </button>
      <CollapsibleContent animation="height">
        <div className="hqw-closed">
          {closedShown.map((session) => (
            <button
              key={session.sessionId}
              type="button"
              className="hqw-closed-row"
              title={translate('auto.hqPlus.bringBackChat', 'Bring back chat')}
              onClick={() => actions.onOpenClosed(session)}
            >
              <span className="hqw-tt">
                {session.name ?? translate('auto.hqPlus.chat', 'chat')}
                {/* Custom build (hq-plus-draft-status): a closed chat keeps its unsent words. */}
                {actions.draftOfSession?.(session.sessionId)?.trim() ? (
                  <>
                    {' '}
                    <StatusChip
                      chip={hqPlusDraftChip(
                        { label: translate('auto.hqPlus.work.closedChat', 'closed'), tone: '' },
                        actions.draftOfSession(session.sessionId)
                      )}
                      draft={actions.draftOfSession(session.sessionId)}
                    />
                  </>
                ) : null}
              </span>
              {session.project ? (
                <ProjectChip
                  name={session.project}
                  color={actions.colorOfProject(session.project)}
                />
              ) : (
                <span />
              )}
              <span className="hqw-age">
                {formatRelativeTime(hqLastTouchedAt(session), actions.now)}
              </span>
            </button>
          ))}
          {closedShown.length < sessions.length ? (
            <button
              type="button"
              className="hqp-link hqw-closed-all"
              onClick={() => setAllClosed(true)}
            >
              {translate('auto.hqPlus.brain.showAll', 'Show all')}
            </button>
          ) : null}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
