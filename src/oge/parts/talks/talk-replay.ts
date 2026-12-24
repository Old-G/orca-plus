import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { OgeVerifyContext } from '../../kernel/part'
import { CORE_SOURCES } from '../../read-orca/pulse-core-sources'
import { openFrozen } from '../../read-orca/frozen-copy'
import { openPulse, readSource } from '../../read-orca/pulse-source'
import { OgeStore } from '../../store/oge-store'
import { cardLines, INBOX_CARDS, WAITING_ASKS } from './inbox-cards'
import { addLine, lineMessageId, readTalk, TALK_MIGRATIONS, type IncomingLine } from './talk-store'

const BASE_DIR = '2026-12-23-router-pereborka'
const BASE_FILES = ['base-21.tsv', 'base-22-23.tsv']

type BaseRow = {
  channel: string
  ts: string
  work: string
  topic: string
  repeat: boolean
  file: number
  series: number
}

function readBase(runsDir: string): BaseRow[] {
  const rows = BASE_FILES.flatMap((file, index) => {
    const [head, ...lines] = readFileSync(join(runsDir, BASE_DIR, file), 'utf8')
      .trim()
      .split('\n')
    const names = head!.split('\t')
    return lines.map((line): BaseRow => {
      const cells = line.split('\t')
      const cell = (name: string): string => cells[names.indexOf(name)] ?? ''
      const [channel = '', ts = ''] = cell('key').split(':').slice(-2)
      return {
        channel,
        ts,
        work: cell('work'),
        topic: cell('topic'),
        repeat: cell('label') === 'BURST_DUP',
        file: index,
        series: -1
      }
    })
  }).sort((a, b) => Number(a.ts) - Number(b.ts))
  // A repeat belongs to the series it repeats: the last one here on its topic, on its task, or at all.
  const task = (row: BaseRow): string | undefined => /DEV-\d+/.exec(row.topic)?.[0]
  rows.forEach((row, i) => {
    const heads = rows.slice(0, i).filter((one) => !one.repeat && one.channel === row.channel)
    const head =
      heads.findLast((one) => one.topic === row.topic) ??
      heads.findLast((one) => task(one) !== undefined && task(one) === task(row)) ??
      heads.at(-1)
    row.series = row.repeat && head ? head.series : i
  })
  return rows
}

/** The morning that made 28 cards of one live talk: the busiest channel of the first day, to its last repeat. */
function longestTalk(rows: readonly BaseRow[]): BaseRow[] {
  const repeats = rows.filter((row) => row.repeat && row.file === 0)
  const channels = [...Map.groupBy(repeats, (row) => row.channel).values()]
  const last = channels.sort((a, b) => b.length - a.length)[0]?.at(-1)
  return rows.filter((row) => row.channel === last?.channel && Number(row.ts) <= Number(last.ts))
}

type Arrival = IncomingLine & { seenAt: number; cards: Set<BaseRow> }

/** Every line of the cards the base rows came on, in the order Orca+ saw them. */
function arrivals(pulse: DatabaseSync, store: OgeStore, rows: readonly BaseRow[]): Arrival[] {
  const exact = pulse.prepare(
    `SELECT ${INBOX_CARDS.columns} FROM ${INBOX_CARDS.from} WHERE t.dedupe_key = ? ORDER BY t.created_at`
  )
  const inside = pulse.prepare(
    `SELECT ${INBOX_CARDS.columns} FROM ${INBOX_CARDS.from} WHERE ${INBOX_CARDS.where}
     AND instr(t.ref_id, ?) > 0 ORDER BY t.created_at`
  )
  const found = new Map<string, Arrival>()
  for (const row of rows) {
    const { channel, ts } = row
    const own = exact.all(`hq-intake:${channel}:${ts}`)
    for (const card of own.length ? own : inside.all(ts)) {
      const seen = new Map<string, number>()
      const parts = (JSON.parse(String(card.ref_id)) as { dmParts?: Record<string, unknown>[] })
        .dmParts
      for (const part of parts ?? []) {
        seen.set(String(part.ts), Number(part.dmSeenAt ?? part.at))
      }
      for (const line of cardLines(card, store.as('talks')) ?? []) {
        const key = lineMessageId(line)
        const seenAt = seen.get(line.ts) ?? line.cardAt
        const before = found.get(key)
        const cards = (before?.cards ?? new Set()).add(row)
        found.set(key, before && before.seenAt <= seenAt ? before : { ...line, seenAt, cards })
      }
    }
  }
  return [...found.values()].sort((a, b) => a.seenAt - b.seenAt || a.at - b.at)
}

