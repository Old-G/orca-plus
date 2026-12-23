// Custom build (headquarters)
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Platform, Pressable, ScrollView, Text, View, type ViewStyle } from 'react-native'
import {
  readHeadquarters,
  questionReading,
  workStatus,
  sourceLabel,
  type HeadquartersCard
} from '../../../src/shared/hq-headquarters'
import {
  selectCard,
  selectedCard,
  type HeadquartersSelection
} from '../../../src/shared/hq-headquarters-selection'
import { withOpenChats } from '../../../src/shared/hq-headquarters-chats'
import type { HqBoardWire } from '../../../src/shared/hq-board-wire'
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import type { HqFeedResult } from '../../../src/shared/hq-plus-screen'
import { hqPlusPhoneChatSession } from './hq-plus-phone-feed'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { MobileBoardInbox, useBoardInbox } from './MobileBoardInbox'
import { HeadquartersCards, useHeadquartersCards } from './MobileHeadquartersCards'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import { BoardOutbox, MobileWorkReview } from './MobileBoardReview'
import { MobileBoard } from './MobileBoard'
import { BoardChats } from './MobileBoardChats'
import { headquartersStyles as styles } from './mobile-headquarters-overview-styles'
import { hqpStyles } from './hq-plus-phone-theme'
import { MobileHeadquartersNotice } from './MobileHeadquartersNotice'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import { hqStoppedSeen } from './hq-plus-phone-operations'
import { useOverviewPalette } from './hq-overview-phone-theme'
import { MobileHeadquartersDetail } from './MobileHeadquartersDetail'
import { MobileHeadquartersOverview } from './MobileHeadquartersOverview'

// Under an open work the overview keeps its layout and scroll, out of reach of touch and focus.
const covered = {
  pointerEvents: 'none',
  ...(Platform.OS === 'web' ? { visibility: 'hidden' } : null)
} as ViewStyle

