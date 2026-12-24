import type { OgeVerifyContext } from '../../kernel/part'
import { openPulse } from '../../read-orca/pulse-source'
import { liveSince } from '../shadow/live-since'
import { CHOICE_CARDS, incomingOn } from './choice-sources'
import { firstChoice, HAS_OWN_RECORD, type Choice } from './ledger'

/** `messages` is counted anew from the live base, so a message the ledger missed is seen. */
export function verifyChoices({ tx, pulseDb }: OgeVerifyContext): string[] {
  const since = liveSince(tx)
  const readTo = tx.state<{ since: number }>(`pulse:${CHOICE_CARDS.name}`)?.since ?? 0
  if (since === null) {
    return ['LEDGER messages=0 kept=0 closed=0 known=0 since=-']
  }
  const kept = tx.all(`SELECT *, ${HAS_OWN_RECORD} AS own FROM choices_message`)
  const name = (channel: unknown, ts: unknown): string => `${String(channel)}:${String(ts)}`
  const ledger = new Set(kept.map((row) => name(row.channel, row.ts)))
  const all = new Set(ledger)
  const pulse = openPulse(pulseDb)
  let fresh = 0
  try {
    const cards = pulse.prepare(
      `SELECT t.rowid AS _rowid, ${CHOICE_CARDS.columns} FROM ${CHOICE_CARDS.from} WHERE ${CHOICE_CARDS.where}`
    )
    for (const row of cards.iterate()) {
      for (const { channel, ts } of incomingOn(row, since)) {
        // Came after the last look: not lost, only not read yet.
        if (Number(row.created_at) >= readTo && !ledger.has(name(channel, ts))) {
          fresh++
        } else {
          all.add(name(channel, ts))
        }
      }
    }
  } finally {
    pulse.close()
  }
  const closed = kept.flatMap((row) => {
    const key = { channel: String(row.channel), ts: String(row.ts) }
    const choice = firstChoice(tx, key)
    return choice ? [{ key, choice }] : []
  })
  const count = (test: (one: Choice) => boolean): number =>
    closed.filter(({ choice }) => test(choice)).length
  const unknown = closed.filter(({ choice }) => choice.act === 'unknown')
  const having = (column: string): number => kept.filter((row) => row[column] !== null).length
  const own = kept.filter((row) => row.own === 1).length
  const kinds = [
    `chat=${count(({ act, opened }) => act === 'chat' && !opened)}`,
    `new=${count(({ act, opened }) => act === 'chat' && opened)}`,
    ...(['skipped', 'answered', 'router', 'left', 'unknown'] as const).map(
      (kind) => `${kind}=${count(({ act }) => act === kind)}`
    )
  ].join(' ')
  return [
    `LEDGER messages=${all.size} kept=${kept.length} closed=${closed.length} known=${closed.length - unknown.length} ${kinds} fresh=${fresh} since=${new Date(since).toISOString()}`,
    `  which chat is not on record: ${count(({ act, chat }) => act === 'chat' && chat === null)}; words: in message ${own}, here ${having('words')}, nowhere ${kept.filter(({ own: has, words }) => !has && words === null).length}`,
    `  decided: Orca+ ${having('orca_at')}, OGE ${having('oge_at')} of ${kept.length}; without a card ${kept.length - having('card')}`,
    `  UNKNOWN ${unknown.map(({ key }) => name(key.channel, key.ts)).join(' ') || '-'}`
  ]
}
