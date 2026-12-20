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
  OVERVIEW_LABELS,
  OVERVIEW_STATUSES,
  overviewAge,
  overviewHue,
  overviewInitials,
  overviewLine,
  overviewProgress,
  overviewProjectName,
  overviewStatus,
  overviewWaitingOn,
  type OverviewAsk,
  type OverviewAskReason,
  type OverviewCounts,
  type OverviewFilter,
  type OverviewProject,
  type OverviewStatus
} from '../../../src/shared/hq-overview'
import { overviewStyles as styles } from './mobile-headquarters-overview-styles'
import type { OverviewPalette } from './hq-overview-phone-theme'

const SIGNS = {
  needs: CircleQuestionMark,
  waiting: Clock3,
  going: Activity,
  unled: UserX,
  quiet: CircleDashed
} as const

const ASK_REASONS: Record<OverviewAskReason, string> = {
  decision: 'Decision needed',
  answer: 'Unread answer',
  changed: 'Changed since your decision',
  reported: 'Result to check',
  chat: 'Chat waits for your reply'
}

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
  const tone = palette.status[status]
  return (
    <View style={[styles.statusChip, { backgroundColor: tone.soft }]}>
      <StatusSign status={status} palette={palette} size={13} />
      <Text style={[styles.statusChipLabel, { color: tone.fg }]}>{OVERVIEW_LABELS[status]}</Text>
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
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.filters}
      accessibilityRole="toolbar"
      accessibilityLabel="Filter by status"
    >
      {filters.map((name) => {
        const on = name === filter
        return (
          <Pressable
            key={name}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            accessibilityLabel={`${OVERVIEW_LABELS[name]}, ${counts[name]}`}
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
                {OVERVIEW_LABELS[name]}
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

function projectLabel(card: HeadquartersCard) {
  return overviewProjectName(card) || 'No project'
}

export function OverviewAsks({
  asks,
  total,
  now,
  palette,
  onOpen,
  onAll
}: {
  asks: readonly OverviewAsk[]
  total: number
  now: number
  palette: OverviewPalette
  onOpen: (card: HeadquartersCard) => void
  onAll: () => void
}) {
  const tone = palette.status.needs
  return (
    <View style={styles.asks}>
      <View style={styles.asksHead}>
        <StatusSign status="needs" palette={palette} size={16} />
        <Text accessibilityRole="header" style={[styles.asksTitle, { color: palette.fg }]}>
          Needs a decision
        </Text>
        {total > asks.length ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`All ${total} that need you`}
            onPress={onAll}
            style={styles.asksAll}
          >
            <Text style={[styles.asksAllLabel, { color: palette.accent }]}>All {total}</Text>
            <ChevronRight size={15} color={palette.accent} strokeWidth={2.2} />
          </Pressable>
        ) : null}
      </View>
      {asks.map((ask) => (
        <Pressable
          key={ask.card.workId}
          accessibilityRole="button"
          accessibilityHint="Opens the work with its decision"
          onPress={() => onOpen(ask.card)}
          style={({ pressed }) => [
            styles.ask,
            { backgroundColor: palette.surface, borderColor: palette.line },
            pressed && { backgroundColor: palette.pressed }
          ]}
        >
          <View style={[styles.askEdge, { backgroundColor: tone.fg }]} />
          <View style={styles.askBody}>
            <Text style={[styles.askReason, { color: tone.fg }]}>{ASK_REASONS[ask.reason]}</Text>
            <Text numberOfLines={6} style={[styles.askText, { color: palette.fg }]}>
              {ask.text}
            </Text>
            <Text numberOfLines={1} style={[styles.meta, { color: palette.mute }]}>
              {[projectLabel(ask.card), ask.person, overviewAge(ask.at, now)]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          </View>
          <ChevronRight size={18} color={palette.faint} strokeWidth={2} />
        </Pressable>
      ))}
    </View>
  )
}

function countsLabel(counts: OverviewCounts) {
  return OVERVIEW_STATUSES.filter((status) => counts[status] > 0)
    .map((status) => `${counts[status]} ${OVERVIEW_LABELS[status].toLowerCase()}`)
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
  const name = project.name || 'No project'
  const mark = palette.marks[overviewHue(project.key, palette.marks.length)]
  const present = OVERVIEW_STATUSES.filter((status) => project.counts[status] > 0)
  const top = project.rows[0]
  const Fold = open ? ChevronDown : ChevronRight
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={foldable ? { expanded: open } : undefined}
      accessibilityLabel={[name, project.area, countsLabel(project.counts)]
        .filter(Boolean)
        .join(', ')}
      disabled={!foldable}
      onPress={onToggle}
      style={({ pressed }) => [
        styles.project,
        { borderColor: palette.line },
        pressed && { backgroundColor: palette.pressed }
      ]}
    >
      <View style={[styles.mark, { backgroundColor: mark.soft }]}>
        {project.name ? (
          <Text style={[styles.markLabel, { color: mark.fg }]}>
            {overviewInitials(project.name)}
          </Text>
        ) : (
          <CircleDashed size={16} color={mark.fg} strokeWidth={2} />
        )}
      </View>
      <View style={styles.projectBody}>
        <View style={styles.projectTop}>
          <Text numberOfLines={1} style={[styles.projectName, { color: palette.fg }]}>
            {name}
          </Text>
          {project.area ? (
            <Text numberOfLines={1} style={[styles.projectArea, { color: palette.mute }]}>
              {project.area}
            </Text>
          ) : null}
          <Text style={[styles.age, { color: palette.faint }]}>{overviewAge(project.at, now)}</Text>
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
        {!open && top ? (
          <Text numberOfLines={1} style={[styles.meta, { color: palette.mute }]}>
            {top.title}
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
  const status = overviewStatus(card)
  const title = (section === 'Goals' && card.goal) || card.title
  const line = section === 'Agents' ? card.address || card.lead || '' : overviewLine(card, title)
  const waitingOn = status === 'waiting' ? overviewWaitingOn(card) : null
  const progress = overviewProgress(card)
  const meta = [
    waitingOn && `Waiting on ${waitingOn}`,
    progress && `${progress.finished} of ${progress.total} steps closed`,
    overviewAge(card.at, now)
  ].filter(Boolean)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${OVERVIEW_LABELS[status]}. ${title}`}
      accessibilityState={{ selected: recent }}
      onPress={onOpen}
      style={({ pressed }) => [
        styles.work,
        { borderColor: palette.line },
        !last && styles.workDivider,
        recent && { backgroundColor: palette.surface },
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
        {line ? (
          <Text numberOfLines={2} style={[styles.workLine, { color: palette.mute }]}>
            {line}
          </Text>
        ) : null}
        <Text numberOfLines={1} style={[styles.meta, { color: palette.faint }]}>
          <Text style={{ color: palette.status[status].fg }}>{OVERVIEW_LABELS[status]}</Text>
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
