// Custom build (headquarters): one work over the phone overview. The list stays mounted under it,
// so going back lands on the same place.
import { useEffect, type ReactNode } from 'react'
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft } from 'lucide-react-native'
import { sourceLabel, type HeadquartersCard } from '../../../src/shared/hq-headquarters'
import { overviewProjectName, overviewStatus } from '../../../src/shared/hq-overview'
import { hqp, HQP_TOUCH } from './hq-plus-phone-theme'
import { useOverviewPalette } from './hq-overview-phone-theme'
import { StatusChip } from './MobileHeadquartersOverviewParts'

export function MobileHeadquartersDetail({
  card,
  onBack,
  children
}: {
  /** Undefined when the work left the room or access to it was lost. */
  card: HeadquartersCard | undefined
  onBack: () => void
  /** The work's live parts: chats, requests, review. They keep HQ+'s own dark card. */
  children: ReactNode
}) {
  const palette = useOverviewPalette()
  const insets = useSafeAreaInsets()
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      onBack()
      return true
    })
    return () => subscription.remove()
  }, [onBack])
  return (
    <View
      style={[StyleSheet.absoluteFill, { backgroundColor: palette.bg }]}
      testID="mobile-hq-work"
    >
      <View style={[styles.bar, { borderBottomColor: palette.line }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to Overview"
          onPress={onBack}
          style={({ pressed }) => [styles.back, pressed && { backgroundColor: palette.pressed }]}
        >
          <ChevronLeft size={20} color={palette.accent} strokeWidth={2.2} />
          <Text style={[styles.backLabel, { color: palette.accent }]}>Overview</Text>
        </Pressable>
        {card ? <StatusChip status={overviewStatus(card)} palette={palette} /> : null}
      </View>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.page, { paddingBottom: 28 + insets.bottom }]}
      >
        {card ? (
          <>
            <View style={styles.head}>
              <Text style={[styles.kicker, { color: palette.mute }]}>
                {[overviewProjectName(card) || 'No project', sourceLabel(card)]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
              <Text accessibilityRole="header" style={[styles.title, { color: palette.fg }]}>
                {card.title}
              </Text>
              <Text selectable style={[styles.origin, { color: palette.faint }]}>
                {card.plan || card.origin} · {new Date(card.at).toLocaleString()}
              </Text>
            </View>
            <View style={styles.card}>{children}</View>
          </>
        ) : (
          <Text style={[styles.gone, { color: palette.mute }]}>Work unavailable in this room.</Text>
        )}
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: 4,
    paddingRight: 14,
    borderBottomWidth: StyleSheet.hairlineWidth
  },
  back: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    minHeight: HQP_TOUCH,
    paddingLeft: 6,
    paddingRight: 14,
    borderRadius: 12
  },
  backLabel: { fontSize: 16, fontWeight: '600' },
  page: { padding: 14, gap: 14 },
  head: { gap: 6 },
  kicker: { fontSize: 13, fontWeight: '500' },
  title: { fontSize: 20, lineHeight: 26, fontWeight: '700' },
  origin: { fontSize: 12.5, lineHeight: 17 },
  card: {
    borderWidth: 1,
    borderColor: hqp.line,
    borderRadius: 12,
    backgroundColor: hqp.card,
    padding: 16,
    gap: 8
  },
  gone: { fontSize: 15, lineHeight: 21, paddingVertical: 20, textAlign: 'center' }
})
