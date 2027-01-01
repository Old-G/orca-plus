// Custom build (headquarters): the phone overview in HQ+'s palette. Status colour always comes with a
// sign and a word. The hues that only tell projects apart, and «waiting», are the Mac's HQ screen's.
import type { OverviewStatus } from '../../../src/shared/hq-overview'
import type { HqPlusPalette } from '../../../src/shared/hq-plus-palette'
import type { MobileColorScheme } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useHqpMacPalette } from './hq-plus-mac-palette-choice'
import { hqpPalette } from './hq-plus-phone-palette'

type Tone = { readonly fg: string; readonly soft: string }

export type OverviewPalette = {
  readonly bg: string
  readonly surface: string
  readonly field: string
  readonly line: string
  readonly fg: string
  readonly mute: string
  readonly faint: string
  readonly accent: string
  readonly onAccent: string
  readonly pressed: string
  readonly status: Readonly<Record<OverviewStatus, Tone>>
  readonly marks: readonly Tone[]
}

const HUES = [
  { light: '#005f5a', dark: '#96f7e4', soft: 'rgba(0, 187, 167, 0.15)' },
  { light: '#00598a', dark: '#b8e6fe', soft: 'rgba(0, 166, 244, 0.15)' },
  { light: '#372aac', dark: '#c6d2ff', soft: 'rgba(97, 95, 255, 0.15)' },
  { light: '#5d0ec0', dark: '#ddd6ff', soft: 'rgba(142, 81, 255, 0.15)' },
  { light: '#a50036', dark: '#ffccd3', soft: 'rgba(255, 32, 86, 0.15)' },
  { light: '#9f2d00', dark: '#ffd6a7', soft: 'rgba(255, 105, 0, 0.15)' },
  { light: '#3c6300', dark: '#d8f999', soft: 'rgba(124, 207, 0, 0.15)' },
  { light: '#1d293d', dark: '#e2e8f0', soft: 'rgba(98, 116, 142, 0.15)' }
] as const

const WAITING = { light: '#1447e6', dark: '#8ec5ff', soft: 'rgba(43, 127, 255, 0.12)' } as const

function overviewOf(palette: HqPlusPalette, scheme: MobileColorScheme): OverviewPalette {
  const hqp = hqpPalette(palette, scheme)
  const tone = (hue: (typeof HUES)[number] | typeof WAITING): Tone => ({
    fg: hue[scheme],
    soft: hue.soft
  })
  return {
    bg: hqp.bg,
    surface: hqp.card,
    field: hqp.card,
    line: hqp.line,
    fg: hqp.fg,
    mute: hqp.mute,
    faint: hqp.faint,
    accent: hqp.ice,
    onAccent: hqp.ink,
    pressed: hqp.soft2,
    status: {
      needs: { fg: hqp.amber, soft: hqp.amberSoft },
      stopped: { fg: hqp.fg, soft: hqp.soft2 },
      waiting: tone(WAITING),
      going: { fg: hqp.ice, soft: hqp.iceSoft },
      unled: { fg: hqp.mute, soft: hqp.soft2 },
      reminder: { fg: hqp.mute, soft: hqp.soft2 },
      quiet: { fg: hqp.faint, soft: hqp.soft }
    },
    marks: HUES.map(tone)
  }
}

const palettes = {
  classic: { dark: overviewOf('classic', 'dark'), light: overviewOf('classic', 'light') },
  graphite: { dark: overviewOf('graphite', 'dark'), light: overviewOf('graphite', 'light') },
  midnight: { dark: overviewOf('midnight', 'dark'), light: overviewOf('midnight', 'light') }
}

export function overviewPalette(
  palette: HqPlusPalette,
  scheme: MobileColorScheme
): OverviewPalette {
  return palettes[palette][scheme]
}

export function useOverviewPalette(): OverviewPalette {
  return overviewPalette(useHqpMacPalette(), useMobileColorScheme())
}
