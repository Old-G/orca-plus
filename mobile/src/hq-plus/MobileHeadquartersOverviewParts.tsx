// Custom build (headquarters): the rows of the phone overview — status sign, filter chips, the
// «Needs a decision» cards, a project and a work.
import { Pressable, ScrollView, Text, View } from 'react-native'
import {
  Activity,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  CircleQuestionMark,
  Clock3,
  Layers,
  UserX
} from 'lucide-react-native'
import type { HeadquartersCard, HeadquartersSection } from '../../../src/shared/hq-headquarters'
import {
  OVERVIEW_STATUSES,
  overviewHue,
  overviewInitials,
  overviewProgress,
  overviewProjectName,
  overviewStatus,
  overviewWaitingOn,
  type OverviewCounts,
  type OverviewFilter,
  type OverviewProject,
  type OverviewStatus
} from '../../../src/shared/hq-overview'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { overviewExcerpt, type PhoneAsk } from './mobile-headquarters-overview-model'
import { statusName, reasonName, shortAge, phoneWorkLine } from './mobile-headquarters-copy'
import { overviewStyles as styles } from './mobile-headquarters-overview-styles'
import type { OverviewPalette } from './hq-overview-phone-theme'

const SIGNS = {
  needs: CircleQuestionMark,
  waiting: Clock3,
  going: Activity,
  unled: UserX,
  quiet: CircleDashed
} as const

export function StatusSign({
  status,
  palette,
  size = 14,
  color = palette.status[status].fg
}: {
  status: OverviewStatus
  palette: OverviewPalette
  size?: number
  color?: string
}) {
  const Sign = SIGNS[status]
  return <Sign size={size} color={color} strokeWidth={2.2} />
}

export function StatusChip({
  status,
  palette
}: {
  status: OverviewStatus
  palette: OverviewPalette
}) {
  const t = useMobileTranslation()
  const tone = palette.status[status]
  return (
    <View style={[styles.statusChip, { backgroundColor: tone.soft }]}>
      <StatusSign status={status} palette={palette} size={13} />
      <Text style={[styles.statusChipLabel, { color: tone.fg }]}>{statusName(t, status)}</Text>
    </View>
  )
}

export function OverviewFilters({
  filters,
  counts,
  filter,
  palette,
  onFilter
}: {
  filters: readonly OverviewFilter[]
  counts: OverviewCounts
  filter: OverviewFilter
  palette: OverviewPalette
  onFilter: (filter: OverviewFilter) => void
}) {
  const t = useMobileTranslation()
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.filters}
      accessibilityRole="toolbar"
      accessibilityLabel={t('headquarters.filters', 'Filter by status')}
    >
      {filters.map((name) => {
        const on = name === filter
        return (
          <Pressable
            key={name}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            aria-pressed={on}
            accessibilityLabel={`${statusName(t, name)}, ${counts[name]}`}
            onPress={() => onFilter(name)}
            style={styles.filterTouch}
          >
            <View
              style={[
                styles.filter,
                { borderColor: palette.line },
                on && { backgroundColor: palette.fg, borderColor: palette.fg }
              ]}
            >
              {name === 'all' ? (
                <Layers size={14} color={on ? palette.bg : palette.mute} strokeWidth={2} />
              ) : (
                <StatusSign status={name} palette={palette} color={on ? palette.bg : undefined} />
              )}
              <Text style={[styles.filterLabel, { color: on ? palette.bg : palette.fg }]}>
                {statusName(t, name)}
              </Text>
              <Text style={[styles.filterCount, { color: on ? palette.bg : palette.mute }]}>
                {counts[name]}
              </Text>
            </View>
          </Pressable>
        )
      })}
    </ScrollView>
  )
}

