import { useState } from 'react'
import { linkedOverviewWork } from './mobile-headquarters-overview-model'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useOverviewPalette } from './hq-overview-phone-theme'
import { HQP_TOUCH, hqp } from './hq-plus-phone-theme'

export type HqpLayout = 'feed' | 'map' | 'headquarters' | 'board'

// A work link opens Board in All. Only carry its marker into the room that still owns it.
export function useHeadquartersLink(initialWorkId: string | null) {
  const [linkWork, setLinkWork] = useState(initialWorkId)
  const [recentLink, setRecentLink] = useState<string | null>(null)
  const clearLink = () => {
    setLinkWork(null)
    setRecentLink(null)
  }
  const leaveLink = (snapshot: unknown, room: string | null) => {
    if (linkWork) {
      setRecentLink(linkedOverviewWork(snapshot, room, linkWork))
      setLinkWork(null)
    }
  }
  return { linkWork, recentLink, clearLink, leaveLink }
}

const layoutLabel: Record<HqpLayout, string> = {
  headquarters: 'HQ',
  feed: 'Feed',
  board: 'Board',
  map: 'Map'
}

export function LayoutSwitch({
  layout,
  onLayout
}: {
  layout: HqpLayout
  onLayout: (layout: HqpLayout) => void
}) {
  const t = useMobileTranslation()
  const palette = useOverviewPalette()
  const overview = layout === 'headquarters'
  const labels = overview
    ? {
        headquarters: 'HQ',
        board: t('headquarters.board', 'Board'),
        feed: t('headquarters.feed', 'Feed'),
        map: t('headquarters.map', 'Map')
      }
    : layoutLabel
  return (
    <View
      style={[
        styles.seg,
        overview && { flex: 1, borderColor: palette.line, backgroundColor: palette.surface }
      ]}
      accessibilityRole="toolbar"
      accessibilityLabel={t('headquarters.layout', 'Layout')}
    >
      {(['board', 'headquarters', 'feed', 'map'] as const).map((entry) => {
        const on = entry === layout
        return (
          <Pressable
            key={entry}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            aria-pressed={on}
            accessibilityLabel={labels[entry]}
            onPress={() => onLayout(entry)}
            style={[
              styles.segButton,
              on && styles.segButtonOn,
              overview && styles.overviewLayout,
              on && overview && { backgroundColor: palette.accent }
            ]}
          >
            <Text
              style={[
                styles.segLabel,
                on && styles.segLabelOn,
                overview && { color: on ? palette.onAccent : palette.mute }
              ]}
            >
              {labels[entry]}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  overviewLayout: { height: HQP_TOUCH, flex: 1, alignItems: 'center', paddingHorizontal: 4 },
  seg: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: hqp.line,
    backgroundColor: hqp.soft
  },
  segButton: { height: 28, paddingHorizontal: 12, borderRadius: 999, justifyContent: 'center' },
  segButtonOn: { backgroundColor: hqp.ice },
  segLabel: { color: hqp.mute, fontSize: 12.5, fontWeight: '500' },
  segLabelOn: { color: hqp.ink, fontWeight: '600' }
})
