import type { DatabaseSync } from 'node:sqlite'
import { hqIntakeKey, readHqIntake } from '../src/shared/hq-slack-intake'
import type { HqIntakeDraft } from '../src/main/hq-today/hq-slack-intake-suggest'
import { archiveTime, type ReplayWindow } from './hq-router-replay-window'

export type Observation = {
  seen: number
  draft: HqIntakeDraft
  knownThread: boolean
  // These labels are scored only after playback.
  closure: string | null
}

export type Reply = {
  seen: number
  channel: string
  at: number
  root?: string | null
  text?: string
}

export function archiveReplies(input: string, window: ReplayWindow): Reply[] {
  const rows = new Map<string, Reply>()
  for (const line of input.split(/\r?\n/)) {
    const [channel, ts] = line.split('\t')
    const at = Math.round(Number(ts) * 1_000)
    if (channel && at >= window.from && at < window.to) {
      // The timestamp-only export has neither thread nor text. Never treat it as a top-level reply.
      rows.set(`${channel}:${ts}`, { channel, at, seen: at })
    }
  }
  return [...rows.values()]
}

export function archiveMessages(input: string, window: ReplayWindow, db?: DatabaseSync) {
  const [header, ...lines] = input.split(/\r?\n/)
  const names = header.split('\t')
  const records = lines
    .filter(Boolean)
    .map((line) => {
      const values = line.split('\t')
      return Object.fromEntries(names.map((name, i) => [name, values[i] ?? '']))
    })
    .filter((row) => row.venue === 'dm' && row.day === window.day)
  const get = db?.prepare(
    "SELECT ref_id FROM inbox WHERE kind = 'hq-intake' AND dedupe_key = ? AND created_at >= ? AND created_at < ?"
  )
  const seen = new Set<string>()
  const messages: Observation[] = []
  let answers = 0
  let duplicate = 0
  let invalid = 0
  let excluded = 0
  for (const row of records.sort((a, b) => a.created.localeCompare(b.created))) {
    const first = archiveTime(row.created, window)
    if (first === null) {
      invalid++
      continue
    }
    if (first >= window.to) {
      continue
    }
    const ts = row.dedupe?.split(':').at(-1) ?? ''
    const at = Math.round(Number(ts) * 1000)
    if (
      !row.src ||
      !row.author ||
      !/^\d+(?:\.\d+)?$/.test(ts) ||
      hqIntakeKey({ channel: row.src, ts }) !== row.dedupe ||
      !(at > 0 && at < first + 1000)
    ) {
      invalid++
      continue
    }
    if (seen.has(row.dedupe)) {
      duplicate++
      continue
    }
    seen.add(row.dedupe)
    if (row.aiVia === 'answer') {
      answers++
      continue
    }
    const refs = get?.all(row.dedupe, first, Math.min(window.to, first + 1000))
    const card = refs?.length === 1 ? readHqIntake(String(refs[0].ref_id)) : null
    // A later edit or a saved group cannot stand in for the original single message.
    if (
      get &&
      (!card?.directRequest ||
        card.venue !== 'dm' ||
        hqIntakeKey(card) !== row.dedupe ||
        card.more?.length ||
        card.wholeThread ||
        card.at !== at ||
        ((!!card.text || !card.files.length) &&
          !card.text
            .replace(/\s+/g, ' ')
            .trim()
            .startsWith(row.text80.replace(/\s+/g, ' ').trim())))
    ) {
      excluded++
      continue
    }
    const done = archiveTime(row.done_at ?? '', window)
    const knownThread = !!card || row.thread === '' || /^\d+\.\d+$/.test(row.thread)
    const draft: HqIntakeDraft = {
      channel: row.src,
      ts,
      at,
      venue: 'dm',
      via: 'mention',
      directRequest: true,
      author: card?.author ?? row.author,
      authorSlackId: card?.authorSlackId ?? row.author,
      text: card?.text ?? row.text80,
      links: card?.links ?? [],
      files: card?.files ?? [],
      permalink: card?.permalink ?? null,
      // A "Y" marks a reply without its root. Isolate each such reply in playback.
      threadTs: card ? card.threadTs : knownThread ? row.thread || null : `unknown:${ts}`
    }
    messages.push({
      seen: Math.max(first, at),
      draft,
      knownThread,
      closure:
        done !== null && done >= first && done < window.to && row.status?.startsWith('done:')
          ? row.status.slice(5)
          : null
    })
  }
  return { messages, answers, duplicate, invalid, excluded }
}
