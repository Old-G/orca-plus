// Custom build (headquarters): one work over the phone overview. The list stays mounted under it,
// so going back lands on the same place.
import { useEffect, type ReactNode } from 'react'
import { BackHandler, Platform, ScrollView, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { HeadquartersCard } from '../../../src/shared/hq-headquarters'
import { HeadquartersPhoneWork } from '../../../src/shared/hq-plus-views/HeadquartersPhoneWork'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { headquartersWorkWords } from './mobile-headquarters-copy'
import { useHeadquartersLook } from './mobile-headquarters-look'

export function MobileHeadquartersDetail({
  card,
  onBack,
  children
}: {
  /** Undefined when the work left the room or access to it was lost. */
  card: HeadquartersCard | undefined
  onBack: () => void
  children: ReactNode
}) {
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const { look } = useHeadquartersLook()
  const insets = useSafeAreaInsets()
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
    <View style={StyleSheet.absoluteFill} accessibilityViewIsModal testID="mobile-hq-work">
      <HeadquartersPhoneWork
        title={card?.title}
        words={headquartersWorkWords(t, intlLocaleFor(locale))}
        look={look}
        onClose={onBack}
        scroll={(page) => (
          <ScrollView
            style={styles.root}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingBottom: 28 + insets.bottom }}
          >
            {page}
          </ScrollView>
        )}
      >
        {children}
      </HeadquartersPhoneWork>
    </View>
  )
}

const styles = StyleSheet.create({ root: { flex: 1 } })
