// Custom build (hq-plus-views): the Board's rows on the phone page: the Mac's own row
// (src/shared/hq-plus-views) in the boxes its stylesheet knows it by, fed from what the Mac sent.
// Nothing of React Native here, so the desktop's tests can hold it against the Mac's row.
import type { HqBoardRow } from '../../../src/shared/hq-board-wire'
import { hqPlusShortAge } from '../../../src/shared/hq-plus-short-age'
import { HqPlusBoardRow } from '../../../src/shared/hq-plus-views/HqPlusBoardRow'
import { hqPlusRootClass } from '../../../src/shared/hq-plus-views/hq-plus-look'

type Translate = (key: string, fallback: string, values?: Record<string, string>) => string

function BoardRow({
  row,
  now,
  t,
  onOpen
}: {
  row: HqBoardRow
  now: number
  t: Translate
  onOpen: () => void
}) {
  return (
    <HqPlusBoardRow
      row={{
        name: row.name,
        project: row.project,
        projectColor: row.color,
        tile: { letters: row.letters, color: row.color },
        depth: row.depth,
        childCount: row.children ?? 0,
        chip: row.status,
        idle: t('board.idle', 'Idle'),
        // As on the Mac: the board names chats, their words are read in the chat.
        last: '',
        mr: row.mr,
        age: row.at ? hqPlusShortAge(row.at, now) : '',
        title: row.project,
        lead: row.lead,
        urgent: row.urgent,
        you: row.you,
        live: row.live,
        onOpen
      }}
      wait={
        row.wait && {
          label: row.wait.who
            ? t('board.waitingFor', 'Waiting for {{who}}', { who: row.wait.who })
            : t('board.waiting', 'Waiting'),
          text: row.wait.text,
          folds: !!row.wait.who
        }
      }
    />
  )
}

export function MobileBoardRows({
  rows,
  block,
  dark,
  now,
  t,
  onOpen
}: {
  rows: readonly HqBoardRow[]
  /** A lead's block, or the chats without a lead. */
  block: 'hqw-team' | 'hqw-loose'
  dark: boolean
  now: number
  t: Translate
  onOpen: (row: HqBoardRow) => void
}) {
  return (
    <div className={hqPlusRootClass(dark, 'hqp-phone-rows')}>
      <div className="hqw-board">
        <div className={block}>
          <div className="hqw-table">
            {rows.map((row) => (
              <BoardRow key={row.key} row={row} now={now} t={t} onOpen={() => onOpen(row)} />
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
