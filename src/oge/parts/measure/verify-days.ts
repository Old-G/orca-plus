import type { OgeVerifyContext } from '../../kernel/part'
import { openFrozen } from '../../read-orca/frozen-copy'
import { ledSince } from '../address/pulse-moment'
import { notCome, replayFlow } from '../shadow/orca-flow'
import { cardsLine } from './card-count'
import { dayLine, dayRows, measureDay, type Measured } from './day-measure'
import { copyOf, DAY_SETS, isRead, missingFile, readDaySet } from './day-sets'

async function replayDay(
  context: OgeVerifyContext,
  set: (typeof DAY_SETS)[number]
): Promise<{ rows: Measured[]; cards: string }> {
  const frozen = openFrozen({ ...context, frozenDir: copyOf(set, context) })
  try {
    const labelled = readDaySet(set, context.runsDir)
    const { replayed, store } = await replayFlow(
      frozen.pulseDb,
      labelled.filter(isRead),
      ledSince(frozen.tx)
    )
    // Why counted all the same: nobody is told about them, so a request among them is lost.
    const outside = labelled
      .filter((row) => !isRead(row))
      .map((row) => notCome(row, { at: null, said: null, owner: null }))
    try {
      const rows = measureDay(store.as('measure'), frozen.tx, [...replayed, ...outside])
      // A comment has no time in its id; the days of the messages are enough.
      const said = replayed.map(({ row }) => Number(row.ts) * 1000).filter(Number.isFinite)
      return { rows, cards: cardsLine(set.name, frozen.pulseDb, said) }
    } finally {
      store.close()
    }
  } finally {
    frozen.close()
  }
}

/** One line for each labelled set, all by the same strict definitions; `json` names the rows behind them,
 *  the name of a set (`verify l0 live`) asks for that one alone. */
export async function verifyDays(context: OgeVerifyContext): Promise<string[]> {
  const lines: string[] = []
  const asked = DAY_SETS.filter(({ name }) => context.args.includes(name))
  for (const set of asked.length > 0 ? asked : DAY_SETS) {
    const missing = missingFile(set, context.runsDir)
    if (missing) {
      lines.push(`DAY set=${set.name} not labelled yet: no ${missing}`)
      continue
    }
    const { rows, cards } = await replayDay(context, set)
    lines.push(dayLine(set.name, rows), cards)
    const outside = rows.filter(({ row }) => !isRead(row))
    if (outside.length > 0) {
      const lost = outside.filter((one) => one.lost !== null).length
      lines.push(
        `OUTSIDE set=${set.name} rows=${outside.length} lost=${lost}: OGE does not read there`
      )
    }
    const unread = rows.filter(({ row, card, address }) => isRead(row) && !(card && address))
    if (unread.length > 0) {
      lines.push(`UNREAD set=${set.name} rows=${unread.length}: no card in the copy, or no answer`)
    }
    if (context.args.includes('json')) {
      lines.push(JSON.stringify(dayRows(set.name, rows)))
    }
  }
  return lines
}
