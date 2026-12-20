// Custom build (headquarters): layout of the phone overview's rows; colours come from the palette.
import { StyleSheet } from 'react-native'
import { HQP_TOUCH } from './hq-plus-phone-theme'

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
  filters: { paddingHorizontal: 12, gap: 6 },
  filterTouch: { minHeight: HQP_TOUCH, justifyContent: 'center' },
  filter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1
  },
  filterLabel: { fontSize: 13.5, fontWeight: '500' },
  filterCount: { fontSize: 13.5, fontWeight: '600', fontVariant: ['tabular-nums'] },
  asks: { paddingHorizontal: 14, paddingBottom: 8, gap: 8 },
  asksHead: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: HQP_TOUCH },
  asksTitle: { flex: 1, fontSize: 15, fontWeight: '600' },
  asksAll: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    minHeight: HQP_TOUCH,
    paddingLeft: 12
  },
  asksAllLabel: { fontSize: 14, fontWeight: '600' },
  ask: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    overflow: 'hidden',
    paddingRight: 10,
    minHeight: 64
  },
  askEdge: { width: 3, alignSelf: 'stretch' },
  askBody: { flex: 1, paddingVertical: 11, gap: 4 },
  askReason: { fontSize: 12, fontWeight: '600' },
  askText: { fontSize: 16.5, lineHeight: 22, fontWeight: '600' },
  meta: { fontSize: 12.5, lineHeight: 17 },
  project: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 64,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth
  },
  mark: { width: 38, height: 38, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  markLabel: { fontSize: 14, fontWeight: '700', letterSpacing: 0.3 },
  projectBody: { flex: 1, gap: 4 },
  projectTop: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  projectName: { flexShrink: 1, fontSize: 15.5, fontWeight: '600' },
  projectArea: { flexShrink: 2, fontSize: 12.5 },
  age: { marginLeft: 'auto', fontSize: 12.5, fontVariant: ['tabular-nums'] },
  legend: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  legendCount: { fontSize: 12.5, fontWeight: '600', fontVariant: ['tabular-nums'] },
  bar: {
    flex: 1,
    maxWidth: 96,
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
    flexDirection: 'row',
    gap: 2,
    marginLeft: 'auto'
  },
  work: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 56,
    paddingLeft: 18,
    paddingRight: 14,
    paddingVertical: 10
  },
  workDivider: { borderBottomWidth: StyleSheet.hairlineWidth },
  workSign: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center'
  },
  workBody: { flex: 1, gap: 3 },
  workTitle: { fontSize: 15, lineHeight: 20, fontWeight: '500' },
  workLine: { fontSize: 13.5, lineHeight: 18 },
  progress: { flexDirection: 'row', height: 3, borderRadius: 2, marginTop: 3, maxWidth: 160 }
})
