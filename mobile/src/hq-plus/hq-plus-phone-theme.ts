// Custom build (hq-plus-phone): HQ+'s look on the phone. The colours are CSS variables, so a style made
// once follows the app's scheme and the Mac's palette; useHqpThemeVariables gives them their values.
// Web-only CSS (the slide transitions) sits in plain objects: React Native's style types lack it,
// react-native-web passes it through.
import { useLayoutEffect } from 'react'
import { StyleSheet } from 'react-native'
import {
  applyHqPlusDecor,
  applyHqPlusPalette
} from '../../../src/shared/hq-plus-views/hq-plus-look'
import { useHqpMacDecor, useHqpMacPalette } from './hq-plus-mac-palette-choice'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { hqpPalette, type HqpPalette } from './hq-plus-phone-palette'

const variables = Object.fromEntries(
  Object.keys(hqpPalette('classic', 'dark')).map((name) => [name, `var(--hqp-${name})`])
) as Record<keyof HqpPalette, string>

export const hqp = { ...variables, mono: 'ui-monospace, "SF Mono", Menlo, monospace' } as const

let openScreens = 0

// Why the root element: sheets portal out of the HQ+ screen and still need the colours.
export function useHqpThemeVariables(): void {
  const scheme = useMobileColorScheme()
  const palette = useHqpMacPalette()
  const decor = useHqpMacDecor()
  useLayoutEffect(() => {
    for (const [name, value] of Object.entries(hqpPalette(palette, scheme))) {
      document.documentElement.style.setProperty(`--hqp-${name}`, value)
    }
  }, [palette, scheme])
  // The Mac's stylesheet reads the look from <html>; the phone's other screens must not wear it.
  useLayoutEffect(() => {
    const root = document.documentElement
    root.classList.toggle('light', scheme === 'light')
    applyHqPlusPalette(root, palette)
    applyHqPlusDecor(root, decor)
  }, [decor, palette, scheme])
  // Why a count: the host stack keeps a covered HQ+ mounted, and it must not lose the look to the one above.
  useLayoutEffect(() => {
    openScreens += 1
    return () => {
      openScreens -= 1
      if (openScreens === 0) {
        const root = document.documentElement
        root.classList.remove('light')
        applyHqPlusPalette(root, 'classic')
        applyHqPlusDecor(root, 'full')
      }
    }
  }, [])
}

/** The smallest a finger hits reliably (Apple HIG). */
export const HQP_TOUCH = 44

export const hqpWeb = {
  slide: {
    opacity: 1,
    transitionProperty: 'transform, opacity',
    transitionDuration: '280ms',
    transitionTimingFunction: 'cubic-bezier(.22,.8,.2,1)'
  },
  noScrollbar: { overflow: 'scroll', scrollbarWidth: 'none' }
} as const

export const hqpStyles = StyleSheet.create({
  label: {
    fontFamily: hqp.mono,
    fontSize: 11,
    letterSpacing: 1.5,
    textTransform: 'uppercase',
    color: hqp.faint
  },
  button: {
    minHeight: HQP_TOUCH,
    borderRadius: 12,
    backgroundColor: hqp.soft2,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
    flexGrow: 1,
    flexBasis: '40%'
  },
  buttonMain: { backgroundColor: hqp.ice, flexBasis: '100%' },
  buttonGhost: { backgroundColor: 'transparent', borderWidth: 1, borderColor: hqp.line },
  buttonLabel: { color: hqp.fg, fontSize: 14, fontWeight: '500', textAlign: 'center' },
  buttonLabelMain: { color: hqp.ink, fontWeight: '600' },
  buttonLabelGhost: { color: hqp.mute },
  pressed: { opacity: 0.6 },
  hint: { fontSize: 12, color: hqp.faint, lineHeight: 17 },
  error: { fontSize: 12.5, color: hqp.rose, lineHeight: 17 },
  pill: {
    height: 32,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: hqp.line,
    justifyContent: 'center'
  },
  pillLabel: { color: hqp.mute, fontSize: 12.5, fontWeight: '500' },
  link: { color: hqp.ice, fontSize: 13, fontWeight: '500', paddingVertical: 6 }
})

export const hqpScreenStyles = StyleSheet.create({
  root: { flex: 1, backgroundColor: hqp.bg },
  screen: { flex: 1, overflow: 'hidden' },
  error: { color: hqp.rose, fontSize: 14, padding: 24, textAlign: 'center', flex: 1 },
  toast: {
    position: 'absolute',
    left: 16,
    right: 16,
    alignItems: 'center',
    zIndex: 12
  },
  toastText: {
    backgroundColor: hqp.card,
    borderWidth: 1,
    borderColor: hqp.line2,
    color: hqp.fg,
    paddingVertical: 9,
    paddingHorizontal: 14,
    borderRadius: 12,
    fontSize: 13,
    overflow: 'hidden'
  }
})
