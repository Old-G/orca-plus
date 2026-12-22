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
import { HqBoardOpenRows } from '../../../src/shared/hq-board-full-text'
import { parseExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { hqPlusShortAge } from '../../../src/shared/hq-plus-short-age'
import { hqPlusStamp } from '../../../src/shared/hq-plus-stamp'
import { useOptionalHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { rpcClientForExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { hqPlusPhoneChatSession } from './hq-plus-phone-feed'
import { hqp, HQP_TOUCH, hqpStyles } from './hq-plus-phone-theme'
import { useMobileBoardLeadText } from './MobileBoardLeadText'
import { HqpBadge, HqpTile } from './mobile-hq-plus-parts'

type Translate = ReturnType<typeof useMobileTranslation>

function BoardRow({
  row,
  now,
  t,
  showProject,
  rows,
  client,
  sessionId,
  onPress
}: {
  row: HqBoardRow
  now: number
  t: Translate
  showProject: boolean
  rows: HqBoardOpenRows
  client: RpcClient | null
  sessionId: string | null
  onPress: () => void
}) {
  const project = showProject ? row.project : null
  const [tail, setTail] = useState(0)
  const lead = useMobileBoardLeadText({
    row,
    project,
    rows,
    below: tail + ROW_PADDING,
    client,
    sessionId,
    now,
    t
  })
  const indent = row.depth > 0 && { paddingLeft: 12 + Math.min(row.depth, 3) * 14 }
  // Why a wrapper: the row is a button, and «Show all» must not open the chat.
  return (
    <View style={[styles.rowFrame, row.lead && styles.lead]}>
      <Pressable
        accessibilityRole="button"
        onPress={onPress}
        style={({ pressed }) => [
          styles.row,
          row.summary && styles.leadRow,
          indent,
          pressed && hqpStyles.pressed
        ]}
      >
        <View style={styles.line}>
          <HqpTile name={row.project} letters={row.letters} color={row.color} small />
          <Text style={[styles.name, row.lead && styles.leadName]} numberOfLines={1}>
            {row.name}
          </Text>
          {row.status ? (
            <HqpBadge badge={row.status} />
          ) : (
            <Text style={styles.meta}>{t('board.idle', 'Idle')}</Text>
          )}
          {row.summary && row.mr ? <Text style={styles.meta}>{row.mr}</Text> : null}
          <Text style={[styles.meta, styles.age]}>{row.at ? hqPlusShortAge(row.at, now) : ''}</Text>
        </View>
        {!row.summary && (row.last || row.mr || project) ? (
          <View style={styles.line}>
            <Text style={styles.says} numberOfLines={1}>
              {[project, row.last].filter(Boolean).join(' · ')}
            </Text>
            {row.mr ? <Text style={styles.meta}>{row.mr}</Text> : null}
          </View>
        ) : null}
        {row.summary || lead.lines || row.ask || row.wait ? (
          <View>
            {lead.lines}
            {/* What stands under the lines does not move with them; the button's place counts from it. */}
            <View onLayout={({ nativeEvent }) => setTail(nativeEvent.layout.height)}>
              {row.ask ? (
                <Text style={[styles.ask, row.summary && styles.askUnder]} numberOfLines={2}>
                  {t('board.yourMove', 'Your move')} · {row.ask}
                </Text>
              ) : null}
              {row.wait ? (
                <Text
                  style={[styles.wait, (row.summary || row.ask) && styles.waitUnder]}
                  numberOfLines={1}
                >
                  {[
                    row.wait.who
                      ? t('board.waitingFor', 'Waiting for {{who}}', { who: row.wait.who })
                      : t('board.waiting', 'Waiting'),
                    row.wait.text
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              ) : null}
            </View>
          </View>
        ) : null}
      </Pressable>
      {lead.toggle}
      {lead.full}
    </View>
  )
}

export function MobileBoard({
  wire,
  room,
  search,
  chats,
  now,
  loading,
  client = null,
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
  /** Reads a lead's whole text once its row is opened. */
  client?: RpcClient | null
  header?: ReactElement
  onOpen: (chat: HqChatWireItem) => void
  onNotice?: (text: string) => void
  onRefresh: () => void
}) {
  const t = useMobileTranslation()
  const gates = useOptionalHostProtocolGates()
  // Kept here: the list unmounts a row scrolled away.
  const [rows] = useState(() => new HqBoardOpenRows())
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
  /** A lead's chat and the way to the host it runs on. */
  const chatOf = (row: HqBoardRow): { sessionId: string | null; client: RpcClient | null } => {
    const chat = row.lead ? chats.find((entry) => entry.key === row.key) : undefined
    if (!chat || !client) {
      return { sessionId: null, client: null }
    }
    const host = parseExecutionHostId(chat.executionHostId)
    const server = host?.kind === 'runtime' ? host.id : undefined
    return {
      sessionId: hqPlusPhoneChatSession(chat),
      client: rpcClientForExecutionHost(client, gates?.hostCapabilities ?? [], server)
    }
  }
  const rowOf = (row: HqBoardRow, project: string | null) => (
    <BoardRow
      key={row.key}
      row={row}
      now={now}
      t={t}
      showProject={row.project !== project}
      rows={rows}
      {...chatOf(row)}
      onPress={() => open(row)}
    />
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
          {run.rows.map((row) => rowOf(row, project.slug))}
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
                {board.loose.map((row) => rowOf(row, null))}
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

const ROW_PADDING = 8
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
  rowFrame: { borderTopWidth: 1, borderTopColor: hqp.line },
  row: {
    minHeight: Math.max(HQP_TOUCH, 52),
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: ROW_PADDING
  },
  // It opens and closes: a floor above its own height would hold the motion.
  leadRow: { minHeight: HQP_TOUCH, justifyContent: 'flex-start' },
  lead: { backgroundColor: hqp.soft },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { flex: 1, minWidth: 0, color: hqp.fg, fontSize: 14.5, fontWeight: '500' },
  leadName: { fontWeight: '700' },
  meta: { color: hqp.faint, fontSize: 12, fontVariant: ['tabular-nums'] },
  age: { minWidth: 26, textAlign: 'right' },
  says: { flex: 1, minWidth: 0, color: hqp.mute, fontSize: 13, lineHeight: 18 },
  ask: { color: hqp.amber, fontSize: 12, lineHeight: 16, fontWeight: '600' },
  askUnder: { paddingTop: 2 },
  wait: { color: hqp.faint, fontSize: 12.5, lineHeight: 17 },
  waitUnder: { paddingTop: 4 },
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
