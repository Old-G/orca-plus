import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const FILES = [
  { set: 'base', path: ['2026-12-23-router-pereborka', 'base-21.tsv'] },
  { set: 'base', path: ['2026-12-23-router-pereborka', 'base-22-23.tsv'] },
  { set: 'unseen', path: ['2026-12-24-og-backend', 'unseen.tsv'] }
] as const

export type LabelledSet = 'base' | 'unseen' | 'fresh' | 'live'

/** What the message called for, by the label a person can check: not by who got it right. */
export type Need = 'repeat' | 'live-chat' | 'new-chat' | 'noise' | 'unclear'

export type Labelled = {
  set: LabelledSet
  /** False only for the rows no earlier replay of the router had. The days of `base` set the thresholds. */
  seen: boolean
  name: string
  channel: string
  ts: string
  author: string
  place: string
  label: string
  need: Need
  request: boolean
  topic: string
  /** What the talk was about, where the judge wrote it down; else the topic of the row it repeats. */
  theme: string
  /** The label says that no chat existed for it; an unknown one is not that. */
  noChat: boolean
  /** The first characters of the id of the chat it belonged to; empty when there was none or nobody knows. */
  right: string
  /** The row that starts its series; itself when it is no repeat. */
  head: Labelled
}

function needOf(label: string, rightChat: string, work: string): Need {
  if (label === 'BURST_DUP') {
    return 'repeat'
  }
  if (label.startsWith('NOISE')) {
    return 'noise'
  }
  if (label !== 'UNCLEAR' && /^[0-9a-f]{8}/.test(rightChat)) {
    return 'live-chat'
  }
  return label !== 'UNCLEAR' && rightChat.startsWith('none') && work === 'yes'
    ? 'new-chat'
    : 'unclear'
}

/** A comment's id has a colon of its own, and its key may name the MR or the task before it. */
function messageOf(key: string): [channel: string, ts: string] {
  const comment = /(?:^|:)(gitlab|clickup):(?:.*?[:#])??((?:note|page|comment|task):.+)$/.exec(key)
  const [channel = '', ts = ''] = comment?.slice(1) ?? key.split(':').slice(-2)
  return [channel, ts]
}

export function parseLabelled(set: Labelled['set'], text: string): Labelled[] {
  const [head, ...lines] = text.trim().split('\n')
  const names = head!.split('\t')
  const rows = lines.map((line, i) => {
    const cells = line.split('\t')
    const cell = (name: string): string => cells[names.indexOf(name)] ?? ''
    const [channel, ts] = messageOf(cell('key'))
    const place = cell('place').replace(/[ /]/, '-')
    const row = {
      set,
      seen: cell('seen') !== 'no',
      name: `${cell('time').slice(0, 10)}#${i + 1}`,
      channel,
      ts,
      author: cell('author'),
      place,
      label: cell('label'),
      need: needOf(cell('label'), cell('right_chat'), cell('work')),
      request: cell('work') === 'yes',
      topic: cell('topic'),
      theme: cell('theme'),
      noChat: cell('right_chat').startsWith('none'),
      right: /^[0-9a-f]{8}[0-9a-f-]*/.exec(cell('right_chat'))?.[0] ?? ''
    } as Labelled
    row.head = row
    return { row, repeats: Number(cell('repeat_of')) || 0 }
  })
  for (const { row, repeats } of rows) {
    if (row.need !== 'repeat') {
      continue
    }
    // Why a guess: the older files say «a repeat» and not of what. The same topic first, then the nearest.
    const before = rows
      .map((one) => one.row)
      .filter(
        (one) =>
          one.need !== 'repeat' && one.channel === row.channel && Number(one.ts) < Number(row.ts)
      )
      .sort((a, b) => Number(b.ts) - Number(a.ts))
    const same = before.find((one) => one.topic === row.topic)
    row.head = rows[repeats - 1]?.row ?? same ?? before[0] ?? row
  }
  for (const { row } of rows) {
    row.theme ||= row.head.topic
  }
  return rows.map(({ row }) => row)
}

export const readLabelledSets = (runsDir: string): Labelled[] =>
  FILES.flatMap(({ set, path }) => parseLabelled(set, readFileSync(join(runsDir, ...path), 'utf8')))
