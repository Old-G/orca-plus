import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useOverviewPalette } from './hq-overview-phone-theme'
import { HQP_TOUCH } from './hq-plus-phone-theme'

export function MobileHeadquartersNotice({
  mode,
  onPress
}: {
  mode: 'loading' | 'unsupported' | 'error'
  onPress: () => void
}) {
  const palette = useOverviewPalette()
  const t = useMobileTranslation()
  const loading = mode === 'loading'
  const message = loading
    ? t('headquarters.loading', 'Loading work…')
    : mode === 'error'
      ? t('headquarters.loadFailure', 'Couldn’t load work for this room.')
      : t(
          'headquarters.updateMac',
          'Update the Mac app to use Headquarters. You can still open the Board.'
        )
  return (
    <View style={[styles.root, { backgroundColor: palette.bg }]}>
      {loading ? <ActivityIndicator color={palette.accent} /> : null}
      <Text accessibilityLiveRegion="polite" style={[styles.message, { color: palette.mute }]}>
        {message}
      </Text>
      {loading ? null : (
        <Pressable
          accessibilityRole="button"
          style={[styles.action, { borderColor: palette.line }]}
          onPress={onPress}
        >
          <Text style={[styles.link, { color: palette.accent }]}>
            {mode === 'error'
              ? t('headquarters.retry', 'Try again')
              : t('headquarters.openBoard', 'Open Board')}
          </Text>
        </Pressable>
      )}
    </View>
  )
}
const styles = StyleSheet.create({
  root: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 14 },
  message: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  action: {
    minHeight: HQP_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: 18,
    borderRadius: 12,
    borderWidth: 1
  },
  link: { fontWeight: '600', fontSize: 15 }
})
