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
import { hqSpaceOf, type HqSpace } from '../../../src/shared/hq-spaces'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import type { HqFeedResult } from '../../../src/shared/hq-plus-screen'
import { hqPlusPhoneChatSession } from './hq-plus-phone-feed'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { MobileBoardInbox, useBoardInbox } from './MobileBoardInbox'
import { useHeadquartersCards } from './MobileHeadquartersCards'
import { hqpLeaving } from './hq-plus-phone-column'
import { useHqpCardSettling } from './hqp-card-settling'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import { MobileWorkReview } from './MobileBoardReview'
import { MobileBoard } from './MobileBoard'
import { MobileBoardBlocks, type MobileBoardColumnInput } from './MobileBoardBlocks'
import { BoardChats } from './MobileBoardChats'
import { headquartersStyles as styles } from './mobile-headquarters-overview-styles'
import { hqpStyles } from './hq-plus-phone-theme'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import { hqStoppedSeen } from './hq-plus-phone-operations'
import { MobileHeadquartersDetail } from './MobileHeadquartersDetail'
import { MobileHeadquartersOverview } from './MobileHeadquartersOverview'
import { MobileHeadquartersWork } from './MobileHeadquartersWork'

const NO_SPACES: HqSpace[] = []

// Under an open work the overview keeps its layout and scroll, out of reach of touch and focus.
const NONE_LEAVING: readonly HqPlusCard[] = []
const covered = {
  pointerEvents: 'none',
  ...(Platform.OS === 'web' ? { visibility: 'hidden' } : null)
} as ViewStyle

