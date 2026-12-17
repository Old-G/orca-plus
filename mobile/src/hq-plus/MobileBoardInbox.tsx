import { useMemo } from 'react'
import { FlatList, Text, View } from 'react-native'
import type { HqFeedResult } from '../../../src/shared/hq-plus-screen'
import type { HeadquartersCard } from '../../../src/shared/hq-headquarters'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import { hqPlusFeedRows } from '../../../src/shared/hq-plus-conversations'
import {
  readHqWaitingReplyRef,
  HQ_WAITING_REPLY_KIND
} from '../../../src/shared/hq-waiting-reply-bell'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import { MobileHqPlusCard } from './MobileHqPlusCard'
import { hqpStyles } from './hq-plus-phone-theme'

export function useBoardInbox(feed: HqFeedResult | null, query: string | null) {
  return useMemo(() => {
    if (!feed?.entries) {
      return []
    }
    const q = query?.toLowerCase().trim()
    return hqPlusFeedRows(feed, 0, { chatQuestions: 'card' })
      .flatMap((item) =>
        item.kind === 'card' &&
        item.open &&
        (!q || [item.title, item.body, item.project].some((t) => t?.toLowerCase().includes(q)))
          ? [item]
          : []
      )
      .toReversed()
  }, [feed, query])
}

function belongs(item: HqPlusCard, work: HeadquartersCard) {
  if (item.entry?.workspace === work.room && work.decisions.some((d) => d.id === item.id)) {
    return true
  }
  if (item.inbox?.kind !== HQ_WAITING_REPLY_KIND) {
    return false
  }
  const answer = readHqWaitingReplyRef(item.inbox.refId)
  return (
    !!answer &&
    work.questions.some(
      (q) =>
        q.pending &&
        q.id === answer.waitingId &&
        q.pendingTs === answer.replyTs &&
        q.asker === answer.sessionId
    )
  )
}

export function MobileBoardInbox({
  rows,
  work,
  focus,
  ctx
}: {
  rows: HqPlusCard[]
  work?: HeadquartersCard
  focus?: string
  ctx: HqpFeedContext
}) {
  const render = (card: HqPlusCard) => (
    <MobileHqPlusCard key={card.id} card={card} flash={focus === card.id} ctx={ctx} />
  )
  if (work) {
    return <View>{rows.filter((item) => belongs(item, work)).map(render)}</View>
  }
  return (
    <FlatList
      key={focus ?? 'inbox'}
      data={focus ? rows.toSorted((a, b) => Number(b.id === focus) - Number(a.id === focus)) : rows}
      contentContainerStyle={{ padding: 14, gap: 12 }}
      keyExtractor={(item) => item.id}
      renderItem={({ item }) => render(item)}
      ListEmptyComponent={<Text style={hqpStyles.hint}>No open requests in this room.</Text>}
      refreshing={false}
      onRefresh={ctx.onChanged}
    />
  )
}
