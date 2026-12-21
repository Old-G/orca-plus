// Custom build (hq-plus-phone): the top of HQ+ on the phone — ☰ with the «your move» count, the rooms
// as tabs that scroll sideways (All first, «+» last), search and the views; then the feed's chips.
// Custom build (hq-plus-phone-map): Feed | Map at the left of the chips row; on the Map the chips give
// way to «Your move · N» (the feed on that chip) and «Chats · N» (the room's open chats).
// Custom build (hq-project-cards): the chips of the project cards — All · Your move · We wait · FYI.
import type { ComponentType } from 'react'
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

import { LayoutSwitch, type HqpLayout } from './MobileHqPlusLayoutSwitch'
export type { HqpLayout } from './MobileHqPlusLayoutSwitch'

const FILTER_LABEL: Record<HqPlusProjectFilter, string> = {
  all: 'All',
  approve: 'Approve',
  chats: 'Chats',
  move: 'Your move',
  wait: 'We wait',
  fyi: 'FYI'
}

function Icon({
  label,
  glyph: Glyph,
  color = hqp.fg,
  count,
  onPress
}: {
  label: string
  glyph: ComponentType<{ size?: number; color?: string; strokeWidth?: number }>
  count?: number
  color?: string
  onPress: () => void
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.icon, pressed && styles.pressed]}
    >
      <Glyph size={22} color={color} strokeWidth={1.8} />
      {count ? <Text style={styles.count}>{count}</Text> : null}
    </Pressable>
  )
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
  const palette = useOverviewPalette()
  const overview = layout === 'headquarters'
  const all = [...openByRoom.values()].reduce((sum, n) => sum + n, 0)
  const tabs = [
    {
      slug: null,
      name: overview ? t('headquarters.all', 'All') : 'All',
      color: overview ? palette.mute : '#cfe9f2',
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
      <View style={styles.top}>
        <Icon
          label={t('headquarters.menu', 'Menu: waiting on you, chats, views')}
          color={overview ? palette.fg : undefined}
          glyph={Menu}
          count={moveCount}
          onPress={onMenu}
        />
        <ScrollView
          horizontal
          style={[styles.rooms, hqpWeb.noScrollbar]}
          contentContainerStyle={styles.roomsRow}
          accessibilityRole="toolbar"
          accessibilityLabel={t('headquarters.rooms', 'Rooms')}
        >
          {tabs.map((tab) => {
            const on = tab.slug === room
            return (
              <Pressable
                key={tab.slug ?? '_all'}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                aria-pressed={on}
                accessibilityLabel={tab.name}
                onPress={() => {
                  if (overview && tab.slug !== room) {
                    onSearch(null)
                  }
                  onRoom(tab.slug)
                }}
                style={[
                  styles.roomTab,
                  on && styles.roomTabOn,
                  overview && styles.overviewRoom,
                  on && overview && { backgroundColor: palette.status.going.soft }
                ]}
              >
                <View style={[styles.dot, { backgroundColor: tab.color }]} />
                <Text
                  style={[
                    styles.roomName,
                    on && styles.roomNameOn,
                    overview && { color: on ? palette.accent : palette.mute }
                  ]}
                >
                  {tab.name}
                </Text>
                {tab.count > 0 ? (
                  <Text style={[styles.roomCount, overview && { color: palette.status.needs.fg }]}>
                    {tab.count}
                  </Text>
                ) : null}
              </Pressable>
            )
          })}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('headquarters.newRoom', 'New room')}
            onPress={onNewRoom}
            style={[styles.roomTab, overview && styles.overviewRoom]}
          >
            <Text style={[styles.roomName, overview && { color: palette.mute }]}>+</Text>
          </Pressable>
        </ScrollView>
        {/* The overview carries its own search field. */}
        {layout === 'headquarters' ? null : (
          <Icon
            label="Search the feed"
            glyph={Search}
            onPress={() => onSearch(search === null ? '' : null)}
          />
        )}
        <Icon
          label={t('headquarters.views', 'Agents and views')}
          color={overview ? palette.fg : undefined}
          glyph={Waypoints}
          onPress={onViews}
        />
      </View>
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
      <View style={[styles.bar, overview && styles.overviewBar]}>
        <LayoutSwitch layout={layout} onLayout={onLayout} />
        {layout === 'board' || overview ? null : layout === 'map' ? (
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
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { borderBottomWidth: 1, borderBottomColor: hqp.line },
  overviewBar: { paddingTop: 4, paddingBottom: 8, paddingRight: 12 },
  overviewRoom: { height: HQP_TOUCH, minWidth: HQP_TOUCH },
  top: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10 },
  icon: {
    width: HQP_TOUCH,
    height: HQP_TOUCH,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center'
  },
  pressed: { backgroundColor: hqp.soft2 },
  count: {
    position: 'absolute',
    top: 5,
    right: 4,
    minWidth: 17,
    height: 17,
    paddingHorizontal: 4,
    borderRadius: 9,
    overflow: 'hidden',
    backgroundColor: hqp.amber,
    color: hqp.amberInk,
    fontFamily: hqp.mono,
    fontSize: 10.5,
    fontWeight: '600',
    lineHeight: 17,
    textAlign: 'center'
  },
  rooms: { flex: 1, minWidth: 0 },
  roomsRow: { gap: 2, alignItems: 'center' },
  roomTab: {
    height: 36,
    minWidth: 36,
    paddingHorizontal: 11,
    borderRadius: 999,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7
  },
  roomTabOn: { backgroundColor: hqp.soft2 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  roomName: { color: hqp.mute, fontSize: 14, fontWeight: '500' },
  roomNameOn: { color: hqp.fg },
  roomCount: { color: hqp.amber, fontFamily: hqp.mono, fontSize: 11 },
  searchRow: { paddingHorizontal: 12, paddingBottom: 4 },
  search: {
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: hqp.line2,
    backgroundColor: hqp.card,
    color: hqp.fg,
    paddingHorizontal: 12,
    fontSize: 14.5
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 12,
    paddingTop: 8,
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
  chipMove: { borderColor: 'rgba(255,195,90,.5)' },
  chipMoveOn: { backgroundColor: hqp.amber, borderColor: hqp.amber },
  chipLabel: { color: hqp.mute, fontSize: 13, fontWeight: '500' },
  chipLabelOn: { color: hqp.ink },
  chipLabelMove: { color: hqp.amber },
  chipLabelMoveOn: { color: hqp.amberInk },
  chipCount: { fontFamily: hqp.mono, fontSize: 11 }
})