export function OverviewAsks({
  asks,
  total,
  now,
  palette,
  onOpen,
  onAll
}: {
  asks: readonly PhoneAsk[]
  total: number
  now: number
  palette: OverviewPalette
  onOpen: (card: HeadquartersCard) => void
  onAll: () => void
}) {
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const tone = palette.status.needs
  return (
    <View style={styles.asks}>
      <View style={styles.asksHead}>
        <StatusSign status="needs" palette={palette} size={16} />
        <Text accessibilityRole="header" style={[styles.asksTitle, { color: palette.fg }]}>
          {t('headquarters.askTitle', 'Needs a decision')}
        </Text>
        {total > asks.length ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('headquarters.allDecisions', 'All {{total}} that need you', {
              total
            })}
            onPress={onAll}
            style={styles.asksAll}
          >
            <Text style={[styles.asksAllLabel, { color: palette.accent }]}>
              {t('headquarters.allCount', 'All {{total}}', { total })}
            </Text>
            <ChevronRight size={15} color={palette.accent} strokeWidth={2.2} />
          </Pressable>
        ) : null}
      </View>
      {asks.map((ask) => {
        const name =
          overviewExcerpt(overviewProjectName(ask.card)) ||
          t('headquarters.noProject', 'No project')
        const person =
          ask.reason === 'answer' ? ask.card.questions.find((q) => q.pending)?.waitingOn : null
        const context = [
          overviewExcerpt(ask.area),
          ask.reason !== 'decision' && reasonName(t, ask.reason),
          overviewExcerpt(person)
        ]
          .filter(Boolean)
          .join(' · ')
        const text =
          overviewExcerpt(ask.text) ||
          overviewExcerpt(ask.card.title) ||
          t('headquarters.open', 'Open work')
        const age = shortAge(t, locale, ask.at, now)
        return (
          <Pressable
            key={ask.card.workId}
            accessibilityRole="button"
            accessibilityLabel={[name, text, context, age].filter(Boolean).join('. ')}
            accessibilityHint={t('headquarters.openHint', 'Opens the work with its decision')}
            onPress={() => onOpen(ask.card)}
            style={({ pressed }) => [
              styles.ask,
              { backgroundColor: palette.surface, borderColor: palette.line },
              pressed && { backgroundColor: palette.pressed }
            ]}
          >
            <View style={[styles.askEdge, { backgroundColor: tone.fg }]} />
            <View style={styles.askBody}>
              <View style={styles.projectTop}>
                <Text numberOfLines={1} style={[styles.askReason, { color: tone.fg }]}>
                  {name}
                </Text>
                <Text numberOfLines={1} style={[styles.age, { color: palette.mute }]}>
                  {age}
                </Text>
              </View>
              <Text style={[styles.askText, { color: palette.fg }]}>{text}</Text>
              {context ? (
                <Text style={[styles.meta, { color: palette.mute }]}>{context}</Text>
              ) : null}
            </View>
            <ChevronRight size={18} color={palette.faint} strokeWidth={2} />
          </Pressable>
        )
      })}
    </View>
  )
}

function countsLabel(t: Translate, counts: OverviewCounts) {
  return OVERVIEW_STATUSES.filter((status) => counts[status] > 0)
    .map((status) => `${counts[status]} ${statusName(t, status).toLowerCase()}`)
    .join(', ')
}

