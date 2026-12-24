import type { OgeTx } from '../../store/oge-tx'
import type { Need } from './labelled'
import type { Replayed } from './orca-flow'
import { agreesWithOwner, ogeLanded, openedNew, orcaLanded, type Landed } from './verdict'

/** One labelled message: what Orca+ did, what OGE would do, what the owner chose. */
export type Compared = Replayed & {
  /** A repeat that OGE put on the card of an earlier labelled message. */
  folded: boolean
  orcaLanded: Landed
  ogeLanded: Landed
  ownerNew: boolean
  orcaAgrees: ReturnType<typeof agreesWithOwner>
  ogeAgrees: ReturnType<typeof agreesWithOwner>
}

/** `tx` is OGE's own base in the frozen copy: one yardstick for all three, with what was known that day. */
export function compareAll(tx: OgeTx, replayed: readonly Replayed[]): Compared[] {
  const first = new Map<string, Replayed>()
  for (const one of [...replayed].sort((a, b) => Number(a.row.ts) - Number(b.row.ts))) {
    if (one.talk && !first.has(one.talk)) {
      first.set(one.talk, one)
    }
  }
  return replayed.map((one) => {
    const { row, orca, address, talk } = one
    const said = orca.said === 'new' ? null : orca.said
    return {
      ...one,
      folded: row.need === 'repeat' && talk !== null && first.get(talk) !== one,
      orcaLanded: orcaLanded(tx, orca, row.right),
      ogeLanded: ogeLanded(tx, address, row.right),
      ownerNew: openedNew(tx, orca),
      orcaAgrees: orca.said === null ? null : agreesWithOwner(tx, said, orca),
      ogeAgrees: agreesWithOwner(tx, address?.chat ?? null, orca)
    }
  })
}

const names = (list: readonly Compared[]): string =>
  list.map(({ row }) => row.name).join(' ') || '-'

/** Talks that hold messages of more than one topic, by the labels. */
function mixedTalks(rows: readonly Compared[]): Compared[][] {
  const talks = Map.groupBy(
    rows.filter(({ talk }) => talk !== null),
    ({ talk }) => talk!
  )
  return [...talks.values()].filter(
    (list) => new Set(list.map(({ row }) => row.head.topic)).size > 1
  )
}

const tally = (list: readonly Compared[], side: 'orcaLanded' | 'ogeLanded'): string =>
  (['right', 'team', 'other', 'new', 'nobody', 'undecided'] as const)
    .map((landed) => [landed, list.filter((one) => one[side] === landed).length] as const)
    .filter(([, n]) => n > 0)
    .map(([landed, n]) => `${landed}=${n}`)
    .join(' ') || '-'

export function countsOf(rows: readonly Compared[]) {
  const of = (need: Need): Compared[] => rows.filter(({ row }) => row.need === need)
  const requests = rows.filter(({ row }) => row.request)
  return {
    rows: rows.length,
    repeats: of('repeat').length,
    folded: rows.filter(({ folded }) => folded).length,
    mixed: mixedTalks(rows).length,
    requests: requests.length,
    lost: requests.filter(({ raised }) => !raised),
    ownQuiet: requests.filter(({ ownRaised }) => !ownRaised),
    cut: rows.filter(({ cut }) => cut),
    unread: rows.filter(({ card, address }) => !card || !address),
    live: of('live-chat'),
    fresh: of('new-chat'),
    noise: of('noise'),
    chosen: rows.filter(({ orca }) => orca.owner !== null)
  }
}

/** The numbers of one set, always with the size of the sample and never as a share. */
export function reportSet(title: string, rows: readonly Compared[]): string[] {
  const all = countsOf(rows)
  const agreed = (list: readonly Compared[], side: 'orcaAgrees' | 'ogeAgrees'): string =>
    `same=${list.filter((one) => one[side] === 'same').length} team=${list.filter((one) => one[side] === 'team').length}`
  const decided = (list: readonly Compared[]): number =>
    list.filter(({ orca }) => orca.said !== null).length
  const unrecorded = rows.length - all.chosen.length
  const opened = all.chosen.filter(({ ownerNew }) => ownerNew)
  const picked = all.chosen.filter(({ ownerNew }) => !ownerNew)
  const places = [...Map.groupBy(all.live, ({ row }) => row.place)].map(
    ([place, list]) =>
      `${place} orca ${list.filter((one) => one.orcaLanded === 'right').length} oge ${list.filter((one) => one.ogeLanded === 'right').length} of ${list.length}`
  )
  const wrong = all.live.filter(
    (one) => one.ogeLanded === 'other' && one.address?.trust === 'exact'
  )
  return [
    `${title} rows=${all.rows} folded=${all.folded}/${all.repeats} mixed=${all.mixed} lost=${all.lost.length}/${all.requests} cut=${all.cut.length} unread=${all.unread.length}`,
    `  live chat needed, of ${all.live.length}: ORCA ${tally(all.live, 'orcaLanded')} | OGE ${tally(all.live, 'ogeLanded')}`,
    `  by place: ${places.join('; ') || '-'}`,
    `  new chat needed, of ${all.fresh.length}: ORCA ${tally(all.fresh, 'orcaLanded')} | OGE ${tally(all.fresh, 'ogeLanded')}`,
    `  noise, of ${all.noise.length}: OGE quiet=${all.noise.filter(({ raised }) => !raised).length}`,
    `  owner picked a chat, of ${picked.length}: ORCA ${agreed(picked, 'orcaAgrees')} of ${decided(picked)} | OGE ${agreed(picked, 'ogeAgrees')}`,
    `  owner opened a new one, of ${opened.length}: ORCA ${agreed(opened, 'orcaAgrees')} of ${decided(opened)} | OGE ${agreed(opened, 'ogeAgrees')}`,
    `  no record of the owner's choice: ${unrecorded} of ${all.rows}, counted for nobody`,
    `  LOST ${names(all.lost)} QUIET-WORDS ${names(all.ownQuiet)} EXACT-WRONG ${names(wrong)}`
  ]
}
