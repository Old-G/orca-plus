// Custom build (hq-plus-views): the phone's own cards inside the Mac's Board column (MobileBoardColumn).
import { useMemo } from 'react'
import { hqPlusActivityRows, hqPlusActivityText } from '../../../src/shared/hq-plus-activity'
import type { HqPlusCard, HqPlusLogItem } from '../../../src/shared/hq-plus-log'
import type { HqPlusProjectFeed } from '../../../src/shared/hq-plus-project-cards'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { hqpColumnHeld, hqpLeaving, hqpPhoneColumn, type HqpDayRead } from './hq-plus-phone-column'
import type { HqpDraftWords } from './hqp-card-settling'
import { MobileBoardColumn } from './MobileBoardColumn'
import { BoardOutboxItem, useBoardOutbox } from './MobileBoardReview'
import { MobileHqPlusCard } from './MobileHqPlusCard'
import { MobileHqPlusProjectCard } from './MobileHqPlusProjectCard'
import { ChatRow, Line, Person, type HqpProjectContext } from './MobileHqPlusProjectParts'
import { clock } from './mobile-hq-plus-parts'

export type MobileBoardColumnInput = {
  dock: HqPlusProjectFeed
  /** The day's rows, or why there are none to show. */
  activity: readonly HqPlusLogItem[] | 'loading' | 'failed'
  day: HqpDayRead | null
  /** Open cards already answered here, which no block shows. */
  leaving: readonly HqPlusCard[]
  /** Kept by the screen: this column goes with every failed read. */
  wordsOf: (draftId: string) => HqpDraftWords
  ctx: HqpProjectContext
}

export function MobileBoardBlocks({
  dock,
  activity,
  day,
  leaving,
  wordsOf,
  ctx: screen,
  open,
  focus,
  room
}: MobileBoardColumnInput & {
  /** Every open card of the room. */
  open: readonly HqPlusCard[]
  focus: string | null
  room: string | null
}) {
  const t = useMobileTranslation()
  const dark = useMobileColorScheme() === 'dark'
  const { client, onChanged, chatOf, openChat } = screen.feed
  const outbox = useBoardOutbox({ client, room, onChanged })
  const { said, changed } = outbox
  const items = useMemo(() => {
    const { drafts } = hqpLeaving(leaving)
    return outbox.items.filter((item) => !drafts.has(item.draftId))
  }, [outbox.items, leaving])
  const listed = useMemo(() => new Set(items.map((item) => item.draftId)), [items])
  // Why: a message decided on its card must leave the held list too, or it comes back as a second card.
  const ctx: HqpProjectContext = {
    ...screen,
    feed: { ...screen.feed, onChanged: changed, outbox: { listed, wordsOf } }
  }
  const column = useMemo(() => hqpPhoneColumn({ dock, open, day }), [dock, open, day])
  const held = hqpColumnHeld(column, items, listed)
  const linesOf = (rows: readonly HqPlusLogItem[]) =>
    hqPlusActivityRows(rows).map((row) => {
      const chat = chatOf(row.sessionId)
      return {
        id: row.id,
        mark: row.mark,
        time: clock(row.at),
        text: hqPlusActivityText(row),
        go: chat && { word: t('board.openChat', 'chat ›'), open: () => openChat(chat) }
      }
    })
  return (
    <MobileBoardColumn
      dark={dark}
      column={column}
      activity={
        activity === 'loading'
          ? t('board.activityLoading', 'reading the day…')
          : activity === 'failed'
            ? t('board.activityFailed', 'the day could not be read from the Mac')
            : linesOf(activity)
      }
      outgoing={{
        count: held.length,
        said,
        list: held.map((item) => (
          <BoardOutboxItem
            key={item.draftId}
            item={item}
            words={wordsOf(item.draftId)}
            client={client}
            onChanged={changed}
          />
        ))
      }}
      focus={focus}
      t={t}
      parts={{
        row: (row, state) =>
          row.type === 'ask' ? (
            <ChatRow chat={row.chat} open={state.open} onToggle={state.onToggle} ctx={ctx} />
          ) : row.type === 'approve' ? (
            <MobileHqPlusCard card={row.line.card} flash={state.flash} ctx={ctx.feed} />
          ) : (
            <Line line={row.line} unsorted={row.unsorted} ctx={ctx} {...state} />
          ),
        chat: (chat, state) => <ChatRow chat={chat} ctx={ctx} {...state} />,
        person: (person) => <Person person={person} ctx={ctx} />,
        project: (card) => <MobileHqPlusProjectCard card={card} ctx={ctx} />
      }}
    />
  )
}