export function OverviewProjectRow({
  project,
  open,
  foldable,
  now,
  palette,
  onToggle
}: {
  project: OverviewProject
  open: boolean
  foldable: boolean
  now: number
  palette: OverviewPalette
  onToggle: () => void
}) {
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const label = overviewExcerpt(project.name)
  const name = label || t('headquarters.noProject', 'No project')
  const area = overviewExcerpt(project.area)
  const mark = palette.marks[overviewHue(project.key, palette.marks.length)]
  const present = OVERVIEW_STATUSES.filter((status) => project.counts[status] > 0)
  const top = project.rows[0]
  const summary =
    overviewExcerpt(top?.title) || overviewExcerpt(top?.goal) || overviewExcerpt(top?.next)
  const Fold = open ? ChevronDown : ChevronRight
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={foldable ? { expanded: open } : undefined}
      aria-expanded={foldable ? open : undefined}
      accessibilityLabel={[name, area, countsLabel(t, project.counts)].filter(Boolean).join(', ')}
      disabled={!foldable}
      onPress={onToggle}
      style={({ pressed }) => [
        styles.project,
        { borderColor: palette.line },
        pressed && { backgroundColor: palette.pressed }
      ]}
    >
      <View style={[styles.mark, { backgroundColor: mark.soft }]}>
        {label ? (
          <Text style={[styles.markLabel, { color: mark.fg }]}>{overviewInitials(name)}</Text>
        ) : (
          <CircleDashed size={16} color={mark.fg} strokeWidth={2} />
        )}
      </View>
      <View style={styles.projectBody}>
        <View style={styles.projectTop}>
          <Text numberOfLines={1} style={[styles.projectName, { color: palette.fg }]}>
            {name}
          </Text>
          {area ? (
            <Text numberOfLines={1} style={[styles.projectArea, { color: palette.mute }]}>
              {area}
            </Text>
          ) : null}
          <Text numberOfLines={1} style={[styles.age, { color: palette.faint }]}>
            {shortAge(t, locale, project.at, now)}
          </Text>
        </View>
        <View style={styles.legend}>
          {present.map((status) => (
            <View key={status} style={styles.legendItem}>
              <StatusSign status={status} palette={palette} size={13} />
              <Text style={[styles.legendCount, { color: palette.status[status].fg }]}>
                {project.counts[status]}
              </Text>
            </View>
          ))}
          <View style={styles.bar}>
            {present.map((status) => (
              <View
                key={status}
                style={{ flex: project.counts[status], backgroundColor: palette.status[status].fg }}
              />
            ))}
          </View>
        </View>
        {!open && summary && summary !== name ? (
          <Text numberOfLines={1} style={[styles.meta, { color: palette.mute }]}>
            {summary}
          </Text>
        ) : null}
      </View>
      {foldable ? <Fold size={18} color={palette.faint} strokeWidth={2} /> : null}
    </Pressable>
  )
}

export function OverviewWorkRow({
  card,
  section,
  last,
  recent,
  now,
  palette,
  onOpen
}: {
  card: HeadquartersCard
  section: HeadquartersSection
  last: boolean
  /** The work the owner just came back from. */
  recent: boolean
  now: number
  palette: OverviewPalette
  onOpen: () => void
}) {
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const status = overviewStatus(card)
  const title =
    overviewExcerpt((section === 'Goals' && card.goal) || card.title) ||
    t('headquarters.open', 'Open work')
  const line = overviewExcerpt(section === 'Agents' ? card.address : phoneWorkLine(t, card, title))
  const waitingOn = status === 'waiting' ? overviewWaitingOn(card) : null
  const progress = overviewProgress(card)
  const meta = [
    waitingOn && t('headquarters.waitingOn', 'Waiting on {{person}}', { person: waitingOn }),
    progress && t('headquarters.progress', '{{finished}} of {{total}} steps closed', progress),
    shortAge(t, locale, card.at, now)
  ].filter(Boolean)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${statusName(t, status)}. ${title}`}
      accessibilityState={{ selected: recent }}
      aria-pressed={recent}
      onPress={onOpen}
      style={({ pressed }) => [
        styles.work,
        { borderColor: palette.line },
        !last && styles.workDivider,
        recent && { backgroundColor: palette.status.going.soft },
        pressed && { backgroundColor: palette.pressed }
      ]}
    >
      <View style={[styles.workSign, { backgroundColor: palette.status[status].soft }]}>
        <StatusSign status={status} palette={palette} size={15} />
      </View>
      <View style={styles.workBody}>
        <Text numberOfLines={3} style={[styles.workTitle, { color: palette.fg }]}>
          {title}
        </Text>
        {line && line !== title ? (
          <Text numberOfLines={2} style={[styles.workLine, { color: palette.mute }]}>
            {line}
          </Text>
        ) : null}
        <Text style={[styles.meta, { color: palette.faint }]}>
          <Text style={{ color: palette.status[status].fg }}>{statusName(t, status)}</Text>
          {` · ${meta.join(' · ')}`}
        </Text>
        {progress ? (
          <View style={[styles.progress, { backgroundColor: palette.line }]}>
            <View
              style={{
                flex: progress.finished,
                backgroundColor: palette.status.going.fg,
                borderRadius: 2
              }}
            />
            <View style={{ flex: progress.total - progress.finished }} />
          </View>
        ) : null}
      </View>
      <ChevronRight size={18} color={palette.faint} strokeWidth={2} />
    </Pressable>
  )
}