export function MobileHeadquarters({
  board = false,
  failed = false,
  inboxContext,
  focusCard,
  client = null,
  hostId,
  onNavigate,
  feed,
  room,
  chats,
  allChats = chats,
  wire = null,
  wireLoading = false,
  onNotice,
  search,
  now,
  initialWorkId,
  initialRecentWorkId,
  onLeaveLink,
  onOpen,
  onRefresh,
  onFeed,
  onSearch
}: {
  board?: boolean
  failed?: boolean
  inboxContext?: HqpFeedContext
  focusCard?: string
  client?: RpcClient | null
  hostId?: string | null
  onNavigate?: (href: string) => void
  feed: HqFeedResult | null
  room: string | null
  chats: HqChatWireItem[]
  /** The Board's rows open any of these, whatever room the chat is in. */
  allChats?: HqChatWireItem[]
  wire?: HqBoardWire | null
  wireLoading?: boolean
  onNotice?: (text: string) => void
  search: string | null
  now: number
  initialWorkId: string | null
  initialRecentWorkId?: string | null
  onLeaveLink?: () => void
  onOpen: (item: HqChatWireItem) => void
  onRefresh: () => void
  onFeed: () => void
  onSearch: (query: string | null) => void
}) {
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const palette = useOverviewPalette()
  const [inbox, setInbox] = useState(false)
  const incoming = useBoardInbox(feed, board ? search : null)
  const [selection, setSelection] = useState<HeadquartersSelection | null>(
    initialWorkId ? { workId: initialWorkId, lead: null } : null
  )
  const workId = selection?.workId ?? null
  /** The work a link opened, until its card is read. */
  const linked = useRef(initialWorkId)
  const [recent, setRecent] = useState(initialWorkId ?? initialRecentWorkId ?? null)
  useEffect(() => {
    if (board && focusCard) {
      setSelection(null)
      setInbox(true)
    }
  }, [board, focusCard])
  const snapshot = useMemo(() => readHeadquarters(feed?.headquarters), [feed])
  const cards = useMemo(
    () =>
      snapshot && snapshot.room === room
        ? withOpenChats(
            snapshot,
            chats.flatMap((chat) => {
              const session = hqPlusPhoneChatSession(chat)
              return session
                ? [
                    {
                      session,
                      connectors: chat.connectors,
                      title: chat.title || chat.projectName,
                      project: chat.projectName,
                      at: chat.sortAt,
                      lead: !!chat.lead,
                      group: chat.group,
                      needsOwner: chat.group === 'needs'
                    }
                  ]
                : []
            })
          )
        : [],
    [snapshot, chats, room]
  )
  const selected = selectedCard(cards, selection, room, (lead) =>
    chats.some((chat) => chat.group === 'working' && hqPlusPhoneChatSession(chat) === lead)
  )
  const open = useCallback(
    (card: HeadquartersCard) => {
      linked.current = null
      setSelection(selectCard(card))
      if (client && card.stopped && card.lead) {
        runRpcOperation(client, hqStoppedSeen, { sessionId: card.lead })
          .catch((error: unknown) =>
            console.warn('[hq-stopped-line] the line was not cleared:', error)
          )
          .finally(onRefresh)
      }
    },
    [client, onRefresh]
  )
  useEffect(() => {
    const card = linked.current ? cards.find((item) => item.workId === linked.current) : undefined
    if (card) {
      open(card)
    }
  }, [cards, open])
  const toOverview = useCallback(() => {
    linked.current = null
    setSelection(null)
    if (initialWorkId) {
      onLeaveLink?.()
    }
  }, [initialWorkId, onLeaveLink])
  const asks = useHeadquartersCards({
    ctx: board ? undefined : inboxContext,
    rows: incoming,
    works: cards,
    workId,
    gone: !!workId && !selected && snapshot?.room === room,
    focusCard,
    onWork: open,
    onOverview: toOverview
  })
  if (board && !workId) {
    return (
      <View style={styles.feed}>
        {inboxContext ? (
          <View style={styles.bar}>
            {[false, true].map((shown) => (
              <Pressable
                key={String(shown)}
                accessibilityRole="button"
                accessibilityState={{ selected: inbox === shown }}
                style={[styles.action, inbox === shown && styles.active]}
                onPress={() => setInbox(shown)}
              >
                <Text style={hqpStyles.buttonLabel}>
                  {shown ? `Inbox · ${incoming.length}` : 'Board'}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        {inbox && inboxContext ? (
          <MobileBoardInbox rows={incoming} focus={focusCard} ctx={inboxContext} />
        ) : (
          <MobileBoard
            wire={wire}
            room={room}
            search={search}
            chats={allChats}
            now={now}
            loading={wireLoading}
            client={client}
            header={<BoardOutbox room={room} client={client} onChanged={onRefresh} />}
            onOpen={onOpen}
            onNotice={onNotice}
            onRefresh={onRefresh}
          />
        )}
      </View>
    )
  }
  if (!board && (failed || !feed || !snapshot || snapshot.room !== room || wireLoading)) {
    // Why wireLoading: with no chats read yet, every open question would show as a Reminder.
    const mode = failed ? 'error' : feed && !snapshot ? 'unsupported' : 'loading'
    return <MobileHeadquartersNotice mode={mode} onPress={failed ? onRefresh : onFeed} />
  }
  if (!feed || (snapshot && snapshot.room !== room)) {
    return <Text style={styles.message}>Loading work…</Text>
  }
  if (!snapshot) {
    return (
      <View style={styles.detail}>
        <Text style={styles.body}>
          Update the Mac for Headquarters. You can still use the original Feed.
        </Text>
        <Pressable accessibilityRole="button" style={styles.action} onPress={onFeed}>
          <Text style={hqpStyles.link}>Open Feed</Text>
        </Pressable>
      </View>
    )
  }
  // The work's live parts, shared by the Board and the overview details.
  const body = board ? styles.body : [styles.body, { color: palette.fg }]
  const hint = board ? hqpStyles.hint : [hqpStyles.hint, { color: palette.mute }]
  const rest = selected ? (
    <>
      {!board && inboxContext ? (
        <HeadquartersCards rows={asks.page} focus={focusCard} ctx={inboxContext} />
      ) : null}
      {selected.stopped ? (
        <>
          <Text style={hint}>
            {selected.stopped.closed
              ? t('headquarters.chatClosed', 'Chat closed')
              : t('headquarters.chatStopped', 'Chat stopped')}{' '}
            · {new Date(selected.stopped.at).toLocaleString(locale)}
          </Text>
          <Text selectable style={body}>
            {selected.stopped.text}
          </Text>
        </>
      ) : null}
      <View
        style={!board && (selected.lead || selected.members.length) ? styles.embedded : undefined}
      >
        <BoardChats
          key={JSON.stringify([selected.workId, selected.lead, selected.worktreeId])}
          card={selected}
          chats={chats}
          hostId={hostId}
          client={client}
          onNavigate={onNavigate}
          onOpen={onOpen}
          board={board}
        />
      </View>
      {selected.goal ? <Text style={body}>{selected.goal}</Text> : null}
      {selected.total > 0 ? (
        <Text style={hint}>
          {board
            ? `${selected.finished}/${selected.total} steps closed`
            : t('headquarters.progress', '{{finished}} of {{total}} steps closed', {
                finished: selected.finished,
                total: selected.total
              })}
          {selected.previous &&
            ` · ${t('headquarters.previously', 'Previously')} ${selected.previous.finished}/${selected.previous.total}`}
        </Text>
      ) : null}
      {selected.next ? <Text style={body}>{selected.next}</Text> : null}
      {selected.decision ? <Text style={body}>{selected.decision}</Text> : null}
      {selected.result && (
        <Text style={body}>
          {t('headquarters.review', 'Local review')} ·{' '}
          {selected.result.stale
            ? t('headquarters.resultChanged', 'Changed')
            : selected.result.phase}{' '}
          · {selected.result.evidence || selected.result.scope || selected.result.reason}
        </Text>
      )}
      {selected.sources?.map((s) => (
        <Text key={JSON.stringify([s.place, s.thread])} style={hint}>
          {s.provider} · {t('headquarters.updates', 'Updates {{total}}', { total: s.count })} ·{' '}
          {s.last ? new Date(s.last).toLocaleString() : t('headquarters.noEvents', 'No events yet')}
        </Text>
      ))}
      {board && inboxContext ? (
        <MobileBoardInbox rows={incoming} ctx={inboxContext} work={selected} />
      ) : null}
      {selected.decisions
        .filter((d) => !inboxContext || !incoming.some((i) => i.id === d.id))
        .map((d) => (
          <Text key={d.id} style={body}>
            {d.source} · {d.title}
          </Text>
        ))}
      {selected.questions.map((q) => (
        <View key={q.id} style={[styles.thread, !board && { borderTopColor: palette.line }]}>
          <Text style={hint}>
            {q.source} ·{' '}
            {q.pending
              ? t('headquarters.answer', 'Unread answer')
              : q.open
                ? t('headquarters.waiting', 'Waiting')
                : t('headquarters.closed', 'Closed')}
          </Text>
          {q.reading && <Text style={hint}>{questionReading(q.reading)}</Text>}
          <Text style={[styles.title, !board && { color: palette.fg }]}>{q.title}</Text>
          {q.answers.map((a) => (
            <Text style={body} key={a.id}>
              {a.correction ? `${t('headquarters.correction', 'Correction')} · ` : ''}
              {a.text}
            </Text>
          ))}
        </View>
      ))}
      {selected.result && (
        <View style={!board ? styles.embedded : undefined}>
          <MobileWorkReview
            key={selected.result.token}
            client={client}
            card={selected}
            onChanged={onRefresh}
          />
        </View>
      )}
    </>
  ) : null
  if (!board) {
    return (
      <View style={styles.feed}>
        <View
          style={[styles.feed, workId ? covered : null]}
          aria-hidden={!!workId}
          accessibilityElementsHidden={!!workId}
          importantForAccessibility={workId ? 'no-hide-descendants' : 'auto'}
        >
          <MobileHeadquartersOverview
            cards={asks.works}
            loose={asks.loose}
            focus={focusCard}
            focused={asks.focused}
            inboxContext={inboxContext}
            search={search}
            now={now}
            recentWorkId={recent}
            onSearch={onSearch}
            onOpen={(id) => {
              setRecent(id)
              const card = cards.find((item) => item.workId === id)
              if (card) {
                open(card)
              }
            }}
            onRefresh={onRefresh}
          />
        </View>
        {workId ? (
          <MobileHeadquartersDetail card={asks.settled(selected)} onBack={toOverview}>
            {rest}
          </MobileHeadquartersDetail>
        ) : null}
      </View>
    )
  }
  return (
    <ScrollView contentContainerStyle={styles.detail}>
      <Pressable accessibilityRole="button" style={styles.action} onPress={toOverview}>
        <Text style={hqpStyles.link}>‹ Back to Board</Text>
      </Pressable>
      {selected ? (
        <View style={styles.card}>
          <Text style={hqpStyles.label}>
            {workStatus(selected)} · {sourceLabel(selected) || selected.project || selected.origin}
          </Text>
          <Text style={styles.title}>{selected.title}</Text>
          <Text style={hqpStyles.hint}>
            {selected.plan || selected.origin} · {new Date(selected.at).toLocaleString()}
          </Text>
          {rest}
        </View>
      ) : (
        <Text style={styles.body}>Work unavailable in this room.</Text>
      )}
    </ScrollView>
  )
}
