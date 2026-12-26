// Custom build (phone-hq-cards): the open cards on the phone's HQ view — each on its own work's page,
// the rest in the overview. The cards, their review and their replies are the Board's own.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { HeadquartersCard } from '../../../src/shared/hq-headquarters'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { ApproveDeniedOnce } from './approve-denied-once'
import { headquartersWorkOf } from './headquarters-card-work'
import { hqpAsksAlone } from './use-held-reply'
import { hqpReplyPlace, useHqpCardSettling } from './hqp-card-settling'
import type { OverviewPalette } from './hq-overview-phone-theme'
import { overviewStyles as styles } from './mobile-headquarters-overview-styles'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import { MobileHqPlusCard } from './MobileHqPlusCard'

/** Approvals are never folded away; of the rest the overview shows this many. */
const FIRST = 3

/** The works without the decisions just made, so «Needs you» lets them go with their cards. */
function undecided(works: HeadquartersCard[], decided: ReadonlySet<string>): HeadquartersCard[] {
  if (!decided.size) {
    return works
  }
  return works.flatMap((work) => {
    const decisions = work.decisions.filter((d) => !decided.has(d.id))
    if (decisions.length === work.decisions.length) {
      return [work]
    }
    // Why: a decision with no work of its own is only that decision.
    return !decisions.length && work.workId.startsWith('decision:') ? [] : [{ ...work, decisions }]
  })
}

export function useHeadquartersCards({
  ctx,
  rows,
  works,
  workId,
  gone,
  focusCard,
  onWork,
  onOverview
}: {
  /** Undefined on the Board, which places its cards itself. */
  ctx: HqpFeedContext | undefined
  rows: HqPlusCard[]
  works: HeadquartersCard[]
  workId: string | null
  /** The open work is no longer among the works just read. */
  gone: boolean
  focusCard: string | undefined
  onWork: (work: HeadquartersCard) => void
  onOverview: () => void
}) {
  const settling = ctx?.settling
  useHqpCardSettling(settling)
  const shown = ctx ? rows.filter((row) => !settling?.hidden(row)) : []
  const placed = useMemo(
    () => new Map(rows.map((row) => [row.id, headquartersWorkOf(row, works)?.workId ?? null])),
    [rows, works]
  )
  const decided = new Set(rows.flatMap((row) => (settling?.hidden(row) ? [row.id] : [])))
  const focus = useRef<string | undefined>(undefined)
  const [focused, setFocused] = useState(0)
  useEffect(() => {
    if (focusCard) {
      focus.current = focusCard
    }
  }, [focusCard])
  useEffect(() => {
    // Why: a card picked under a link's room comes only with the next read.
    const row = ctx && focus.current ? rows.find((item) => item.id === focus.current) : undefined
    if (!row) {
      if (rows.length) {
        focus.current = undefined
      }
      return
    }
    focus.current = undefined
    const work = headquartersWorkOf(row, works)
    if (work) {
      onWork(work)
    } else {
      onOverview()
      setFocused((n) => n + 1)
    }
  }, [ctx, rows, works, focusCard, onWork, onOverview])
  const left = useRef<string | null>(null)
  const decidedHere = !!workId && rows.some((r) => decided.has(r.id) && placed.get(r.id) === workId)
  useEffect(() => {
    if (decidedHere) {
      left.current = workId
    } else if (gone && left.current === workId) {
      // The owner's own decision closed this work: nothing is left to read on its page.
      left.current = null
      onOverview()
    }
  }, [decidedHere, gone, workId, onOverview])
  return {
    works: undecided(works, decided),
    /** The open work as it reads after the decisions just made. */
    settled: (work: HeadquartersCard | undefined) =>
      work && { ...work, decisions: work.decisions.filter((d) => !decided.has(d.id)) },
    focused,
    page: shown.filter((row) => placed.get(row.id) === workId),
    loose: shown.filter((row) => !placed.get(row.id))
  }
}

export function HeadquartersCards({
  rows,
  among = rows,
  focus,
  ctx
}: {
  rows: HqPlusCard[]
  /** With the ones folded away. */
  among?: HqPlusCard[]
  focus?: string
  ctx: HqpFeedContext
}) {
  return (
    <ApproveDeniedOnce>
      {rows.map((card) => (
        <MobileHqPlusCard
          key={card.id}
          card={card}
          flash={focus === card.id}
          ctx={ctx}
          asksAlone={hqpAsksAlone(card, among, ctx.settling)}
        />
      ))}
    </ApproveDeniedOnce>
  )
}

/** The cards no work holds, under «Needs a decision». */
export function LooseCards({
  rows,
  focus,
  focused,
  ctx,
  palette
}: {
  rows: HqPlusCard[]
  focus?: string
  /** Grows with every card picked elsewhere, which may be under the fold. */
  focused: number
  ctx: HqpFeedContext
  palette: OverviewPalette
}) {
  const t = useMobileTranslation()
  const [all, setAll] = useState(focused > 0)
  useEffect(() => {
    if (focused) {
      setAll(true)
    }
  }, [focused])
  const approvals = rows.filter((row) => row.type === 'approve')
  const rest = rows.filter((row) => row.type !== 'approve')
  // Why: a newer request must not fold away the card being answered.
  const typed = (row: HqPlusCard) =>
    !!ctx.settling?.reply(hqpReplyPlace(row, hqpAsksAlone(row, rows, ctx.settling)))
  if (!rows.length) {
    return null
  }
  return (
    <View style={styles.asks}>
      <View style={styles.asksHead}>
        <Text accessibilityRole="header" style={[styles.asksTitle, { color: palette.fg }]}>
          {t('headquarters.otherAsks', 'Other requests')}
        </Text>
        {!all && rest.length > FIRST ? (
          <Pressable accessibilityRole="button" onPress={() => setAll(true)} style={styles.asksAll}>
            <Text style={[styles.asksAllLabel, { color: palette.accent }]}>
              {t('headquarters.moreAsks', 'Show all {{total}}', { total: rows.length })}
            </Text>
          </Pressable>
        ) : null}
      </View>
      <HeadquartersCards
        rows={[...approvals, ...(all ? rest : rest.filter((row, n) => n < FIRST || typed(row)))]}
        among={rows}
        focus={focus}
        ctx={ctx}
      />
    </View>
  )
}
