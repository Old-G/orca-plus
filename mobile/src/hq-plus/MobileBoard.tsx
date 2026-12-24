// Custom build (board-on-phone, owner 22.12): the Mac's Board on the phone — the same projects, a lead in
// each, its workers under it, the same words. The Mac works it out; the phone only draws it.
import { useMemo, type ReactElement } from 'react'
import { RefreshControl, ScrollView, StyleSheet, Text } from 'react-native'
import {
  hqBoardIsStale,
  hqBoardOfRoom,
  hqBoardSearch,
  type HqBoardWire,
  type HqWorkClosedChat
} from '../../../src/shared/hq-board-wire'
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import { hqPlusStamp } from '../../../src/shared/hq-plus-stamp'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { MobileBoardRows } from './MobileBoardRows'
import { MobileWorkRows } from './MobileWorkRows'
import { hqp, hqpStyles } from './hq-plus-phone-theme'

export function MobileBoard({
  wire,
  room,
  search,
  chats,
  now,
  loading,
  header,
  onOpen,
  onOpenClosed,
  onNotice,
  onRefresh
}: {
  wire: HqBoardWire | null
  room: string | null
  search: string | null
  /** Every chat of the Mac, as a lead's worker can sit in another room. */
  chats: readonly HqChatWireItem[]
  now: number
  loading: boolean
  header?: ReactElement
  onOpen: (chat: HqChatWireItem) => void
  /** Set in Work: the same chats as the Mac's Work lays them out, with the day's closed ones. */
  onOpenClosed?: (chat: HqWorkClosedChat) => void
  onNotice?: (text: string) => void
  onRefresh: () => void
}) {
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const dark = useMobileColorScheme() === 'dark'
  const board = useMemo(() => {
    const found = hqBoardOfRoom(wire, room)
    return found && hqBoardSearch(found, search ?? '')
  }, [wire, room, search])
  const open = (row: { key: string; name: string }): void => {
    const chat = chats.find((entry) => entry.key === row.key)
    if (chat) {
      onOpen(chat)
    } else {
      onNotice?.(t('board.gone', '«{{name}}» opens only on the Mac.', { name: row.name }))
    }
  }
  return (
    <ScrollView
      contentContainerStyle={styles.list}
      refreshControl={<RefreshControl refreshing={false} onRefresh={onRefresh} />}
    >
      {header}
      {wire && hqBoardIsStale(wire, now) ? (
        <Text style={styles.notice}>
          {t(
            'board.stale',
            'The Mac’s window is closed or asleep. This is its Board as of {{at}}.',
            { at: hqPlusStamp(wire.computedAt, now) }
          )}
        </Text>
      ) : null}
      {board && onOpenClosed ? (
        board.work ? (
          <MobileWorkRows
            work={board.work}
            dark={dark}
            searched={!!search?.trim()}
            now={now}
            locale={intlLocaleFor(locale)}
            t={t}
            onOpen={open}
            onOpenClosed={onOpenClosed}
          />
        ) : (
          <Text style={hqpStyles.hint}>
            {t(
              'board.workMissing',
              'Work did not come from the Mac. If this stays, update Orca+ there.'
            )}
          </Text>
        )
      ) : wire && board ? (
        <MobileBoardRows
          board={board}
          dark={dark}
          searched={!!search?.trim()}
          now={now}
          computedAt={wire.computedAt}
          t={t}
          onOpen={open}
        />
      ) : (
        <Text style={hqpStyles.hint}>
          {loading
            ? t('board.loading', 'Loading the Board…')
            : t(
                'board.missing',
                'The Mac has not sent this Board yet. Open Orca+ there, or update it if it is older than this phone.'
              )}
        </Text>
      )}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  list: { padding: 12, gap: 12, paddingBottom: 40 },
  notice: {
    color: hqp.mute,
    fontSize: 13,
    lineHeight: 18,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: hqp.line2
  }
})
