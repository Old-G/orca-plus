// Custom build (headquarters): the phone overview — search, status filters with counts, up to three
// asks, then projects that unfold into their real works. One vertical list, no forced width.
import { useMemo, useState } from 'react'
import { FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Search, X } from 'lucide-react-native'
import {
  HQ_SECTIONS,
  type HeadquartersCard,
  type HeadquartersSection
} from '../../../src/shared/hq-headquarters'
import { OVERVIEW_LABELS, type OverviewFilter } from '../../../src/shared/hq-overview'
import { HQP_TOUCH } from './hq-plus-phone-theme'
import { useOverviewPalette } from './hq-overview-phone-theme'
import {
  overviewPhoneProjectKey,
  overviewPhoneView,
  type OverviewPhoneRow
} from './mobile-headquarters-overview-model'
import {
  OverviewAsks,
  OverviewFilters,
  OverviewProjectRow,
  OverviewWorkRow
} from './MobileHeadquartersOverviewParts'

const sectionLabel = (section: HeadquartersSection) => (section === 'Feed' ? 'Overview' : section)

export function MobileHeadquartersOverview({
  cards,
  search,
  now,
  recentWorkId,
  onSearch,
  onOpen,
  onRefresh
}: {
  cards: HeadquartersCard[]
  search: string | null
  now: number
  /** The work whose details were open last: marked so the owner finds the place again. */
  recentWorkId: string | null
  onSearch: (query: string | null) => void
  onOpen: (workId: string) => void
  onRefresh: () => void
}) {
  const palette = useOverviewPalette()
  const insets = useSafeAreaInsets()
  const [section, setSection] = useState<HeadquartersSection>('Feed')
  const [filter, setFilter] = useState<OverviewFilter>('all')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const query = search ?? ''
  const view = useMemo(
    () => overviewPhoneView(cards, section, query, filter, expanded),
    [cards, section, query, filter, expanded]
  )
  const extra = useMemo(
    () => ({ palette, now, recentWorkId, section }),
    [palette, now, recentWorkId, section]
  )
  const foldable = view.rows.filter((row) => row.kind === 'project').length > 1
  const toggle = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(key)) {
        next.add(key)
      }
      return next
    })
  const open = (card: HeadquartersCard) => {
    // Unfold the work's project, so coming back shows it among its neighbours.
    const key = overviewPhoneProjectKey(view.rows, card.workId)
    if (key && !expanded.has(key)) {
      setExpanded((current) => new Set(current).add(key))
    }
    onOpen(card.workId)
  }
  const reset = () => {
    setSection('Feed')
    setFilter('all')
    onSearch(null)
  }
  const empty =
    view.total === 0
      ? { text: 'No work in this room yet.', action: null }
      : query.trim() && view.matched === 0
        ? {
            text: `Nothing matches “${query.trim()}”.`,
            action: { label: 'Clear search', run: () => onSearch(null) }
          }
        : {
            text:
              filter === 'all'
                ? `Nothing in ${sectionLabel(section)} yet.`
                : `No work is “${OVERVIEW_LABELS[filter]}” right now.`,
            action: { label: 'Show all work', run: reset }
          }
  return (
    <View style={[styles.root, { backgroundColor: palette.bg }]} testID="mobile-hq-overview">
      <View style={styles.searchRow}>
        <View style={[styles.field, { backgroundColor: palette.field, borderColor: palette.line }]}>
          <Search size={17} color={palette.faint} strokeWidth={2} />
          <TextInput
            value={query}
            onChangeText={(text) => onSearch(text || null)}
            onKeyPress={(event) => {
              if (event.nativeEvent.key === 'Escape') {
                onSearch(null)
              }
            }}
            placeholder="Search work, project, person"
            placeholderTextColor={palette.faint}
            accessibilityLabel="Search Headquarters"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            style={[styles.input, { color: palette.fg }]}
          />
          {query ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear search"
              onPress={() => onSearch(null)}
              style={styles.clear}
            >
              <X size={17} color={palette.mute} strokeWidth={2.2} />
            </Pressable>
          ) : null}
        </View>
      </View>
      <View>
        <OverviewFilters
          filters={view.filters}
          counts={view.counts}
          filter={filter}
          palette={palette}
          onFilter={setFilter}
        />
      </View>
      <FlatList<OverviewPhoneRow>
        data={view.rows}
        extraData={extra}
        keyExtractor={(row) => row.key}
        refreshing={false}
        onRefresh={onRefresh}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingBottom: 28 + insets.bottom }}
        ListHeaderComponent={
          <>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.sections}
              accessibilityRole="toolbar"
              accessibilityLabel="Sections"
            >
              {HQ_SECTIONS.map((name) => {
                const on = name === section
                return (
                  <Pressable
                    key={name}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    onPress={() => setSection(name)}
                    style={[styles.section, on && { borderBottomColor: palette.accent }]}
                  >
                    <Text
                      style={[
                        styles.sectionLabel,
                        { color: on ? palette.fg : palette.mute },
                        on && styles.sectionLabelOn
                      ]}
                    >
                      {sectionLabel(name)}
                    </Text>
                  </Pressable>
                )
              })}
            </ScrollView>
            {view.asks.length ? (
              <OverviewAsks
                asks={view.asks}
                total={view.asksTotal}
                now={now}
                palette={palette}
                onOpen={open}
                onAll={() => setFilter('needs')}
              />
            ) : null}
          </>
        }
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={[styles.emptyText, { color: palette.mute }]}>{empty.text}</Text>
            {empty.action ? (
              <Pressable
                accessibilityRole="button"
                onPress={empty.action.run}
                style={[styles.emptyAction, { borderColor: palette.accent }]}
              >
                <Text style={[styles.emptyActionLabel, { color: palette.accent }]}>
                  {empty.action.label}
                </Text>
              </Pressable>
            ) : null}
          </View>
        }
        renderItem={({ item }) =>
          item.kind === 'project' ? (
            <OverviewProjectRow
              project={item.project}
              open={item.open}
              foldable={foldable}
              now={now}
              palette={palette}
              onToggle={() => toggle(item.key)}
            />
          ) : (
            <OverviewWorkRow
              card={item.card}
              section={section}
              last={item.last}
              recent={item.card.workId === recentWorkId}
              now={now}
              palette={palette}
              onOpen={() => open(item.card)}
            />
          )
        }
      />
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  searchRow: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 2 },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: HQP_TOUCH,
    borderWidth: 1,
    borderRadius: 12,
    paddingLeft: 12
  },
  input: { flex: 1, minWidth: 0, fontSize: 16, paddingVertical: 8 },
  clear: { width: HQP_TOUCH, height: HQP_TOUCH, alignItems: 'center', justifyContent: 'center' },
  sections: { paddingHorizontal: 8 },
  section: {
    minHeight: HQP_TOUCH,
    paddingHorizontal: 8,
    justifyContent: 'center',
    borderBottomWidth: 2,
    borderBottomColor: 'transparent'
  },
  sectionLabel: { fontSize: 14, fontWeight: '500' },
  sectionLabelOn: { fontWeight: '600' },
  empty: { padding: 28, gap: 14, alignItems: 'center' },
  emptyText: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  emptyAction: {
    minHeight: HQP_TOUCH,
    paddingHorizontal: 18,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center'
  },
  emptyActionLabel: { fontSize: 15, fontWeight: '600' }
})
