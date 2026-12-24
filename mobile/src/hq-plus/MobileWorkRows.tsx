// Custom build (work-on-phone): Work on the phone page: the Mac's own blocks and rows
// (src/shared/hq-plus-views), fed from what the Mac sent. Nothing of React Native here, so the desktop's
// tests can hold it against the Mac's Work.
import { useState } from 'react'
import type { HqWorkClosedChat, HqWorkRoom } from '../../../src/shared/hq-board-wire'
import {
  HqPlusOtherProjects,
  HqPlusRunHead,
  HqPlusRunTitle
} from '../../../src/shared/hq-plus-views/HqPlusBoardCards'
import { HqPlusRow } from '../../../src/shared/hq-plus-views/HqPlusBoardRow'
import {
  HqPlusClosedRow,
  HqPlusClosedRows,
  HqPlusNeedCard,
  HqPlusNeeds,
  HqPlusWorkHeads
} from '../../../src/shared/hq-plus-views/HqPlusWorkParts'
import { hqPlusRootClass } from '../../../src/shared/hq-plus-views/hq-plus-look'
import { relativeTimeWords } from '../../../src/shared/i18n/relative-time-words'

type Translate = (key: string, fallback: string, values?: Record<string, string>) => string

export function MobileWorkRows({
  work,
  dark,
  searched,
  now,
  locale,
  t,
  onOpen,
  onOpenClosed
}: {
  work: HqWorkRoom
  dark: boolean
  /** The screen's own search already narrowed `work`. */
  searched: boolean
  now: number
  /** The language the ages are written in. */
  locale: string
  t: Translate
  onOpen: (chat: { key: string; name: string }) => void
  onOpenClosed: (chat: HqWorkClosedChat) => void
}) {
  const [showClosed, setShowClosed] = useState(false)
  const [allClosed, setAllClosed] = useState(false)
  const { needsYou, runs, closed } = work
  const age = (at: number): string => relativeTimeWords(at - now, locale)
  const heads = {
    chat: t('board.chat', 'Chat'),
    project: t('board.project', 'Project'),
    status: t('board.status', 'Status'),
    last: t('board.lastReport', 'Last report'),
    mr: 'MR',
    age: t('board.age', 'Age')
  }
  return (
    <div className={hqPlusRootClass(dark, 'hqp-phone-rows')}>
      <div className="hqw" aria-label={t('board.work', 'Work')}>
        {needsYou.length > 0 ? (
          <HqPlusNeeds
            label={t('board.needsYou', 'NEEDS YOU · {{count}}', { count: String(needsYou.length) })}
          >
            {needsYou.map(({ key, ...card }) => (
              <HqPlusNeedCard
                key={key}
                {...card}
                openWord={t('board.open', 'Open')}
                onOpen={() => onOpen({ key, name: card.task })}
              />
            ))}
          </HqPlusNeeds>
        ) : null}
        {runs.length === 0 ? (
          <p className="hqp-empty hqp-quiet">
            {searched
              ? t('board.noMatch', 'no such project')
              : t(
                  'board.workEmpty',
                  'No chat has started others yet. A lead chat and its workers show here.'
                )}
          </p>
        ) : null}
        {runs.map((run) => (
          <section key={run.key} className="hqw-run">
            <HqPlusRunHead
              title={
                <HqPlusRunTitle
                  kind={run.lead ? t('board.lead', 'LEAD') : heads.chat}
                  title={run.title}
                  projects={run.projects}
                  hint={run.hint}
                  onOpen={() => onOpen({ key: run.head, name: run.title })}
                />
              }
              summary={run.count}
              fold={null}
            />
            <div className="hqw-table">
              <HqPlusWorkHeads words={heads} />
              {run.rows.map((row) => (
                <HqPlusRow
                  key={row.key}
                  name={row.name}
                  project={row.project}
                  projectColor={row.color}
                  tile={null}
                  depth={row.depth}
                  childCount={row.children}
                  chip={row.status}
                  idle={t('board.idle', 'Idle')}
                  last={row.last}
                  title={row.last.slice(0, 300) || undefined}
                  mr={row.mr}
                  age={row.at ? age(row.at) : ''}
                  you={row.you}
                  live={row.live}
                  onOpen={() => onOpen(row)}
                />
              ))}
            </div>
          </section>
        ))}
        {closed.length > 0 ? (
          <div>
            <HqPlusOtherProjects
              label={t('board.closedToday', 'Closed · active today · {{count}}', {
                count: String(closed.length)
              })}
              expanded={showClosed}
              onToggle={() => setShowClosed(!showClosed)}
            />
            {showClosed ? (
              <HqPlusClosedRows
                chats={closed}
                all={allClosed}
                showAllWord={t('board.showAll', 'Show all')}
                onShowAll={() => setAllClosed(true)}
                row={(chat) => (
                  <HqPlusClosedRow
                    key={chat.sessionId}
                    name={chat.name ?? t('board.unnamedChat', 'chat')}
                    draft={chat.draft}
                    project={chat.project}
                    color={chat.color}
                    age={age(chat.at)}
                    title={t('board.bringBack', 'Bring back chat')}
                    onOpen={() => onOpenClosed(chat)}
                  />
                )}
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
