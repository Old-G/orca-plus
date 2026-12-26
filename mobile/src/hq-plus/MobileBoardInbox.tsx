import { useMemo } from 'react'
import { View } from 'react-native'
import type { HqFeedResult } from '../../../src/shared/hq-plus-screen'
import type { HeadquartersCard } from '../../../src/shared/hq-headquarters'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import { hqPlusFeedRows } from '../../../src/shared/hq-plus-conversations'
import {
  readHqWaitingReplyRef,
  HQ_WAITING_REPLY_KIND
} from '../../../src/shared/hq-waiting-reply-bell'
import { hqpAsksAlone } from './use-held-reply'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import { MobileHqPlusCard } from './MobileHqPlusCard'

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

/** The open cards of one work, in its details. */
export function MobileBoardInbox({
  rows,
  work,
  ctx
}: {
  rows: HqPlusCard[]
  work: HeadquartersCard
  ctx: HqpFeedContext
}) {
  return (
    <View>
      {rows
        .filter((item) => belongs(item, work))
        .map((card) => (
          <MobileHqPlusCard
            key={card.id}
            card={card}
            flash={false}
            ctx={ctx}
            asksAlone={hqpAsksAlone(card, rows, ctx.settling)}
          />
        ))}
    </View>
  )
}
