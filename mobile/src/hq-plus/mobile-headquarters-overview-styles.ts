// Custom build (headquarters): layout of the phone's own Headquarters parts; colours come from the palette.
import { StyleSheet } from 'react-native'
import { hqp, HQP_TOUCH } from './hq-plus-phone-theme'

export const overviewStyles = StyleSheet.create({
  statusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 26,
    paddingHorizontal: 9,
    borderRadius: 999
  },
  statusChipLabel: { fontSize: 12.5, fontWeight: '600' },
  asks: { paddingBottom: 12, gap: 7 },
  asksHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    minHeight: HQP_TOUCH,
    marginBottom: -4
  },
  asksTitle: { flex: 1, fontSize: 15, fontWeight: '600' },
  asksAll: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    minHeight: HQP_TOUCH,
    paddingLeft: 12
  },
  asksAllLabel: { fontSize: 14, fontWeight: '600' }
})

export const headquartersStyles = StyleSheet.create({
  embedded: { backgroundColor: hqp.card, borderRadius: 12, padding: 12 },
  feed: { flex: 1 },
  detail: { padding: 14, gap: 12 },
  message: { padding: 16, color: hqp.mute },
  card: {
    borderWidth: 1,
    borderColor: hqp.line,
    borderRadius: 12,
    backgroundColor: hqp.card,
    padding: 16,
    gap: 8
  },
  thread: { borderTopWidth: 1, borderColor: hqp.line, paddingTop: 12, gap: 8 },
  title: { color: hqp.fg, fontWeight: '600', fontSize: 16 },
  body: { color: hqp.mute, fontSize: 14, lineHeight: 20 },
  action: {
    paddingHorizontal: 10,
    minHeight: HQP_TOUCH,
    justifyContent: 'center',
    borderRadius: 12
  }
})
