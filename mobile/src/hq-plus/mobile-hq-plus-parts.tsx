// Custom build (hq-plus-phone): the pieces HQ+'s phone cards share — the desktop's badge per event
// kind, the project tile, a 44-pt button, a card frame with the desktop's edge.
import type { ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { HqPlusBadge, HqPlusLookKind } from '../../../src/shared/hq-plus-kinds'
import { hqChatInitials } from '../hq/MobileHqChatList'
import { contrastRatio, hexToRgb, mix, rgbaToHex } from '../../../src/shared/color/rgba-contrast'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useHqpMacPalette } from './hq-plus-mac-palette-choice'
import { hqpBadgeColors, hqpBadgeTone } from './hq-plus-phone-palette'
import { hqp, hqpStyles } from './hq-plus-phone-theme'

export function HqpBadge({ badge }: { badge: Omit<HqPlusBadge, 'tone'> & { tone: string } }) {
  const { fg, edge, fill } = hqpBadgeColors(
    useHqpMacPalette(),
    useMobileColorScheme(),
    hqpBadgeTone(badge.tone)
  )
  return (
    <Text style={[styles.badge, { color: fg, borderColor: edge, backgroundColor: fill }]}>
      {badge.label}
    </Text>
  )
}

// The Mac's tile: the project's own colour under ink of the same hue (hq-plus.css .hqp-tile).
const TILE_COLOR = '#cfe9f2'

function tileInk(color: string): string {
  const ground = hexToRgb(color)
  const ink = mix(ground, hexToRgb('#05090d'), 14)
  return contrastRatio(ink, ground) >= 4.5 ? rgbaToHex(ink) : '#ffffff'
}

export function HqpTile({
  name,
  color,
  letters,
  small = false
}: {
  name: string | null
  color?: string | null
  /** The Mac's own letters, where it sent them. */
  letters?: string
  small?: boolean
}) {
  const label = name ?? 'HQ'
  const ground = color ?? TILE_COLOR
  return (
    <View style={[styles.tile, small && styles.tileSmall, { backgroundColor: ground }]}>
      <Text style={[styles.tileText, { color: tileInk(ground) }]}>
        {letters ?? hqChatInitials(label)}
      </Text>
    </View>
  )
}

export function HqpButton({
  label,
  main = false,
  ghost = false,
  disabled = false,
  onPress
}: {
  label: string
  main?: boolean
  ghost?: boolean
  disabled?: boolean
  onPress: () => void
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        hqpStyles.button,
        main && hqpStyles.buttonMain,
        ghost && hqpStyles.buttonGhost,
        (pressed || disabled) && hqpStyles.pressed
      ]}
    >
      <Text
        style={[
          hqpStyles.buttonLabel,
          main && hqpStyles.buttonLabelMain,
          ghost && hqpStyles.buttonLabelGhost
        ]}
        numberOfLines={2}
      >
        {label}
      </Text>
    </Pressable>
  )
}

export function HqpButtons({ children }: { children: ReactNode }) {
  return <View style={styles.buttons}>{children}</View>
}

/** A feed row: the project's tile, then its card with the edge its kind wears on the desktop. */
export function HqpCardFrame({
  look,
  approve = false,
  flash,
  project,
  color,
  bare = false,
  children
}: {
  look: HqPlusLookKind
  approve?: boolean
  flash: boolean
  project: string | null
  color: string | null
  /** Custom build (hq-project-cards): no tile, inside a project's card. */
  bare?: boolean
  children: ReactNode
}) {
  const edge = approve ? styles.cardApprove : look === 'move' ? styles.cardMove : null
  return (
    <View style={styles.row}>
      {bare ? null : <HqpTile name={project} color={color} />}
      <View style={[styles.card, edge, flash && styles.flash]}>{children}</View>
    </View>
  )
}

export function HqpHead({ children }: { children: ReactNode }) {
  return <View style={styles.head}>{children}</View>
}

export function clock(at: number | null): string {
  return at ? new Date(at).toTimeString().slice(0, 5) : ''
}

export const hqpCardStyles = StyleSheet.create({
  project: { color: hqp.fg, fontWeight: '600', fontSize: 13.5 },
  chatName: { color: hqp.mute, fontSize: 12.5 },
  time: { color: hqp.faint, fontFamily: hqp.mono, fontSize: 10.5 },
  spacer: { flexGrow: 1 },
  text: { color: hqp.fg, fontSize: 14, lineHeight: 20 },
  question: { color: hqp.fg, fontSize: 14.5, lineHeight: 21 },
  said: {
    backgroundColor: hqp.soft2,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 10,
    color: hqp.fg,
    fontSize: 13.5,
    lineHeight: 19
  },
  saidWho: { color: hqp.rose, fontWeight: '600' },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  done: { color: hqp.green, fontSize: 12.5 }
})

const styles = StyleSheet.create({
  badge: {
    fontFamily: hqp.mono,
    fontSize: 9.5,
    lineHeight: 17,
    letterSpacing: 1.1,
    paddingHorizontal: 6,
    borderRadius: 5,
    borderWidth: 1,
    overflow: 'hidden'
  },
  tile: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center'
  },
  tileSmall: { width: 22, height: 22, borderRadius: 6 },
  tileText: { fontSize: 10, fontWeight: '700' },
  row: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  card: {
    flex: 1,
    minWidth: 0,
    borderWidth: 1,
    borderColor: hqp.line,
    backgroundColor: hqp.card,
    borderRadius: 14,
    paddingVertical: 11,
    paddingHorizontal: 12,
    gap: 8
  },
  cardMove: { borderColor: hqp.amberLine },
  cardApprove: { borderColor: hqp.redLine },
  flash: { boxShadow: `0 0 0 3px ${hqp.amberLine}` },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 7, rowGap: 4 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }
})
