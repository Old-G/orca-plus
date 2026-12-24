import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { OgeHostContext, OgeService } from '../../kernel/part'
import { openToRead } from '../serve/work-answer'

const EVERY_MS = 12_000
const KEPT = 300

/** What Orca+ shows on an incoming card: OGE's answer from the moment the message came. No text of the message. */
export type CardHint = { trust: string; chat: string | null; name: string | null }
export type CardHints = { v: 1; at: number; hints: Record<string, CardHint> }

function isOn(home: string): boolean {
  const file = join(home, 'config.json')
  return (
    existsSync(file) &&
    (JSON.parse(readFileSync(file, 'utf8')) as { cardHint?: unknown }).cardHint === true
  )
}

export function cardHints(home: string, now: number): CardHints {
  const db = openToRead(home)
  try {
    const rows = db
      .prepare(
        `SELECT a.message_id, a.trust, a.chat, c.address, l.channel, l.ts, l.card
         FROM address_first a JOIN talks_line l ON l.message_id = a.message_id LEFT JOIN chat c ON c.id = a.chat
         WHERE l.done_at IS NULL ORDER BY a.at DESC, a.message_id DESC LIMIT ?`
      )
      .all(KEPT)
    const hints: CardHints['hints'] = {}
    // Newest first, so the earliest answer for a card is written last and stays.
    for (const row of rows) {
      const hint: CardHint = {
        trust: String(row.trust),
        chat: row.chat === null ? null : String(row.chat),
        name: row.address === null ? null : String(row.address)
      }
      // A growing answer moves to its newest message, and that one was never asked about.
      if (/[#:]([\d.]+)$/.exec(String(row.message_id))?.[1] === row.ts) {
        hints[`slack:${row.channel}:${row.ts}`] = hint
      }
      hints[`card:${row.card}`] = hint
    }
    return { v: 1, at: now, hints }
  } finally {
    db.close()
  }
}

/** Keeps `hints.json` fresh while config.json says `"cardHint": true`; the file is read anew each time, so no restart. */
export function startHintFile({ home }: OgeHostContext): OgeService {
  const file = join(home, 'hints.json')
  let said: string | null = null
  const write = (): void => {
    try {
      if (isOn(home)) {
        writeFileSync(`${file}.tmp`, JSON.stringify(cardHints(home, Date.now())), { mode: 0o600 })
        renameSync(`${file}.tmp`, file)
      } else {
        rmSync(file, { force: true })
      }
      said = null
    } catch (error) {
      // The last file stays: its reader drops it by its age.
      const why = error instanceof Error ? error.message : String(error)
      if (why !== said) {
        console.error(`oge hints: ${why}`)
      }
      said = why
    }
  }
  write()
  const timer = setInterval(write, EVERY_MS).unref()
  return {
    problem: () => said,
    stop: () => {
      clearInterval(timer)
      rmSync(file, { force: true })
    }
  }
}
