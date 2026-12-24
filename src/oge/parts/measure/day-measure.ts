import type { OgeTx } from '../../store/oge-tx'
import type { Replayed } from '../shadow/orca-flow'
import { ogeLanded } from '../shadow/verdict'

/** Why a request is lost: no card came up, it lies under another theme, or it follows others unrecognised. */
export type LostBy = 'silent' | 'heading' | 'unmarked'

export type Measured = Replayed & {
  lost: LostBy | null
  /** Under another theme, and not counted as lost already. */
  mixed: boolean
  folded: boolean
  found: boolean
  wrongChat: boolean
}

/** `talks` is the base the replay filled, `known` OGE's own base in the frozen copy: who works with whom. */
export function measureDay(talks: OgeTx, known: OgeTx, replayed: readonly Replayed[]): Measured[] {
  const first = new Map<string, Replayed>()
  const byTime = replayed
    .filter(({ spoke }) => spoke !== null)
    .sort((a, b) => Number(a.spoke!.ts) - Number(b.spoke!.ts))
  for (const one of byTime) {
    if (!first.has(one.spoke!.talk)) {
      first.set(one.spoke!.talk, one)
    }
  }
  // Why the talk itself: its first line may be one nobody labelled.
  const opens = ({ spoke }: Replayed): boolean =>
    spoke !== null &&
    talks.all('SELECT ts FROM talks_line WHERE talk_id = ? ORDER BY at, ts LIMIT 1', spoke.talk)[0]
      ?.ts === spoke.ts
  return replayed.map((one) => {
    const { row, spoke, address } = one
    const head = spoke ? first.get(spoke.talk)! : one
    const astray = head.row.theme !== row.theme
    const unmarked = row.label === 'REQUEST' && one.kind !== 'ask' && !opens(one)
    const lost = !row.request
      ? null
      : !one.raisedAtOnce
        ? 'silent'
        : astray
          ? 'heading'
          : unmarked
            ? 'unmarked'
            : null
    const landed = ogeLanded(known, address, row.right)
    return {
      ...one,
      lost,
      mixed: astray && lost === null,
      folded: row.need === 'repeat' && head !== one && !astray,
      found: row.right !== '' && (landed === 'right' || landed === 'team'),
      wrongChat: landed === 'other' && (row.noChat || row.right !== '')
    }
  })
}

export function dayLine(name: string, rows: readonly Measured[]): string {
  const count = (test: (one: Measured) => boolean): number => rows.filter(test).length
  const chats = rows.filter(({ row }) => row.need === 'live-chat')
  const noise = rows.filter(({ row }) => row.need === 'noise')
  return [
    `DAY set=${name} rows=${rows.length}`,
    `lost=${count(({ lost }) => lost !== null)} mixed=${count(({ mixed }) => mixed)}`,
    `folded=${count(({ folded }) => folded)}/${count(({ row }) => row.need === 'repeat')}`,
    `quiet=${noise.filter(({ raisedAtOnce }) => !raisedAtOnce).length}/${noise.length}`,
    `found=${count(({ found }) => found)}/${count(({ row }) => row.right !== '')}`,
    `false=${count(({ wrongChat }) => wrongChat)}`,
    // As g9 counts it: a repeat is not one more chat to find.
    `chats=${chats.filter(({ found }) => found).length}/${chats.length}`
  ].join(' ')
}

/** Which rows stand behind the numbers: number and key, never a word of a message. */
export function dayRows(name: string, rows: readonly Measured[]) {
  const list = (test: (one: Measured) => boolean) =>
    rows.filter(test).map(({ row, lost }) => ({
      n: row.name,
      key: `${row.channel}:${row.ts}`,
      ...(lost && { why: lost })
    }))
  return {
    set: name,
    lost: list(({ lost }) => lost !== null),
    mixed: list(({ mixed }) => mixed),
    false: list(({ wrongChat }) => wrongChat),
    unread: list(({ card, address }) => !card || !address)
  }
}
