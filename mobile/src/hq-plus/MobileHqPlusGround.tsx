// Custom build (hq-plus-views): the Mac's HQ+ stylesheet, on the page only while HQ+ is open, and the ground
// it draws under the whole screen.
import { hqPlusRootClass } from '../../../src/shared/hq-plus-views/hq-plus-look'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { hqPlusMacStyles } from './hq-plus-mac-styles'

export function MobileHqPlusGround() {
  const dark = useMobileColorScheme() === 'dark'
  return (
    <>
      <style>{hqPlusMacStyles}</style>
      <div className={hqPlusRootClass(dark, 'hqp-phone-ground')} aria-hidden="true" />
    </>
  )
}
