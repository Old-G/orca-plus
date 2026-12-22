// Custom build (headquarters): the phone overview's two palettes — graphite beside HQ+'s dark
// chrome, mineral paper in the light scheme. Status colour always comes with a sign and a word.
import type { OverviewStatus } from '../../../src/shared/hq-overview'
import type { MobileColorScheme } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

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

const dark: OverviewPalette = {
  bg: '#070d13',
  surface: '#0c1720',
  field: '#101e29',
  line: 'rgba(160, 205, 215, 0.16)',
  fg: '#eaf4f6',
  mute: '#a9bec6',
  faint: '#8299a3',
  accent: '#46d3b9',
  onAccent: '#04201b',
  pressed: 'rgba(160, 205, 215, 0.1)',
  status: {
    needs: { fg: '#ffc35a', soft: 'rgba(255, 195, 90, 0.15)' },
    waiting: { fg: '#86b9ff', soft: 'rgba(134, 185, 255, 0.15)' },
    going: { fg: '#46d3b9', soft: 'rgba(70, 211, 185, 0.14)' },
    unled: { fg: '#c0aef5', soft: 'rgba(192, 174, 245, 0.15)' },
    reminder: { fg: '#c0aef5', soft: 'rgba(192, 174, 245, 0.15)' },
    quiet: { fg: '#8299a3', soft: 'rgba(130, 153, 163, 0.14)' }
  },
  marks: [
    { fg: '#7fe3d2', soft: 'rgba(70, 211, 185, 0.2)' },
    { fg: '#9cc6ff', soft: 'rgba(134, 185, 255, 0.2)' },
    { fg: '#ffd08a', soft: 'rgba(255, 195, 90, 0.2)' },
    { fg: '#d0c2fa', soft: 'rgba(192, 174, 245, 0.2)' },
    { fg: '#ffb3ad', soft: 'rgba(255, 140, 130, 0.2)' },
    { fg: '#a8e6a1', soft: 'rgba(120, 210, 120, 0.2)' },
    { fg: '#f0b6e6', soft: 'rgba(231, 163, 255, 0.2)' },
    { fg: '#c6d4da', soft: 'rgba(160, 190, 200, 0.2)' }
  ]
}

const light: OverviewPalette = {
  bg: '#f3f1ec',
  surface: '#fbfaf7',
  field: '#ffffff',
  line: 'rgba(40, 52, 56, 0.16)',
  fg: '#18211f',
  mute: '#46544f',
  faint: '#5c6965',
  accent: '#0f6b5c',
  onAccent: '#ffffff',
  pressed: 'rgba(40, 52, 56, 0.08)',
  status: {
    needs: { fg: '#855000', soft: 'rgba(214, 140, 20, 0.18)' },
    waiting: { fg: '#1f5aa6', soft: 'rgba(31, 90, 166, 0.12)' },
    going: { fg: '#0f6b5c', soft: 'rgba(15, 107, 92, 0.12)' },
    unled: { fg: '#62449f', soft: 'rgba(98, 68, 159, 0.12)' },
    reminder: { fg: '#62449f', soft: 'rgba(98, 68, 159, 0.12)' },
    quiet: { fg: '#5c6965', soft: 'rgba(40, 52, 56, 0.08)' }
  },
  marks: [
    { fg: '#0d6052', soft: 'rgba(15, 107, 92, 0.15)' },
    { fg: '#1f5aa6', soft: 'rgba(31, 90, 166, 0.14)' },
    { fg: '#855000', soft: 'rgba(214, 140, 20, 0.2)' },
    { fg: '#62449f', soft: 'rgba(98, 68, 159, 0.14)' },
    { fg: '#a2372f', soft: 'rgba(190, 70, 60, 0.14)' },
    { fg: '#33691e', soft: 'rgba(70, 140, 50, 0.16)' },
    { fg: '#8a2f7c', soft: 'rgba(160, 70, 150, 0.13)' },
    { fg: '#46544f', soft: 'rgba(40, 52, 56, 0.1)' }
  ]
}

export function overviewPalette(scheme: MobileColorScheme): OverviewPalette {
  return scheme === 'light' ? light : dark
}

export function useOverviewPalette(): OverviewPalette {
  return overviewPalette(useMobileColorScheme())
}
