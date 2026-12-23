// Custom build (hq-plus-instant, Codex 14.11): cards the owner just settled, shown closed before a
// read confirms it. Laid on the day's rows before they fold by conversation, so a card folded into a
// conversation leaves its parts, and the conversation closes with its last one, as the next read will
// have it.
import type { HqPlusDone, HqPlusLogItem } from './hq-plus-log'

/** The id a card is held settled by. Why not the row's own: a card the journal also has carries the
 *  journal's id in the feed and the bell's in the popup and the bell list. */
export function hqPlusSettleKey(card: { id: string; inbox?: { id: string } | null }): string {
  return card.inbox ? `inbox:${card.inbox.id}` : card.id
}

/** Cards the owner just settled, by settle key, with what was chosen. */
export type HqPlusSettled = ReadonlyMap<string, { done: HqPlusDone }>

export function hqPlusWithSettled(
  rows: readonly HqPlusLogItem[],
  settled: HqPlusSettled
): readonly HqPlusLogItem[] {
  if (settled.size === 0) {
    return rows
  }
  return rows.map((row) => {
    const held = row.kind === 'card' && row.open ? settled.get(hqPlusSettleKey(row)) : undefined
    return held ? { ...row, open: false, done: held.done } : row
  })
}
