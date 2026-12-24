// Custom build (hq-plus-phone): the top of HQ+ on the phone — ☰ with the «your move» count, the rooms
// as tabs that scroll sideways (All first, «+» last), search and the views; then the feed's chips.
// Custom build (hq-plus-phone-map): Feed | Map at the left of the chips row; on the Map the chips give
// way to «Your move · N» (the feed on that chip) and «Chats · N» (the room's open chats).
// Custom build (hq-project-cards): the chips of the project cards — All · Your move · We wait · FYI.
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { Menu, Search, Waypoints } from 'lucide-react-native'
import {
  HQ_PLUS_PROJECT_FILTERS,
  type HqPlusProjectFeed,
  type HqPlusProjectFilter
} from '../../../src/shared/hq-plus-project-cards'
import type { HqSpace } from '../../../src/shared/hq-spaces'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useOverviewPalette } from './hq-overview-phone-theme'
import { HQP_TOUCH, hqp, hqpWeb } from './hq-plus-phone-theme'

import { MobileHqPlusTop } from './MobileHqPlusTop'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { HqpLayout } from './use-headquarters-link'
export type { HqpLayout } from './use-headquarters-link'

const FILTER_LABEL: Record<HqPlusProjectFilter, string> = {
  all: 'All',
  approve: 'Approve',
  chats: 'Chats',
  move: 'Your move',
  wait: 'We wait',
  fyi: 'FYI'
}

