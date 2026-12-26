// Custom build (hq-plus-phone): one decision in HQ+'s phone feed. A held message and a go-ahead request
// are answered on the Approve card; everything else is the Mac's feed card.
import { ReviewCard } from './MobileBoardReview'
import { MobileGoAheadReview } from './MobileGoAheadReview'
import { MobileHqPlusDecisionCard } from './MobileHqPlusDecisionCard'
import { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import { hqPlusLook } from '../../../src/shared/hq-plus-kinds'
import { hqpStyles } from './hq-plus-phone-theme'
import { hqpCardDraft } from './hq-plus-phone-column'
import { clock } from './hqp-clock'
import { hqpDoneLabel, hqpSourceLink } from './mobile-hq-plus-card-model'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import { HqpBadge, HqpCardFrame, HqpHead, hqpCardStyles as s } from './mobile-hq-plus-parts'

type CardProps = {
  card: HqPlusCard
  flash: boolean
  ctx: HqpFeedContext
  /** Custom build (hq-project-cards): under its line in a project's card, without the tile. */
  bare?: boolean
  /** Custom build (DQ1): the only question on view from its chat. */
  asksAlone?: boolean
}

export function MobileHqPlusCard({ bare = false, asksAlone, ...props }: CardProps) {
  return props.card.type === 'approve' ? (
    <ApproveCard {...props} bare={bare} />
  ) : (
    <MobileHqPlusDecisionCard {...props} bare={bare} asksAlone={asksAlone} />
  )
}

function ApproveCard({ card, flash, ctx, bare }: CardProps) {
  const look = hqPlusLook(card)
  const [expanded, setExpanded] = useState(false)
  const chat = ctx.chatOf(card.sessionId)
  const source = hqpSourceLink(card)
  const draftId = card.open ? hqpCardDraft(card, ctx.outbox?.listed) : null
  const head = (
    <HqpHead>
      {look.badges.map((badge) => (
        <HqpBadge key={badge.label} badge={badge} />
      ))}
      <Text style={s.project}>{card.job ?? card.project ?? 'HQ'}</Text>
      <Text style={s.time}>{clock(card.at)}</Text>
    </HqpHead>
  )
  const frame = (children: React.ReactNode) => (
    <HqpCardFrame
      look={look.kind}
      approve={card.open}
      flash={flash}
      project={card.project}
      color={ctx.colorOf(card.project)}
      bare={bare}
    >
      {children}
    </HqpCardFrame>
  )

  if (!card.open && !expanded) {
    return frame(
      <Pressable accessibilityRole="button" onPress={() => setExpanded(true)} style={styles.fold}>
        {head}
        <Text style={s.text} numberOfLines={1}>
          {card.title}
        </Text>
        {card.done ? <Text style={s.done}>✓ {hqpDoneLabel(card.done)}</Text> : null}
      </Pressable>
    )
  }

  return frame(
    <>
      {head}
      {chat ? (
        <Text style={s.chatName} numberOfLines={1}>
          {chat.title}
        </Text>
      ) : null}
      {draftId ? (
        <ReviewCard card={card} draftId={draftId} ctx={ctx} />
      ) : card.open && card.entry?.refKind === 'draft' && card.entry.refId ? (
        <MobileGoAheadReview key={card.id} card={card} draftId={card.entry.refId} ctx={ctx} />
      ) : (
        <>
          <Text style={hqpStyles.hint}>{card.title.replace(/^Approve:\s*/, '')}</Text>
          {card.body ? <Text style={s.said}>{card.body}</Text> : null}
        </>
      )}
      {card.done ? <Text style={s.done}>✓ {hqpDoneLabel(card.done)}</Text> : null}
      {card.undelivered ? (
        <Text style={hqpStyles.error}>Not delivered: {card.undelivered}</Text>
      ) : null}
      {source ? (
        <View style={s.foot}>
          <View style={s.spacer} />
          <Pressable accessibilityRole="link" onPress={() => ctx.openLink(source.url)}>
            <Text style={hqpStyles.link}>{source.label}</Text>
          </Pressable>
        </View>
      ) : null}
      {expanded ? (
        <Pressable accessibilityRole="button" onPress={() => setExpanded(false)}>
          <Text style={[hqpStyles.link, styles.collapse]}>Collapse</Text>
        </Pressable>
      ) : null}
    </>
  )
}

const styles = StyleSheet.create({
  fold: { gap: 6 },
  collapse: { alignSelf: 'flex-end' }
})
