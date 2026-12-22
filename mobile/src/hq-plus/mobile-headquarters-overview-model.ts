// Custom build (headquarters): what the phone overview lists — one flat run of project rows with
// their works under the open ones, on the status model the desktop uses.
import {
  readHeadquarters,
  worksFor,
  type HeadquartersCard
} from '../../../src/shared/hq-headquarters'
import type { HeadquartersSection } from '../../../src/shared/hq-headquarters'
import {
  OVERVIEW_STATUSES,
  overviewAsks,
  overviewCounts,
  overviewFilter,
  overviewProjects,
  type OverviewAsk,
  type OverviewCounts,
  type OverviewFilter,
  type OverviewProject
} from '../../../src/shared/hq-overview'

// Keep addresses and the exact source on the work screen, outside the compact overview.
export function overviewExcerpt(value: string | null | undefined) {
  return (value ?? '')
    .replace(/^Someone waits on the owner:\s*/i, '')
    .replace(/(?:https?|file|orca):\/\/\S+/giu, '')
    .replace(/(?:^|\s)(?:[^\s:]+::)?(?:\/(?:[^\s/]+\/)+|[A-Za-z]:\\)\S+/gu, ' ')
    .replace(/(?:^|\s)_(?:all|unassigned)(?=\s|$)/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

export type PhoneAsk = OverviewAsk & { area: string }

export function linkedOverviewWork(snapshot: unknown, room: string | null, workId: string) {
  const previous = readHeadquarters(snapshot)
  if (!previous || previous.room !== null) {
    return null
  }
  const linked = previous.cards.find(
    (card) => card.workId === workId && (!room || card.room === room)
  )
  return linked?.workId ?? null
}

export function initialOverviewProjects(cards: HeadquartersCard[], workId: string | null) {
  const project =
    workId && overviewProjects(cards).find((item) => item.rows.some((row) => row.workId === workId))
  return new Set(project ? [project.key] : [])
}

export type OverviewPhoneRow =
  | { kind: 'project'; key: string; project: OverviewProject; open: boolean }
  | { kind: 'work'; key: string; card: HeadquartersCard; last: boolean }

export type OverviewPhoneView = {
  /** Every work of the room, before the section and the search. */
  total: number
  /** Works the section and the search leave; the filter counts come from these. */
  matched: number
  counts: OverviewCounts
  filters: OverviewFilter[]
  asks: PhoneAsk[]
  asksTotal: number
  rows: OverviewPhoneRow[]
}

export function overviewPhoneView(
  cards: HeadquartersCard[],
  section: HeadquartersSection,
  search: string,
  filter: OverviewFilter,
  expanded: ReadonlySet<string>
): OverviewPhoneView {
  const matched = worksFor(cards, section, search)
  const counts = overviewCounts(matched)
  const projects = overviewProjects(overviewFilter(matched, filter), section === 'Projects')
  const { asks, total } =
    section === 'Feed' && filter === 'all' ? overviewAsks(matched) : { asks: [], total: 0 }
  return {
    total: cards.length,
    matched: matched.length,
    counts,
    // «Chat ended», «No lead», «Reminder» and «Quiet» show only when there is such work, or while one is the chosen filter.
    filters: [
      'all',
      ...OVERVIEW_STATUSES.filter(
        (status) =>
          !['stopped', 'unled', 'reminder', 'quiet'].includes(status) ||
          counts[status] > 0 ||
          status === filter
      )
    ],
    asks: asks.map((ask) => ({
      ...ask,
      area: projects.find((item) => item.rows.includes(ask.card))?.area ?? ''
    })),
    asksTotal: total,
    rows: projects.flatMap((project): OverviewPhoneRow[] => {
      // One project needs no fold: its works are the whole list.
      const open = projects.length === 1 || expanded.has(project.key)
      return [
        { kind: 'project', key: project.key, project, open },
        ...(open
          ? project.rows.map((card, index): OverviewPhoneRow => ({
              kind: 'work',
              key: JSON.stringify([project.key, card.workId]),
              card,
              last: index === project.rows.length - 1
            }))
          : [])
      ]
    })
  }
}

export function overviewPhoneProjectKey(
  rows: readonly OverviewPhoneRow[],
  workId: string
): string | null {
  const row = rows.find(
    (entry) => entry.kind === 'project' && entry.project.rows.some((card) => card.workId === workId)
  )
  return row?.key ?? null
}
