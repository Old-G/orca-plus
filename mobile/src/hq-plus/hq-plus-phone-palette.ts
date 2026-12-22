// Custom build (hq-plus-phone-colours): HQ+'s one palette on the phone — «Graphite» in the dark scheme,
// «Paper» in the light one, value for value the Mac's --hqp-* tokens. hq-plus-phone-palette.test.ts reads
// the Mac's CSS, so a colour changed there and not here fails.
import { hexToRgb } from '../../../src/shared/color/rgba-contrast'
import type { MobileColorScheme } from '../theme/mobile-theme'

const dark = {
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

type HqpMacPalette = Readonly<Record<keyof typeof dark, string>>

const light: HqpMacPalette = {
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

export const HQP_MAC_PALETTE: Readonly<Record<MobileColorScheme, HqpMacPalette>> = { dark, light }

/** Paper fills the badges that name a state; Graphite keeps them outlined, as the Mac does. */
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
  done: 'green'
} as const satisfies Record<string, keyof HqpMacPalette>

type BadgeTone = keyof typeof BADGE_TONES
type BadgeColors = { readonly fg: string; readonly edge: string; readonly fill: string }

function at(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

export function hqpBadgeColors(scheme: MobileColorScheme, tone: BadgeTone): BadgeColors {
  if (scheme === 'light' && tone in HQP_PAPER_BADGES) {
    const { fill, ink } = HQP_PAPER_BADGES[tone as keyof typeof HQP_PAPER_BADGES]
    return { fg: ink, edge: fill, fill }
  }
  const color = HQP_MAC_PALETTE[scheme][BADGE_TONES[tone]]
  return { fg: color, edge: at(color, 0.55), fill: at(color, 0.1) }
}

export type HqpPalette = HqpMacPalette & {
  readonly amberLine: string
  readonly amberSoft: string
  readonly redLine: string
  readonly redSoft: string
  readonly iceSoft: string
  /** What dims the screen behind a drawer or a sheet, and a panel's shadow. */
  readonly scrim: string
}

export function hqpPalette(scheme: MobileColorScheme): HqpPalette {
  const mac = HQP_MAC_PALETTE[scheme]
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
