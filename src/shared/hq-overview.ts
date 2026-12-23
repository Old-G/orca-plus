// Custom build (headquarters): one status model for the desktop and phone overview.
import { nextStep, ownerNeed, type HeadquartersCard } from './hq-headquarters'

export const OVERVIEW_STATUSES = [
  'needs',
  'stopped',
  'waiting',
  'going',
  'unled',
  'reminder',
  'quiet'
] as const
export type OverviewStatus = (typeof OVERVIEW_STATUSES)[number]
export type OverviewFilter = 'all' | OverviewStatus
export const OVERVIEW_FILTERS: readonly OverviewFilter[] = ['all', ...OVERVIEW_STATUSES]

/** English defaults; the desktop passes them through its translator. */
export const OVERVIEW_LABELS: Record<OverviewFilter, string> = {
  all: 'All',
  needs: 'Needs you',
  stopped: 'Chat ended',
  waiting: 'Waiting',
  going: 'In progress',
  unled: 'No lead',
  reminder: 'Reminder',
  quiet: 'Quiet'
}

/** Each work sits in exactly one status, so the filter counts add up to All. */
export function overviewStatus(card: HeadquartersCard): OverviewStatus {
  const need = ownerNeed(card)
  if (need === 'now') {
    return 'needs'
  }
  if (card.stopped) {
    return 'stopped'
  }
  if (need) {
    return card.review ? 'unled' : 'reminder'
  }
  if (card.questions.some((q) => q.open) || card.state === 'waiting') {
    return 'waiting'
  }
  if (card.review) {
    return 'unled'
  }
  if (card.state !== 'going' || card.result?.phase === 'reported') {
    return 'quiet'
  }
  // Why not «Chat ended»: that one goes out once looked at, this lasts until the plan gets a lead.
  return card.plan && card.closed && !card.chatOpen ? 'unled' : 'going'
}

export type OverviewCounts = Record<OverviewFilter, number>

export function overviewCounts(cards: readonly HeadquartersCard[]): OverviewCounts {
  const counts: OverviewCounts = {
    all: cards.length,
    needs: 0,
    stopped: 0,
    waiting: 0,
    going: 0,
    unled: 0,
    reminder: 0,
    quiet: 0
  }
  for (const card of cards) {
    counts[overviewStatus(card)] += 1
  }
  return counts
}

export function overviewFilter(cards: readonly HeadquartersCard[], filter: OverviewFilter) {
  return filter === 'all' ? [...cards] : cards.filter((card) => overviewStatus(card) === filter)
}

function compare(a: HeadquartersCard, b: HeadquartersCard) {
  return (
    OVERVIEW_STATUSES.indexOf(overviewStatus(a)) - OVERVIEW_STATUSES.indexOf(overviewStatus(b)) ||
    b.at - a.at ||
    a.workId.localeCompare(b.workId)
  )
}

export function overviewWaitingOn(card: HeadquartersCard): string | null {
  return card.questions.find((q) => q.open && !q.pending)?.waitingOn || null
}

/** The one current line under a work's title; empty when it would repeat the title. */
export function overviewLine(card: HeadquartersCard, title: string): string {
  const status = overviewStatus(card)
  const line =
    status === 'waiting'
      ? card.questions.find((q) => q.open && !q.pending)?.title || card.next
      : status === 'unled'
        ? card.next || card.goal
        : nextStep(card)
  return line && line !== title && line !== card.title ? line : ''
}

export type OverviewAskReason = 'decision' | 'answer' | 'changed' | 'chat'
export type OverviewAsk = {
  card: HeadquartersCard
  text: string
  reason: OverviewAskReason
  person: string | null
  at: number
}

function ask(card: HeadquartersCard): OverviewAsk {
  const decision = card.decisions[0]
  const question = card.questions.find((q) => q.pending)
  // A chat that only waits for a reply has no question text of its own: its topic is the ask.
  const fromChat = decision?.source === 'Chat'
  if (decision && !fromChat) {
    return { card, text: decision.title, reason: 'decision', person: null, at: card.at }
  }
  if (question) {
    return {
      card,
      text: question.title,
      reason: 'answer',
      person: question.waitingOn || question.asker || null,
      at: question.observedAt ?? card.at
    }
  }
  const reason = fromChat ? 'chat' : 'changed'
  return { card, text: card.title, reason, person: null, at: card.at }
}

