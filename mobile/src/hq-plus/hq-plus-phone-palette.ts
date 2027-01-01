// Custom build (hq-plus-phone-colours): HQ+'s colours on the phone, value for value the Mac's --hqp-*
// tokens: the palettes the Mac offers (src/shared/hq-plus-palette.ts), each in dark and light.
// hq-plus-phone-palette.test.ts reads the Mac's CSS, so a colour changed there and not here fails.
import { hexToRgb } from '../../../src/shared/color/rgba-contrast'
import type { HqPlusPalette } from '../../../src/shared/hq-plus-palette'
import type { MobileColorScheme } from '../theme/mobile-theme'

const graphiteDark = {
  bg: '#0e1114',
  bg2: '#14181c',
  card: '#171b20',
  soft: 'rgba(255, 255, 255, 0.04)',
  soft2: 'rgba(255, 255, 255, 0.08)',
  line: 'rgba(255, 255, 255, 0.09)',
  line2: 'rgba(255, 255, 255, 0.22)',
  ice: '#7fc8dc',
  ink: '#0b1418',
  fg: '#e6eaed',
  mute: '#aab4bb',
  faint: '#8a949b',
  amber: '#e8b04a',
  amberInk: '#1d1300',
  red: '#f2766c',
  redInk: '#2a0705',
  rose: '#f2766c',
  green: '#62c993',
  violet: '#8a949b',
  blue: '#8a949b',
  yellow: '#e8b04a',
  slack: '#8a949b',
  gmail: '#8a949b',
  router: '#8a949b'
}

type HqpMacPalette = Readonly<Record<keyof typeof graphiteDark, string>>

const graphiteLight: HqpMacPalette = {
  bg: '#f4f3ef',
  bg2: '#ebe9e3',
  card: '#ffffff',
  soft: 'rgba(16, 42, 56, 0.04)',
  soft2: 'rgba(16, 42, 56, 0.08)',
  line: 'rgba(16, 42, 56, 0.13)',
  line2: 'rgba(16, 42, 56, 0.32)',
  ice: '#0b6276',
  ink: '#ffffff',
  fg: '#141a1d',
  mute: '#3e4a50',
  faint: '#5c676d',
  amber: '#8a5000',
  amberInk: '#ffffff',
  red: '#b3261e',
  redInk: '#ffffff',
  rose: '#b3261e',
  green: '#0d6a3d',
  violet: '#5c676d',
  blue: '#5c676d',
  yellow: '#8a5000',
  slack: '#5c676d',
  gmail: '#5c676d',
  router: '#5c676d'
}

const classicDark: HqpMacPalette = {
  bg: '#050a10',
  bg2: '#08131c',
  card: '#0b1823',
  soft: 'rgba(143, 233, 255, 0.05)',
  soft2: 'rgba(143, 233, 255, 0.09)',
  line: 'rgba(143, 233, 255, 0.14)',
  line2: 'rgba(143, 233, 255, 0.38)',
  ice: '#8fe9ff',
  ink: '#04131b',
  fg: '#eaf7fb',
  mute: '#a3c1cc',
  faint: '#6f8d99',
  amber: '#ffc35a',
  amberInk: '#1d1300',
  red: '#ff6b62',
  redInk: '#2a0705',
  rose: '#ffb3ad',
  green: '#5fe0a0',
  violet: '#b9a2ff',
  blue: '#6b96ff',
  yellow: '#f2e15c',
  slack: '#ff8fd0',
  gmail: '#ff9a6b',
  router: '#6fe3c4'
}

const classicLight: HqpMacPalette = {
  bg: '#f3f2ee',
  bg2: '#ebe9e3',
  card: '#ffffff',
  soft: 'rgba(16, 42, 56, 0.04)',
  soft2: 'rgba(16, 42, 56, 0.08)',
  line: 'rgba(16, 42, 56, 0.16)',
  line2: 'rgba(16, 42, 56, 0.4)',
  ice: '#00657b',
  ink: '#ffffff',
  fg: '#0c1418',
  mute: '#33444c',
  faint: '#4d5b62',
  amber: '#844b00',
  amberInk: '#ffffff',
  red: '#ad2016',
  redInk: '#ffffff',
  rose: '#9a352e',
  green: '#0a6a3c',
  violet: '#5636c0',
  blue: '#2450cf',
  yellow: '#6a5800',
  slack: '#a8226f',
  gmail: '#9e4110',
  router: '#0b7a62'
}