/** The labelled cards through the real rule. A base row is a card with all its messages («Hi» and the ask
 *  may be two). `lost`: a request none of whose messages is on a card and turned it unread when it came —
 *  with everything before it already dealt with, the worst case. */
export async function replayTalks(context: OgeVerifyContext): Promise<string[]> {
  const frozen = openFrozen(context)
  const rows = readBase(context.runsDir)
  const base = new Map(rows.map((row) => [`${row.channel}:${row.ts}`, row]))
  const store = new OgeStore(':memory:', [
    { row: 'g3', name: 'talks', migrations: TALK_MIGRATIONS }
  ])
  const pulse = openPulse(frozen.pulseDb)
  try {
    for (const source of CORE_SOURCES) {
      if (source.name === 'people' || source.name === 'conversation_messages') {
        await readSource(pulse, store, source)
      }
    }
    await readSource(pulse, store, WAITING_ASKS)
    const talkOf = new Map<BaseRow, string>()
    const raised = new Set<BaseRow>()
    const passedOver: string[] = []
    store.transaction('talks', (tx) => {
      for (const line of arrivals(pulse, store, rows)) {
        tx.db.exec('UPDATE talks_line SET done_at = 1')
        const id = addLine(tx, { ...line, doneAt: null })
        const row = base.get(`${line.channel}:${line.ts}`)
        if (row && !talkOf.has(row)) {
          talkOf.set(row, id)
        }
        const card = readTalk(tx, id)
        if (card?.unread && card.items.some((item) => item.messageId === lineMessageId(line))) {
          line.cards.forEach((one) => raised.add(one))
        } else if ([...line.cards].some((one) => one.work === 'yes')) {
          passedOver.push(line.text)
        }
      }
    })
    const cards = Map.groupBy(
      rows.filter((row) => talkOf.has(row)),
      (row) => talkOf.get(row)!
    )
    const folded = [...cards.values()].flatMap((card) => card.slice(1)).filter((row) => row.repeat)
    const mixed = [...cards.values()].filter((card) => {
      const heads = new Set(card.map((row) => rows[row.series]!.topic))
      return heads.size > 1
    })
    const hidden = (work: string): BaseRow[] =>
      rows.filter((row) => row.work === work && !raised.has(row))
    const lost = hidden('yes')
    const shown = (ids: Iterable<string>): number =>
      [...new Set(ids)].filter((id) => readTalk(store.as('talks'), id)?.shown).length
    const burst = longestTalk(rows)
    const names = (list: readonly BaseRow[]): string => list.map((row) => row.ts).join(',') || '-'
    return [
      `REPLAY folded=${folded.length} mixed=${mixed.length} lost=${lost.length} burst28=${shown(
        burst.flatMap((row) => talkOf.get(row) ?? [])
      )}`,
      `BASE rows=${rows.length} read=${talkOf.size} repeats=${rows.filter((row) => row.repeat).length} requests=${rows.filter((row) => row.work === 'yes').length}`,
      `CARDS before=${rows.length} after=${shown(talkOf.values())} quiet=${rows.length - raised.size}`,
      `APART ${names(rows.filter((row) => row.repeat && !folded.includes(row)))}`,
      `MIXED ${names(mixed.flat())}`,
      `LOST ${names(lost)} unclear=${names(hidden('unclear'))}`,
      `QUIET ${JSON.stringify(passedOver)}`
    ]
  } finally {
    pulse.close()
    store.close()
    frozen.close()
  }
}
