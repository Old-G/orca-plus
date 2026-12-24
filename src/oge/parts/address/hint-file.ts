import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { OgeHostContext, OgeService } from '../../kernel/part'
import { OgeTx } from '../../store/oge-tx'
import { openToRead } from '../serve/work-answer'
import { isOpenChat } from '../works/live-chat'

/** Cards, newest first; Orca+ drops a file over 256 KB as a whole. */
const KEPT = 500

/** By the inbox row of the card: OGE's answer from the moment the message came. No text of the message.
 *  `work`: the known work or talk no open chat carries on now; Orca+ may offer a new chat for it. */
export type CardHint = { trust: string; chat: string | null; name: string | null; work?: string }
/** Every open card is in `talks`; one that came before OGE has no hint. `goodAt`: the last look that read all. */
export type CardHints = {
  v: 1
  at: number
  goodAt: number
  hints: Record<string, CardHint>
  talks: { id: string; cards: string[] }[]
}

function isOn(home: string): boolean {
  const file = join(home, 'config.json')
  return (
    existsSync(file) &&
    (JSON.parse(readFileSync(file, 'utf8')) as { cardHint?: unknown }).cardHint === true
  )
}

const OPEN_CARDS = `SELECT card, MAX(card_at) AS at FROM talks_line WHERE done_at IS NULL
  GROUP BY card ORDER BY at DESC, card LIMIT ${KEPT}`

function workName(tx: OgeTx, work: string | null): string | null {
  const row = work?.startsWith('chat:')
    ? tx.get('chat', work.slice('chat:'.length))
    : work && tx.get('work', work)
  const name = row && (row.title ?? row.address)
  return name ? String(name) : null
}

export function cardHints(home: string, now: number, goodAt: number | null): CardHints {
  const db = openToRead(home)
  try {
    const tx = new OgeTx(db, 'hints')
    const hints: CardHints['hints'] = {}
    // Newest first, so the earliest answer for a card is written last and stays.
    for (const row of tx.all(
      `SELECT a.trust, a.chat, a.work_id, l.card FROM address_first a
       JOIN talks_line l ON l.message_id = a.message_id JOIN (${OPEN_CARDS}) o ON o.card = l.card
       WHERE l.done_at IS NULL ORDER BY a.at DESC, a.message_id DESC`
    )) {
      const chat = row.chat === null ? undefined : tx.get('chat', String(row.chat))
      const work = isOpenChat(tx, chat)
        ? null
        : workName(tx, row.work_id === null ? null : String(row.work_id))
      hints[String(row.card)] = {
        trust: String(row.trust),
        chat: row.chat === null ? null : String(row.chat),
        name: chat?.address ? String(chat.address) : null,
        ...(work && { work })
      }
    }
    const talks = new Map<string, string[]>()
    for (const row of tx.all(
      `SELECT DISTINCT l.talk_id, l.card, o.at FROM talks_line l JOIN (${OPEN_CARDS}) o ON o.card = l.card
       WHERE l.done_at IS NULL ORDER BY o.at, l.card, l.talk_id`
    )) {
      const id = String(row.talk_id)
      talks.set(id, [...(talks.get(id) ?? []), String(row.card)])
    }
    return {
      v: 1,
      at: now,
      goodAt: goodAt ?? 0,
      hints,
      talks: Array.from(talks, ([id, cards]) => ({ id, cards }))
    }
  } finally {
    db.close()
  }
}

/** Writes `hints.json` after each look while config.json says `"cardHint": true`; that is read anew each time, so no restart. */
export function startHintFile({ home }: OgeHostContext): OgeService {
  const file = join(home, 'hints.json')
  let said: string | null = null
  const looked = (goodAt: number | null): void => {
    try {
      if (isOn(home)) {
        const hints = JSON.stringify(cardHints(home, Date.now(), goodAt))
        writeFileSync(`${file}.tmp`, hints, { mode: 0o600 })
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
  return { looked, problem: () => said, stop: () => rmSync(file, { force: true }) }
}
