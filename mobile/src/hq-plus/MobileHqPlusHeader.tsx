// Custom build (hq-plus-phone): the top of HQ+ on the phone — ☰ with the «your move» count, the rooms
// as tabs that scroll sideways (All first, «+» last), Headquarters | Board | Map, search and the views.
// Custom build (hq-plus-phone-map): on the Map, «Your move · N» (the Board) and «Chats · N» (the room's open chats).
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { Menu, Search, Waypoints } from 'lucide-react-native'
import type { HqSpace } from '../../../src/shared/hq-spaces'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useOverviewPalette } from './hq-overview-phone-theme'
import { HQP_TOUCH, hqp, hqpWeb } from './hq-plus-phone-theme'

import { MobileHqPlusTop } from './MobileHqPlusTop'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { HqpLayout } from './use-headquarters-link'
export type { HqpLayout } from './use-headquarters-link'

export function MobileHqPlusHeader({
  layout,
  mapChats,
  onLayout,
  onMapChats,
  onYourMove,
  spaces,
  room,
  openByRoom,
  moveCount,
  search,
  onMenu,
  onRoom,
  onNewRoom,
  onSearch,
  onViews
}: {
  layout: HqpLayout
  /** The room's open chats, for «Chats · N» on the Map. */
  mapChats: number
  onLayout: (layout: HqpLayout) => void
  onMapChats: () => void
  onYourMove: () => void
  spaces: readonly HqSpace[]
  room: string | null
  openByRoom: ReadonlyMap<string, number>
  moveCount: number
  /** The search field's words, or null while it is closed. */
  search: string | null
  onMenu: () => void
  onRoom: (slug: string | null) => void
  onNewRoom: () => void
  onSearch: (query: string | null) => void
  onViews: () => void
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
        // The Mac's order and names.
        modes={[
          { id: 'headquarters', label: 'Headquarters' },
          { id: 'board', label: t('headquarters.board', 'Board') },
          { id: 'map', label: t('headquarters.map', 'Map') }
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
      {search !== null && !overview ? (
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
      {layout === 'map' ? (
        <View style={styles.bar}>
          <ScrollView
            horizontal
            style={[styles.chips, hqpWeb.noScrollbar]}
            contentContainerStyle={styles.chipsRow}
            accessibilityRole="toolbar"
            accessibilityLabel="Map"
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Your move on the Board"
              onPress={onYourMove}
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
        </View>
      ) : null}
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
  chipMove: { borderColor: hqp.amberLine },
  chipLabel: { color: hqp.mute, fontSize: 13, fontWeight: '500' },
  chipLabelMove: { color: hqp.amber },
  chipCount: { fontFamily: hqp.mono, fontSize: 11 }
})
