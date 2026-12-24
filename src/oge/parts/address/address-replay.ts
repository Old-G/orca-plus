import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { OgeVerifyContext } from '../../kernel/part'
import { CORE_SOURCES } from '../../read-orca/pulse-core-sources'
import { readSource, type PulseSource } from '../../read-orca/pulse-source'
import { feedPart } from '../../run/oge-pass'
import { OgeStore } from '../../store/oge-store'
import type { OgeTx } from '../../store/oge-tx'
import { cardLines, INBOX_CARDS } from '../talks/inbox-cards'
import { addLine, lineMessageId, type IncomingLine } from '../talks/talk-store'
import { talksPart } from '../talks/part'
import { leadOfChat } from '../works/live-chat'
import { leadsOfWork } from '../works/work-leads'
import { chainOf } from '../works/work-chain'
import { worksPart } from '../works/part'
import { findAddress, type Address } from './find-address'
import { PulseMoment, type LedSince } from './pulse-moment'

const BASE_DIR = '2026-12-23-router-pereborka'
/** Each file's first day; the rows of the 21st carry the time alone, in the owner's time zone. */
const BASE_FILES = { 'base-21.tsv': '2026-12-21 ', 'base-22-23.tsv': '' }
const ZONE = '+03:00'

type BaseRow = {
  name: string
  channel: string
  ts: string
  label: string
  right: string
  decidedAt: number
}
type Case = { row: BaseRow; moment: 'decided' | 'written'; at: number }
type Verdict = 'right' | 'team' | 'other' | 'none'
type Outcome = Case & { address: Address; verdict: Verdict }

export function readLabelled(runsDir: string): BaseRow[] {
  return Object.entries(BASE_FILES).flatMap(([file, day], index) => {
    const [head, ...lines] = readFileSync(join(runsDir, BASE_DIR, file), 'utf8')
      .trim()
      .split('\n')
    const names = head!.split('\t')
    return lines.map((line, i): BaseRow => {
      const cells = line.split('\t')
      const cell = (name: string): string => cells[names.indexOf(name)] ?? ''
      const [channel = '', ts = ''] = cell('key').split(':').slice(-2)
      return {
        name: `${'AB'[index]}${i + 1}`,
        channel,
        ts,
        label: cell('label'),
        right: /^[0-9a-f]{8}\S*/.exec(cell('right_chat'))?.[0] ?? '',
        decidedAt: Date.parse(`${day}${cell('time')}${ZONE}`.replace(' ', 'T'))
      }
    })
  })
}

/** What the replayed parts read; cards of the owner's sends and decisions say nothing about an address. */
const SOURCES: readonly PulseSource[] = [
  ...CORE_SOURCES.filter(({ name }) => name !== 'drafts' && name !== 'decisions'),
  ...(worksPart.sources ?? []).filter(({ name }) => name !== 'works_decision')
]

/** Reads what appeared between the last moment and this one. */
async function stepTo(pulse: PulseMoment, store: OgeStore, at: number): Promise<void> {
  pulse.moveTo(at)
  for (const source of SOURCES) {
    await readSource(pulse.db, store, source, { now: () => at })
    // Why: a full look every ten minutes finds what the cursor may miss; here the past stands still.
    const name = `pulse:${source.name}`
    const cursor = store.as('reader').state<Record<string, unknown>>(name)
    store.as('reader').setState(name, { ...cursor, fullAt: Number.MAX_SAFE_INTEGER })
  }
  await feedPart(store, worksPart)
}

const lineSql = `SELECT ${INBOX_CARDS.columns} FROM ${INBOX_CARDS.from}`

/** The message of a base row as Orca+ carded it, with the lines of that card written by the moment. */
function linesOf(pulse: PulseMoment, tx: OgeTx, { row, at }: Case): IncomingLine[] {
  const { channel, ts } = row
  const own = pulse.db
    .prepare(`${lineSql} WHERE t.dedupe_key = ? ORDER BY t.created_at`)
    .all(`hq-intake:${channel}:${ts}`)
  const cards = own.length
    ? own
    : pulse.db
        .prepare(
          `${lineSql} WHERE ${INBOX_CARDS.where} AND instr(t.ref_id, ?) > 0 ORDER BY t.created_at`
        )
        .all(ts)
  return cards
    .flatMap((card) => cardLines(card, tx) ?? [])
    .filter((line) => line.channel === channel && line.at <= at)
    .sort((a, b) => a.at - b.at)
}

