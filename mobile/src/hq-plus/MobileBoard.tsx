// Custom build (board-on-phone, owner 22.12): the Mac's Board on the phone — the same projects, a lead in
// each, its workers under it, the same words. The Mac works it out; the phone only draws it.
import { useMemo, useState, type ReactElement } from 'react'
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native'
import {
  hqBoardIsStale,
  hqBoardOfRoom,
  hqBoardSearch,
  type HqBoardProject,
  type HqBoardRow,
  type HqBoardWire
} from '../../../src/shared/hq-board-wire'
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import { hqPlusStamp } from '../../../src/shared/hq-plus-stamp'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { MobileBoardRows } from './MobileBoardRows'
import { hqp, HQP_TOUCH, hqpStyles } from './hq-plus-phone-theme'

export function MobileBoard({
  wire,
  room,
  search,
  chats,
  now,
  loading,
  header,
  onOpen,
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
  onNotice?: (text: string) => void
  onRefresh: () => void
}) {
  const t = useMobileTranslation()
  const dark = useMobileColorScheme() === 'dark'
  const [showOther, setShowOther] = useState(false)
  const board = useMemo(() => {
    const found = hqBoardOfRoom(wire, room)
    return found && hqBoardSearch(found, search ?? '')
  }, [wire, room, search])
  const open = (row: HqBoardRow): void => {
    const chat = chats.find((entry) => entry.key === row.key)
    if (chat) {
      onOpen(chat)
    } else {
      onNotice?.(t('board.gone', '«{{name}}» opens only on the Mac.', { name: row.name }))
    }
  }
  const rowsOf = (rows: readonly HqBoardRow[], block: 'hqw-team' | 'hqw-loose') => (
    <MobileBoardRows rows={rows} block={block} dark={dark} now={now} t={t} onOpen={open} />
  )
  const card = (project: HqBoardProject) => (
    <View key={project.key} style={styles.project}>
      <View style={styles.head}>
        <Text style={styles.projectName} numberOfLines={1}>
          {project.name}
        </Text>
        {project.slug !== project.name ? (
          <Text style={[hqpStyles.label, styles.slug]} numberOfLines={1}>
            {project.slug}
          </Text>
        ) : null}
      </View>
      {project.runs.map((run) => (
        <View key={run.key}>
          <View style={styles.run}>
            <Text style={styles.runTitle} numberOfLines={1}>
              <Text style={hqpStyles.label}>
                {run.rows.some((row) => row.lead)
                  ? t('board.lead', 'Lead')
                  : t('board.chat', 'Chat')}
              </Text>
              {run.title ? `  ${run.title}` : ''}
            </Text>
            <Text style={styles.meta}>{run.count}</Text>
          </View>
          {rowsOf(run.rows, 'hqw-team')}
        </View>
      ))}
    </View>
  )
  const other = board?.other ?? []
  return (
    <FlatList
      data={board?.active ?? []}
      keyExtractor={(project) => project.key}
      renderItem={({ item }) => card(item)}
      refreshing={false}
      onRefresh={onRefresh}
      contentContainerStyle={styles.list}
      ListHeaderComponent={
        <View style={styles.top}>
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
        </View>
      }
      ListEmptyComponent={
        board && (board.loose.length > 0 || other.length > 0) ? undefined : (
          <Text style={hqpStyles.hint}>
            {board
              ? search?.trim()
                ? t('board.noMatch', 'No such project or lead.')
                : t('board.empty', 'No open chats here.')
              : loading
                ? t('board.loading', 'Loading the Board…')
                : t(
                    'board.missing',
                    'The Mac has not sent this Board yet. Open Orca+ there, or update it if it is older than this phone.'
                  )}
          </Text>
        )
      }
      ListFooterComponent={
        board ? (
          <View style={styles.top}>
            {board.loose.length > 0 ? (
              <View style={styles.project}>
                <View style={styles.head}>
                  <Text style={hqpStyles.label}>
                    {t('board.noLead', 'No lead')} · {board.loose.length}
                  </Text>
                </View>
                {rowsOf(board.loose, 'hqw-loose')}
              </View>
            ) : null}
            {other.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: showOther }}
                style={styles.other}
                onPress={() => setShowOther((shown) => !shown)}
              >
                <Text style={hqpStyles.buttonLabel}>
                  {showOther ? '▾' : '▸'} {t('board.other', 'Other projects')} · {other.length}
                </Text>
              </Pressable>
            ) : null}
            {showOther ? other.map(card) : null}
          </View>
        ) : undefined
      }
    />
  )
}

const styles = StyleSheet.create({
  list: { padding: 12, gap: 12, paddingBottom: 40 },
  top: { gap: 12 },
  project: {
    backgroundColor: hqp.card,
    borderWidth: 1,
    borderColor: hqp.line,
    borderRadius: 14,
    overflow: 'hidden'
  },
  head: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10
  },
  projectName: { flexShrink: 1, color: hqp.fg, fontSize: 16, fontWeight: '700' },
  slug: { flexShrink: 1, textTransform: 'none', letterSpacing: 0 },
  run: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderTopWidth: 1,
    borderTopColor: hqp.line,
    backgroundColor: hqp.soft
  },
  runTitle: { flex: 1, minWidth: 0, color: hqp.mute, fontSize: 12.5, fontWeight: '600' },
  meta: { color: hqp.faint, fontSize: 12, fontVariant: ['tabular-nums'] },
  notice: {
    color: hqp.mute,
    fontSize: 13,
    lineHeight: 18,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: hqp.line2
  },
  other: { minHeight: HQP_TOUCH, justifyContent: 'center', alignItems: 'flex-start' }
})