/** Up to `limit` newest distinct asks; `total` is every work that needs the owner. */
export function overviewAsks(cards: readonly HeadquartersCard[], limit = 3) {
  const needs = cards.filter((card) => overviewStatus(card) === 'needs')
  const seen = new Set<string>()
  const asks = needs
    .map(ask)
    .sort((a, b) => b.at - a.at || a.card.workId.localeCompare(b.card.workId))
    .filter((item) => {
      const key = JSON.stringify([askKey(item.card), item.text.trim().toLowerCase()])
      return seen.has(key) ? false : !!seen.add(key)
    })
  return { asks: asks.slice(0, limit), total: needs.length }
}

/** Identical asks are folded per room and repo, as before projects were merged on screen. */
function askKey(card: HeadquartersCard) {
  return JSON.stringify([card.room, card.project?.toLowerCase(), card.projectLabel])
}

/** The host's one-per-project key when it sent one; the older room + project + label otherwise. */
function groupKey(card: HeadquartersCard) {
  return (
    card.projectKey ?? JSON.stringify([card.room, card.project?.toLowerCase(), card.projectLabel])
  )
}

/** Internal buckets such as `_all` or `_unassigned` never reach the screen. */
function readable(value: string | null | undefined): string {
  const text = value?.trim() ?? ''
  return text.startsWith('_') ? '' : text
}

export function overviewProjectName(card: HeadquartersCard): string {
  return readable(card.projectLabel) || readable(card.project)
}

function area(room: string | null): string {
  const text = readable(room).replace(/[-_]+/g, ' ')
  return text ? text[0].toUpperCase() + text.slice(1) : ''
}

export function overviewInitials(name: string): string {
  const words = name.split(/[\s\-_./]+/).filter(Boolean)
  const letters =
    words.length > 1
      ? [Array.from(words[0])[0], Array.from(words[1])[0]]
      : Array.from(words[0] ?? '?').slice(0, 2)
  return letters.join('').toUpperCase()
}

/** A stable palette slot: the same project keeps its colour across sessions and platforms. */
export function overviewHue(seed: string, slots: number): number {
  let hash = 0
  for (const char of seed) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0
  }
  return hash % slots
}

export type OverviewProject = {
  key: string
  name: string
  area: string
  rows: HeadquartersCard[]
  counts: OverviewCounts
  at: number
}

export function overviewProjects(
  cards: readonly HeadquartersCard[],
  byName = false
): OverviewProject[] {
  const groups = new Map<string, HeadquartersCard[]>()
  for (const card of cards) {
    const key = groupKey(card)
    groups.set(key, [...(groups.get(key) ?? []), card])
  }
  const rooms = new Set(cards.map((card) => card.room)).size
  const names = new Map<string, number>()
  for (const rows of groups.values()) {
    const name = overviewProjectName(rows[0]).toLowerCase()
    names.set(name, (names.get(name) ?? 0) + 1)
  }
  const projects = Array.from(groups, ([key, rows]) => {
    const first = rows[0]
    const name = overviewProjectName(first)
    const twin = (names.get(name.toLowerCase()) ?? 0) > 1
    const keyed = first.projectKey !== undefined
    const places = new Set(rows.map((card) => readable(card.room)).filter(Boolean))
    const place = keyed ? (places.size === 1 ? area([...places][0]) : '') : area(first.room)
    const slug = readable(first.project)
    return {
      key,
      name,
      // Same-named projects are told apart by their area, or by their id inside one area.
      area: rooms > 1 ? place : twin && slug.toLowerCase() !== name.toLowerCase() ? slug : '',
      rows: rows.sort(compare),
      counts: overviewCounts(rows),
      at: Math.max(...rows.map((card) => card.at))
    }
  })
  return byName
    ? projects.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key))
    : projects.sort((a, b) => compare(a.rows[0], b.rows[0]))
}

/** Compact age: `now`, `5m`, `3h`, `2d`, then a short date. */
export function overviewAge(at: number, now: number, locale?: string): string {
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) {
    return 'now'
  }
  if (minutes < 60) {
    return `${minutes}m`
  }
  if (minutes < 60 * 24) {
    return `${Math.floor(minutes / 60)}h`
  }
  if (minutes < 60 * 24 * 7) {
    return `${Math.floor(minutes / (60 * 24))}d`
  }
  return new Date(at).toLocaleDateString(locale, { month: 'short', day: 'numeric' })
}

/** A plan's progress, only when its denominator is real. */
export function overviewProgress(
  card: HeadquartersCard
): { finished: number; total: number } | null {
  return card.total > 0 && card.finished >= 0 && card.finished <= card.total
    ? { finished: card.finished, total: card.total }
    : null
}
