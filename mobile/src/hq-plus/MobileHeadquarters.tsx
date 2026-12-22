// Custom build (headquarters)
import { useEffect, useMemo, useState } from 'react'
import { FlatList, Platform, Pressable, ScrollView, Text, View, type ViewStyle } from 'react-native'
import {
  readHeadquarters,
  worksFor,
  nextStep,
  questionReading,
  workStatus,
  sourceLabel
} from '../../../src/shared/hq-headquarters'
import { withOpenChats } from '../../../src/shared/hq-headquarters-chats'
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import type { HqFeedResult } from '../../../src/shared/hq-plus-screen'
import { hqPlusPhoneChatSession } from './hq-plus-phone-feed'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { MobileBoardInbox, useBoardInbox } from './MobileBoardInbox'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import { BoardOutbox, MobileWorkReview } from './MobileBoardReview'
import { BoardChats, boardLane, lanes, type Lane } from './MobileBoardChats'
import { headquartersStyles as styles } from './mobile-headquarters-overview-styles'
import { hqpStyles } from './hq-plus-phone-theme'
import { MobileHeadquartersNotice } from './MobileHeadquartersNotice'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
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
  const palette = useOverviewPalette()
  const [lane, setLane] = useState<Lane>('All')
  const [inbox, setInbox] = useState(false)
  const incoming = useBoardInbox(feed, search)
  const [workId, setWorkId] = useState(initialWorkId)
  const [recent, setRecent] = useState(initialWorkId ?? initialRecentWorkId ?? null)
  useEffect(() => {
    if (board && focusCard) {
      setWorkId(null)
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
  const matched = useMemo(
    () => (board ? worksFor(cards, 'Feed', search ?? '') : []),
    [board, cards, search]
  )
  const shown = useMemo(
    () =>
      matched
        .filter((c) => lane === 'All' || boardLane(c) === lane)
        .sort((a, b) => lanes.indexOf(boardLane(a)) - lanes.indexOf(boardLane(b)) || b.at - a.at),
    [matched, lane]
  )
  const selected = cards.find((card) => card.workId === workId)
  if (!board && (failed || !feed || !snapshot || snapshot.room !== room)) {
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
  const leave = () => {
    setWorkId(null)
    if (initialWorkId) {
      onLeaveLink?.()
    }
  }
  // The work's live parts, shared by the Board and the overview details.
  const body = board ? styles.body : [styles.body, { color: palette.fg }]
  const hint = board ? hqpStyles.hint : [hqpStyles.hint, { color: palette.mute }]
  const rest = selected ? (
    <>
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
      {inboxContext && <MobileBoardInbox rows={incoming} ctx={inboxContext} work={selected} />}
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
            cards={cards}
            search={search}
            now={now}
            recentWorkId={recent}
            onSearch={onSearch}
            onOpen={(id) => {
              setRecent(id)
              setWorkId(id)
            }}
            onRefresh={onRefresh}
          />
        </View>
        {workId ? (
          <MobileHeadquartersDetail card={selected} onBack={leave}>
            {rest}
          </MobileHeadquartersDetail>
        ) : null}
      </View>
    )
  }
  if (workId) {
    return (
      <ScrollView contentContainerStyle={styles.detail}>
        <Pressable accessibilityRole="button" style={styles.action} onPress={leave}>
          <Text style={hqpStyles.link}>‹ Back to Board</Text>
        </Pressable>
        {selected ? (
          <View style={styles.card}>
            <Text style={hqpStyles.label}>
              {workStatus(selected)} ·{' '}
              {sourceLabel(selected) || selected.project || selected.origin}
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
  return (
    <View style={styles.feed}>
      <View>
        <ScrollView horizontal contentContainerStyle={styles.bar}>
          {inboxContext && (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: inbox }}
              style={[styles.action, inbox && styles.active]}
              onPress={() => setInbox(true)}
            >
              <Text style={hqpStyles.buttonLabel}>Inbox · {incoming.length}</Text>
            </Pressable>
          )}
          {lanes.map((name) => (
            <Pressable
              key={name}
              accessibilityRole="button"
              accessibilityState={{ selected: !inbox && name === lane }}
              style={[styles.action, !inbox && name === lane && styles.active]}
              onPress={() => {
                setLane(name)
                setInbox(false)
              }}
            >
              <Text style={hqpStyles.buttonLabel}>
                {name} ·{' '}
                {name === 'All'
                  ? matched.length
                  : matched.filter((c) => boardLane(c) === name).length}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>
      {inbox && inboxContext ? (
        <MobileBoardInbox rows={incoming} focus={focusCard} ctx={inboxContext} />
      ) : (
        <FlatList
          data={shown}
          keyExtractor={(card) => card.workId}
          refreshing={false}
          onRefresh={onRefresh}
          contentContainerStyle={styles.detail}
          ListHeaderComponent={
            lane === 'All' || lane === 'Needs you' ? (
              <BoardOutbox room={room} client={client} onChanged={onRefresh} />
            ) : undefined
          }
          ListEmptyComponent={<Text style={hqpStyles.hint}>No matching work.</Text>}
          renderItem={({ item, index }) => (
            <>
              {lane === 'All' && (!index || boardLane(shown[index - 1]) !== boardLane(item)) ? (
                <Text style={hqpStyles.label}>{boardLane(item)}</Text>
              ) : null}
              <Pressable
                accessibilityRole="button"
                style={styles.card}
                onPress={() => setWorkId(item.workId)}
              >
                <Text style={hqpStyles.hint}>
                  {workStatus(item)} · {sourceLabel(item) || item.project || item.origin}
                </Text>
                <Text numberOfLines={2} style={styles.title}>
                  {item.title}
                </Text>
                <Text numberOfLines={3} style={styles.body}>
                  {nextStep(item)}
                </Text>
                {item.total > 0 ? (
                  <Text style={hqpStyles.hint}>
                    {item.finished}/{item.total} steps closed
                  </Text>
                ) : null}
              </Pressable>
            </>
          )}
        />
      )}
    </View>
  )
}
