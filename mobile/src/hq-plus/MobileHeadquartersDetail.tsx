// Custom build (headquarters): one work over the phone overview. The list stays mounted under it,
// so going back lands on the same place.
import { useEffect, useRef, type ComponentRef, type ReactNode } from 'react'
import { BackHandler, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft } from 'lucide-react-native'
import { sourceLabel, type HeadquartersCard } from '../../../src/shared/hq-headquarters'
import { overviewProjectName, overviewStatus } from '../../../src/shared/hq-overview'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { HQP_TOUCH } from './hq-plus-phone-theme'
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
  /** The work's live parts: chats, requests and review. */
  children: ReactNode
}) {
  const palette = useOverviewPalette()
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const back = useRef<ComponentRef<typeof View>>(null)
  const insets = useSafeAreaInsets()
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') {
      return
    }
    const previous = document.activeElement
    back.current?.focus()
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true })
      }
    }
  }, [])
  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const escape = (event: KeyboardEvent) => {
        if (
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          !(event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement)
        ) {
          event.preventDefault()
          onBack()
        }
      }
      document.addEventListener('keydown', escape)
      return () => document.removeEventListener('keydown', escape)
    }
    if (Platform.OS !== 'android') {
      return
    }
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      onBack()
      return true
    })
    return () => subscription.remove()
  }, [onBack])
  return (
    <View
      style={[StyleSheet.absoluteFill, { backgroundColor: palette.bg }]}
      accessibilityViewIsModal
      testID="mobile-hq-work"
    >
      <View style={[styles.bar, { borderBottomColor: palette.line }]}>
        <Pressable
          accessibilityRole="button"
          ref={back}
          accessibilityLabel={t('headquarters.back', 'Back to Overview')}
          onPress={onBack}
          style={({ pressed }) => [styles.back, pressed && { backgroundColor: palette.pressed }]}
        >
          <ChevronLeft size={20} color={palette.accent} strokeWidth={2.2} />
          <Text style={[styles.backLabel, { color: palette.accent }]}>
            {t('headquarters.overview', 'Overview')}
          </Text>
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
                {[
                  overviewProjectName(card) || t('headquarters.noProject', 'No project'),
                  sourceLabel(card)
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
              <Text accessibilityRole="header" style={[styles.title, { color: palette.fg }]}>
                {card.title}
              </Text>
              <Text selectable style={[styles.origin, { color: palette.faint }]}>
                {card.plan || card.origin} · {new Date(card.at).toLocaleString(locale)}
              </Text>
            </View>
            <View
              style={[styles.card, { borderColor: palette.line, backgroundColor: palette.surface }]}
            >
              {children}
            </View>
          </>
        ) : (
          <Text style={[styles.gone, { color: palette.mute }]}>
            {t('headquarters.gone', 'Work unavailable in this room.')}
          </Text>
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
    borderRadius: 12,
    padding: 16,
    gap: 8
  },
  gone: { fontSize: 15, lineHeight: 21, paddingVertical: 20, textAlign: 'center' }
})