export function MobileHeadquarters({
  board = false,
  failed = false,
  inboxContext,
  column,
  focusCard,
  client = null,
  hostId,
  onNavigate,
  feed,
  room,
  spaces = NO_SPACES,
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
  onBoard,
  onSearch
}: {
  board?: boolean
  failed?: boolean
  inboxContext?: HqpFeedContext
  /** The Board's column over its projects. */
  column?: MobileBoardColumnInput
  focusCard?: string
  client?: RpcClient | null
  hostId?: string | null
  onNavigate?: (href: string) => void
  feed: HqFeedResult | null
  room: string | null
  spaces?: readonly HqSpace[]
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
  onBoard: () => void
  onSearch: (query: string | null) => void
}) {
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const read = useBoardInbox(feed, board ? search : null)
  const settling = inboxContext?.settling
  const moves = useHqpCardSettling(settling)
  // Why: the Board's cards come from two reads, folded in one and single in the other.
  const leaving = useMemo(
    () =>
      board
        ? [...(column?.leaving ?? []), ...read.filter((card) => settling?.hidden(card))]
        : NONE_LEAVING,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- moves: a card left or came back
    [board, column?.leaving, read, settling, moves]
  )
  const incoming = useMemo(() => {
    const gone = hqpLeaving(leaving)
    return leaving.length ? read.filter((card) => !gone.has(card)) : read
  }, [read, leaving])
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
                      slug: chat.slug,
                      room: hqSpaceOf(spaces, {
                        repoId: chat.repoId,
                        project: chat.projectName
                      })?.slug,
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
    [snapshot, chats, room, spaces]
  )
  const drafts = useMemo(() => new Set(wire?.drafts), [wire?.drafts])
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
      <MobileBoard
        wire={wire}
        room={room}
        search={search}
        chats={allChats}
        now={now}
        loading={wireLoading}
        header={
          column ? (
            <MobileBoardBlocks
              {...column}
              leaving={leaving}
              open={incoming}
              focus={focusCard ?? null}
              room={room}
            />
          ) : undefined
        }
        onOpen={onOpen}
        onNotice={onNotice}
        onRefresh={onRefresh}
      />
    )
  }
  if (!board) {
    // Why wireLoading: with no chats read yet, every open question would show as a Reminder.
    const mode = failed
      ? 'error'
      : feed && !snapshot
        ? 'unsupported'
        : !feed || snapshot?.room !== room || wireLoading
          ? 'loading'
          : null
    const under = !!workId && !mode
    const work = asks.settled(selected)
    return (
      <View style={styles.feed}>
        <View
          style={[styles.feed, under ? covered : null]}
          aria-hidden={under}
          accessibilityElementsHidden={under}
          importantForAccessibility={under ? 'no-hide-descendants' : 'auto'}
        >
          <MobileHeadquartersOverview
            mode={mode}
            onNotice={failed ? onRefresh : onBoard}
            cards={asks.works}
            loose={asks.loose}
            focus={focusCard}
            focused={asks.focused}
            inboxContext={inboxContext}
            search={search}
            now={now}
            recentWorkId={recent}
            drafts={drafts}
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
        {under ? (
          <MobileHeadquartersDetail card={work} onBack={toOverview}>
            {work ? (
              <MobileHeadquartersWork
                card={work}
                rows={asks.page}
                focus={focusCard}
                inboxContext={inboxContext}
                chats={chats}
                hostId={hostId}
                client={client}
                onNavigate={onNavigate}
                onOpen={onOpen}
                onRefresh={onRefresh}
              />
            ) : null}
          </MobileHeadquartersDetail>
        ) : null}
      </View>
    )
  }
  if (!feed || (snapshot && snapshot.room !== room)) {
    return <Text style={styles.message}>Loading work…</Text>
  }
  if (!snapshot) {
    return (
      <View style={styles.detail}>
        <Text style={styles.body}>
          Update the Mac for Headquarters. You can still use the Board.
        </Text>
        <Pressable accessibilityRole="button" style={styles.action} onPress={onBoard}>
          <Text style={hqpStyles.link}>Open Board</Text>
        </Pressable>
      </View>
    )
  }
  const rest = selected ? (
    <>
      {selected.stopped ? (
        <>
          <Text style={hqpStyles.hint}>
            {selected.stopped.closed
              ? t('headquarters.chatClosed', 'Chat closed')
              : t('headquarters.chatStopped', 'Chat stopped')}{' '}
            · {new Date(selected.stopped.at).toLocaleString(locale)}
          </Text>
          <Text selectable style={styles.body}>
            {selected.stopped.text}
          </Text>
        </>
      ) : null}
      <View>
        <BoardChats
          key={JSON.stringify([selected.workId, selected.lead, selected.worktreeId])}
          card={selected}
          chats={chats}
          hostId={hostId}
          client={client}
          onNavigate={onNavigate}
          onOpen={onOpen}
          board
        />
      </View>
      {selected.goal ? <Text style={styles.body}>{selected.goal}</Text> : null}
      {selected.total > 0 ? (
        <Text style={hqpStyles.hint}>
          {`${selected.finished}/${selected.total} steps closed`}
          {selected.previous &&
            ` · ${t('headquarters.previously', 'Previously')} ${selected.previous.finished}/${selected.previous.total}`}
        </Text>
      ) : null}
      {selected.next ? <Text style={styles.body}>{selected.next}</Text> : null}
      {selected.decision ? <Text style={styles.body}>{selected.decision}</Text> : null}
      {selected.result && (
        <Text style={styles.body}>
          {t('headquarters.review', 'Local review')} ·{' '}
          {selected.result.stale
            ? t('headquarters.resultChanged', 'Changed')
            : selected.result.phase}{' '}
          · {selected.result.evidence || selected.result.scope || selected.result.reason}
        </Text>
      )}
      {selected.sources?.map((s) => (
        <Text key={JSON.stringify([s.place, s.thread])} style={hqpStyles.hint}>
          {s.provider} · {t('headquarters.updates', 'Updates {{total}}', { total: s.count })} ·{' '}
          {s.last ? new Date(s.last).toLocaleString() : t('headquarters.noEvents', 'No events yet')}
        </Text>
      ))}
      {inboxContext ? (
        <MobileBoardInbox rows={incoming} ctx={inboxContext} work={selected} />
      ) : null}
      {selected.decisions
        .filter((d) => !inboxContext || ![...incoming, ...leaving].some((i) => i.id === d.id))
        .map((d) => (
          <Text key={d.id} style={styles.body}>
            {d.source} · {d.title}
          </Text>
        ))}
      {selected.questions.map((q) => (
        <View key={q.id} style={styles.thread}>
          <Text style={hqpStyles.hint}>
            {q.source} ·{' '}
            {q.pending
              ? t('headquarters.answer', 'Unread answer')
              : q.open
                ? t('headquarters.waiting', 'Waiting')
                : t('headquarters.closed', 'Closed')}
          </Text>
          {q.reading && <Text style={hqpStyles.hint}>{questionReading(q.reading)}</Text>}
          <Text style={styles.title}>{q.title}</Text>
          {q.answers.map((a) => (
            <Text style={styles.body} key={a.id}>
              {a.correction ? `${t('headquarters.correction', 'Correction')} · ` : ''}
              {a.text}
            </Text>
          ))}
        </View>
      ))}
      {selected.result && (
        <View>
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