/** The same team: one leads the other, one goes on with the other's conversation, or both led one work. */
function sameTeam(tx: OgeTx, named: string, right: string): boolean {
  const works = tx.all('SELECT work_id FROM works_lead WHERE chat = ?', named)
  return (
    leadOfChat(tx, named) === right ||
    leadOfChat(tx, right) === named ||
    chainOf(tx, named).includes(right) ||
    works.some((row) => leadsOfWork(tx, String(row.work_id)).some(({ chat }) => chat === right))
  )
}

function judge(tx: OgeTx, { chat }: Address, right: string): Verdict {
  if (!chat) {
    return 'none'
  }
  if (!right) {
    return 'other'
  }
  if (chat.startsWith(right)) {
    return 'right'
  }
  const full = tx.all('SELECT id FROM chat WHERE id >= ? AND id < ?', right, `${right}g`)[0]?.id
  return full && sameTeam(tx, chat, String(full)) ? 'team' : 'other'
}

/** When each chat began to lead each work, by the dated records the running OGE holds. */
function ledSince(tx: OgeTx): LedSince[] {
  return tx
    .all(
      `SELECT l.work_id, l.chat, MAX(COALESCE(l.since, 0), COALESCE(c.opened_at, 0)) AS since
       FROM works_lead l JOIN chat c ON c.id = l.chat`
    )
    .map((row) => ({ work: String(row.work_id), chat: String(row.chat), since: Number(row.since) }))
}

function report(outcomes: readonly Outcome[], moment: Case['moment']): string[] {
  const mine = outcomes.filter((one) => one.moment === moment)
  const of = (label: string): Outcome[] => mine.filter(({ row }) => row.label === label)
  const count = (list: readonly Outcome[], ...verdicts: Verdict[]): number =>
    list.filter(({ verdict }) => verdicts.includes(verdict)).length
  const missed = of('MISSED_CHAT')
  const fresh = of('NEW_RIGHT')
  const open = mine.filter(({ address }) => !address.askFirst).length
  const named = (list: readonly Outcome[]): string =>
    list
      .map(({ row, address, verdict }) =>
        [
          row.name,
          verdict,
          address.trust,
          address.trace,
          address.via,
          address.chat?.slice(0, 8)
        ].join('/')
      )
      .join(' ') || '-'
  const sure = missed.filter(({ address }) => address.trust === 'exact')
  return [
    `${moment === 'decided' ? 'REPLAY' : 'WRITTEN'} found=${count(missed, 'right', 'team')} false=${count(fresh, 'other')} auto=${open}`,
    `  of ${missed.length}: right=${count(missed, 'right')} team=${count(missed, 'team')} other=${count(missed, 'other')} none=${count(missed, 'none')}; exact ${count(sure, 'right', 'team')} right, ${count(sure, 'other')} wrong`,
    `  false exact=${fresh.filter(({ address }) => address.trust === 'exact').length} hint=${fresh.filter(({ address }) => address.trust === 'hint').length} of ${fresh.length}`,
    `  MISSED ${named(missed)}`,
    `  NEW ${named(fresh.filter(({ verdict }) => verdict !== 'none'))}`,
    `  OK ${named(of('OK'))} WRONG ${named(of('WRONG_CHAT'))}`
  ]
}

/** The labelled messages through the real rule, each with the base as it was at its own moment. */
export async function replayAddresses(context: OgeVerifyContext): Promise<string[]> {
  const rows = readLabelled(context.runsDir)
  const cases = rows
    .flatMap((row): Case[] => [
      { row, moment: 'decided', at: row.decidedAt },
      { row, moment: 'written', at: Math.ceil(Number(row.ts) * 1000) }
    ])
    .sort((a, b) => a.at - b.at)
  const store = new OgeStore(':memory:', [worksPart, talksPart])
  const pulse = new PulseMoment(context.pulseDb, ledSince(context.tx))
  const outcomes: Outcome[] = []
  let unread = 0
  try {
    for (const one of cases) {
      await stepTo(pulse, store, one.at)
      const { row } = one
      store.transaction('talks', (tx) => {
        const ids = linesOf(pulse, tx, one).map((line) => {
          addLine(tx, line)
          return { ts: line.ts, id: lineMessageId(line) }
        })
        const id = (ids.find(({ ts }) => ts === row.ts) ?? ids.at(-1))?.id
        if (!id) {
          unread++
          return
        }
        const address = findAddress(tx, id)
        outcomes.push({ ...one, address, verdict: judge(tx, address, row.right) })
      })
    }
    return [
      ...report(outcomes, 'decided'),
      ...report(outcomes, 'written'),
      `BASE rows=${rows.length} unread=${unread}`
    ]
  } finally {
    pulse.close()
    store.close()
  }
}