const midnightDark: HqpMacPalette = {
  bg: '#101216',
  bg2: '#13161b',
  card: '#161920',
  soft: 'rgba(232, 234, 240, 0.04)',
  soft2: 'rgba(232, 234, 240, 0.08)',
  line: '#303642',
  line2: '#4b5465',
  ice: '#8fe9ff',
  ink: '#04131b',
  fg: '#e8eaf0',
  mute: '#a7adbb',
  faint: '#8a92a4',
  amber: '#ffc35a',
  amberInk: '#1d1300',
  red: '#ff6b62',
  redInk: '#2a0705',
  rose: '#ff6b62',
  green: '#5fe0a0',
  violet: '#b9a2ff',
  blue: '#6b96ff',
  yellow: '#f2e15c',
  slack: '#8a92a4',
  gmail: '#8a92a4',
  router: '#8a92a4'
}

const midnightLight: HqpMacPalette = {
  bg: '#f4f5f8',
  bg2: '#eaedf2',
  card: '#ffffff',
  soft: 'rgba(24, 27, 34, 0.04)',
  soft2: 'rgba(24, 27, 34, 0.08)',
  line: '#d6dae3',
  line2: '#a9b1c1',
  ice: '#00657b',
  ink: '#ffffff',
  fg: '#181b22',
  mute: '#4a5162',
  faint: '#5d6577',
  amber: '#844b00',
  amberInk: '#ffffff',
  red: '#ad2016',
  redInk: '#ffffff',
  rose: '#ad2016',
  green: '#0a6a3c',
  violet: '#5636c0',
  blue: '#2450cf',
  yellow: '#6a5800',
  slack: '#5d6577',
  gmail: '#5d6577',
  router: '#5d6577'
}

export const HQP_MAC_PALETTES: Readonly<
  Record<HqPlusPalette, Readonly<Record<MobileColorScheme, HqpMacPalette>>>
> = {
  classic: { dark: classicDark, light: classicLight },
  graphite: { dark: graphiteDark, light: graphiteLight },
  midnight: { dark: midnightDark, light: midnightLight }
}

/** In light Classic and Graphite fill the badges that name a state; in dark, and in Midnight, they stay outlined, as on the Mac. */
export const HQP_PAPER_BADGES = {
  done: { fill: '#0d853b', ink: '#ffffff' },
  waits: { fill: '#c94a06', ink: '#ffffff' },
  move: { fill: '#c92a2a', ink: '#ffffff' },
  approve: { fill: '#c92a2a', ink: '#ffffff' },
  working: { fill: '#f2b100', ink: '#1d1500' }
} as const

const BADGE_TONES = {
  move: 'amber',
  approve: 'red',
  chat: 'ice',
  report: 'violet',
  slack: 'slack',
  clickup: 'blue',
  gmail: 'gmail',
  gitlab: 'amber',
  router: 'router',
  bg: 'mute',
  working: 'yellow',
  waits: 'rose',
  done: 'green',
  draft: 'violet'
} as const satisfies Record<string, keyof HqpMacPalette>

type BadgeTone = keyof typeof BADGE_TONES
type BadgeColors = { readonly fg: string; readonly edge: string; readonly fill: string }

function at(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/** A tone this phone does not know, from a newer Mac, is drawn quiet. */
export function hqpBadgeTone(tone: string): BadgeTone {
  return Object.hasOwn(BADGE_TONES, tone) ? (tone as BadgeTone) : 'bg'
}

export function hqpBadgeColors(
  palette: HqPlusPalette,
  scheme: MobileColorScheme,
  tone: BadgeTone
): BadgeColors {
  if (scheme === 'light' && palette !== 'midnight' && tone in HQP_PAPER_BADGES) {
    const { fill, ink } = HQP_PAPER_BADGES[tone as keyof typeof HQP_PAPER_BADGES]
    return { fg: ink, edge: fill, fill }
  }
  const color = HQP_MAC_PALETTES[palette][scheme][BADGE_TONES[tone]]
  return { fg: color, edge: at(color, 0.55), fill: at(color, 0.1) }
}

export type HqpPalette = HqpMacPalette & {
  readonly amberLine: string
  readonly amberSoft: string
  readonly redLine: string
  readonly redSoft: string
  readonly iceSoft: string
  /** What dims the screen behind a drawer or a sheet. */
  readonly scrim: string
}

export function hqpPalette(palette: HqPlusPalette, scheme: MobileColorScheme): HqpPalette {
  const mac = HQP_MAC_PALETTES[palette][scheme]
  return {
    ...mac,
    amberLine: at(mac.amber, 0.5),
    amberSoft: at(mac.amber, 0.1),
    redLine: at(mac.red, 0.6),
    redSoft: at(mac.red, 0.1),
    iceSoft: at(mac.ice, 0.12),
    scrim: scheme === 'light' ? 'rgba(16, 42, 56, 0.35)' : 'rgba(0, 0, 0, 0.5)'
  }
}