export function MobileHqPlusHeader({
  layout,
  mapChats,
  onLayout,
  onMapChats,
  spaces,
  room,
  openByRoom,
  moveCount,
  filter,
  counts,
  search,
  onMenu,
  onRoom,
  onNewRoom,
  onSearch,
  onViews,
  onFilter
}: {
  layout: HqpLayout
  /** The room's open chats, for «Chats · N» on the Map. */
  mapChats: number
  onLayout: (layout: HqpLayout) => void
  onMapChats: () => void
  spaces: readonly HqSpace[]
  room: string | null
  openByRoom: ReadonlyMap<string, number>
  moveCount: number
  filter: HqPlusProjectFilter
  counts: HqPlusProjectFeed['counts']
  /** The search field's words, or null while it is closed. */
  search: string | null
  onMenu: () => void
  onRoom: (slug: string | null) => void
  onNewRoom: () => void
  onSearch: (query: string | null) => void
  onViews: () => void
  onFilter: (filter: HqPlusProjectFilter) => void
}) {
  const t = useMobileTranslation()
  const dark = useMobileColorScheme() === 'dark'
  const palette = useOverviewPalette()
  const overview = layout === 'headquarters'
  const all = [...openByRoom.values()].reduce((sum, n) => sum + n, 0)
  const tabs = [
    {
      slug: null,
      name: overview ? t('headquarters.all', 'All') : 'All',
      color: null,
      count: all
    },
    ...spaces.map((space) => ({
      slug: space.slug,
      name: space.name,
      color: space.color,
      count: openByRoom.get(space.slug) ?? 0
    }))
  ]
  return (
    <View
      style={[
        styles.wrap,
        overview && { backgroundColor: palette.bg, borderBottomColor: palette.line }
      ]}
    >
      <MobileHqPlusTop
        dark={dark}
        menu={{
          label: t('headquarters.menu', 'Menu: waiting on you, chats, views'),
          icon: <Menu size={22} strokeWidth={1.8} />,
          onPress: onMenu
        }}
        waiting={moveCount}
        rooms={tabs}
        room={room}
        onRoom={(slug) => {
          if (overview && slug !== room) {
            onSearch(null)
          }
          onRoom(slug)
        }}
        newRoom={{ label: t('headquarters.newRoom', 'New room'), onPress: onNewRoom }}
        // The Mac's order and names; Metro is not on the phone yet.
        modes={[
          { id: 'headquarters', label: 'Headquarters' },
          { id: 'feed', label: t('headquarters.feed', 'Feed') },
          { id: 'board', label: t('headquarters.board', 'Board') },
          { id: 'map', label: t('headquarters.map', 'Map') },
          { id: 'work', label: t('board.work', 'Work') }
        ]}
        mode={layout}
        onMode={onLayout}
        words={{
          rooms: t('headquarters.rooms', 'Rooms'),
          layout: t('headquarters.layout', 'Layout')
        }}
        tools={[
          // The overview carries its own search field.
          ...(overview
            ? []
            : [
                {
                  label: 'Search the feed',
                  icon: <Search size={22} strokeWidth={1.8} />,
                  onPress: () => onSearch(search === null ? '' : null)
                }
              ]),
          {
            label: t('headquarters.views', 'Agents and views'),
            icon: <Waypoints size={22} strokeWidth={1.8} />,
            onPress: onViews
          }
        ]}
      />
      {search !== null && layout !== 'headquarters' ? (
        <View style={styles.searchRow}>
          <TextInput
            autoFocus
            value={search}
            onChangeText={onSearch}
            placeholder="Search: words, project, person"
            placeholderTextColor={hqp.faint}
            accessibilityLabel="Search the feed"
            style={styles.search}
          />
        </View>
      ) : null}
      {layout === 'board' || layout === 'work' || overview ? null : (
        <View style={styles.bar}>
          {layout === 'map' ? (
            <ScrollView
              horizontal
              style={[styles.chips, hqpWeb.noScrollbar]}
              contentContainerStyle={styles.chipsRow}
              accessibilityRole="toolbar"
              accessibilityLabel="Map"
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Your move in the feed"
                onPress={() => onFilter('move')}
                style={[styles.chip, styles.chipMove]}
              >
                <Text style={[styles.chipLabel, styles.chipLabelMove]}>
                  Your move <Text style={styles.chipCount}>· {moveCount}</Text>
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Open chats"
                onPress={onMapChats}
                style={styles.chip}
              >
                <Text style={styles.chipLabel}>
                  Chats <Text style={styles.chipCount}>· {mapChats}</Text>
                </Text>
              </Pressable>
            </ScrollView>
          ) : (
            <ScrollView
              horizontal
              style={[styles.chips, hqpWeb.noScrollbar]}
              contentContainerStyle={styles.chipsRow}
              accessibilityRole="toolbar"
              accessibilityLabel="Feed filter"
            >
              {HQ_PLUS_PROJECT_FILTERS.map((entry) => {
                const on = entry === filter
                const move = entry === 'move'
                const count = entry === 'all' ? 0 : entry === 'chats' ? counts.asks : counts[entry]
                return (
                  <Pressable
                    key={entry}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    aria-pressed={on}
                    accessibilityLabel={`Show ${FILTER_LABEL[entry]}`}
                    onPress={() => onFilter(entry)}
                    style={[
                      styles.chip,
                      move && styles.chipMove,
                      on && (move ? styles.chipMoveOn : styles.chipOn)
                    ]}
                  >
                    <Text
                      style={[
                        styles.chipLabel,
                        move && styles.chipLabelMove,
                        on && (move ? styles.chipLabelMoveOn : styles.chipLabelOn)
                      ]}
                    >
                      {FILTER_LABEL[entry]}
                      {count > 0 ? <Text style={styles.chipCount}> {count}</Text> : null}
                    </Text>
                  </Pressable>
                )
              })}
            </ScrollView>
          )}
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { borderBottomWidth: 1, borderBottomColor: hqp.line },
  searchRow: { paddingHorizontal: 12, paddingBottom: 4 },
  search: {
    height: HQP_TOUCH,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: hqp.line2,
    backgroundColor: hqp.card,
    color: hqp.fg,
    paddingHorizontal: 12,
    // iOS zooms the page into a smaller field.
    fontSize: 16
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 12,
    paddingBottom: 10
  },
  chips: { flex: 1, flexGrow: 1, minWidth: 0 },
  chipsRow: { gap: 6, paddingRight: 12 },
  chip: {
    height: 32,
    paddingHorizontal: 13,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: hqp.line,
    justifyContent: 'center'
  },
  chipOn: { backgroundColor: hqp.ice, borderColor: hqp.ice },
  chipMove: { borderColor: hqp.amberLine },
  chipMoveOn: { backgroundColor: hqp.amber, borderColor: hqp.amber },
  chipLabel: { color: hqp.mute, fontSize: 13, fontWeight: '500' },
  chipLabelOn: { color: hqp.ink },
  chipLabelMove: { color: hqp.amber },
  chipLabelMoveOn: { color: hqp.amberInk },
  chipCount: { fontFamily: hqp.mono, fontSize: 11 }
})
