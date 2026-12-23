// Custom build (hq-plus-views): the HQ+ screen's root: the Mac's stylesheet and look, on the page only while HQ+
// is open, and the ground the Mac draws, under the whole screen.
import type { ReactNode } from 'react'
import { SafeAreaView } from 'react-native-safe-area-context'
import { hqPlusRootClass } from '../../../src/shared/hq-plus-views/hq-plus-look'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { hqPlusMacStyles } from './hq-plus-mac-styles'
import { hqpScreenStyles, useHqpThemeVariables } from './hq-plus-phone-theme'

export function MobileHqPlusGround({ testID, children }: { testID: string; children: ReactNode }) {
  const dark = useMobileColorScheme() === 'dark'
  useHqpThemeVariables()
  return (
    <SafeAreaView style={hqpScreenStyles.root} edges={['top']} testID={testID}>
      <style>{hqPlusMacStyles}</style>
      <div className={hqPlusRootClass(dark, 'hqp-phone-ground')} aria-hidden="true" />
      {children}
    </SafeAreaView>
  )
}
