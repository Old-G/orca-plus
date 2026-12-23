// Custom build (hq-plus-work-view, owner 06.11): HQ+'s «Work» view — the «By work» tree on the whole
// screen. On top, the tree's chats that wait on the owner; below, one block per lead (a chat that
// started others) with its chats in tree order; at the bottom, every chat closed or active today that is now closed.
// Built from the same tree as «By work», so its links are the recorded facts, never names.
import { hqStripRoleLabel } from '../../../../../shared/hq-chat-role'
import type { HqChatLinksResult } from '../../../../../shared/hq-chat-links'
import {
  hqClosedActiveSince,
  hqLastTouchedAt,
  type HqLiveSession
} from '../../../../../shared/hq-sessions'
import { compareHqChatPlacement, type HqChatItem } from '../hq/hq-chat-list'
import type { HqPlusTreeRow } from './hq-plus-chat-tree'

export type HqPlusWorkRun = {
  key: string
  /** The chat on view that started the rest; null when the lead is closed (or in another room). */
  lead: HqChatItem | null
  /** That lead's session, for its name, when it is not on view; null when `lead` is set. */
  leadSession: string | null
  /**
   * C3: the open chat that heads this block — `lead`, or, when a closed chat started the work (a lead
   * handed over by launching its successor), the open top chat with chats under it. Null: no open head.
   */
  hub: HqChatItem | null
  /** The lead's row first when it is open, then its chats in tree order. */
  rows: HqPlusTreeRow[]
  counts: { chats: number; projects: number; working: number; needsYou: number }
}

export type HqPlusWorkModel = {
  /** The tree's chats that wait on the owner, in the blocks' order. */
  needsYou: HqChatItem[]
  runs: HqPlusWorkRun[]
  /**
   * T21 (owner 23.12): every closed chat that spoke or was closed since `since`, linked or not, once,
   * the last touched first.
   */
  closedActiveToday: HqLiveSession[]
  /**
   * T5f (board only): chats on view that are in no lead's block — no workers, started by no one. The tree
   * leaves them to their project; the board lists them in one «No lead» group so every open chat shows.
   */
  loose?: HqPlusTreeRow[]
}

/** The heading of `closedActiveToday`: it says what the list filters on (codex review 07.11). */
export const HQ_PLUS_WORK_CLOSED_HEADING = 'Closed · active today · {{count}}'

/** A lead card's key is its session, open or closed, so closing the lead never re-keys its card. */
const leadKeyOf = (sessionId: string): string => `lead:${sessionId}`

const sessionOf = (item: HqChatItem): string =>
  item.kind === 'chat' ? item.tab.entityId : item.key

/**
 * T5: keep the cards where they were. Cards seen before hold their old slots in their old order; a new
 * card takes the slot the natural order gave it. Closing chats changes who heads a card, never its place.
 */
export function hqPlusStableRunOrder<T extends { key: string }>(
  runs: readonly T[],
  previous: readonly string[]
): T[] {
  const rank = new Map(previous.map((key, index) => [key, index]))
  const known = runs
    .filter((run) => rank.has(run.key))
    .sort((a, b) => (rank.get(a.key) ?? 0) - (rank.get(b.key) ?? 0))
  let next = 0
  return runs.map((run) => (rank.has(run.key) ? known[next++] : run))
}

function countsOf(rows: readonly HqPlusTreeRow[]): HqPlusWorkRun['counts'] {
  return {
    chats: rows.length,
    projects: new Set(rows.map((row) => row.item.repoId)).size,
    working: rows.filter((row) => row.item.group === 'working').length,
    needsYou: rows.filter((row) => row.item.group === 'needs').length
  }
}

export function hqPlusWorkView({
  tree,
  links,
  sessions,
  since,
  chats,
  open = chats,
  order
}: {
  /** `hqPlusChatTree` of the chats on view. */
  tree: readonly HqPlusTreeRow[]
  links: HqChatLinksResult | null
  /** The dispatcher's sessions, closed ones included; only those for the closed list. */
  sessions: readonly HqLiveSession[]
  since: number
  /** T5: the chats on view; one that started others keeps its LEAD card after its workers close. */
  chats?: readonly HqChatItem[]
  /** T21: every open chat, whatever its room; the sessions are read apart and may lag behind the tabs. */
  open?: readonly HqChatItem[]
  /** T5: the cards' keys as last shown; the cards keep that order. */
  order?: readonly string[]
}): HqPlusWorkModel {
  // Why: a lead's handoff chain is one card; its key is the chain's first chat, as the tree names it.
  const previous = new Map(
    (links?.continues ?? []).map((step) => [step.sessionId, step.fromSessionId])
  )
  const lineOf = (sessionId: string): string => {
    let current = sessionId
    const seen = new Set([current])
    for (let hop = 0; hop < 64; hop += 1) {
      const from = previous.get(current)
      if (!from || seen.has(from)) {
        break
      }
      seen.add(from)
      current = from
    }
    return current
  }
  const runs: HqPlusWorkRun[] = []
  // Why: chats a closed lead started hang from no chat on view; they gather under that lead's name.
  const closedRuns = new Map<string, HqPlusWorkRun>()
  let current: HqPlusWorkRun | null = null
  for (const row of tree) {
    if (row.depth > 0 || row.earlier) {
      current?.rows.push(row)
      continue
    }
    // Why startedBy first: a chat a closed lead started stays in that lead's block even when it started
    // chats of its own, so one recorded tree is one block (codex review 07.11).
    if (!row.startedBy) {
      current = {
        key: leadKeyOf(lineOf(sessionOf(row.item))),
        lead: row.item,
        leadSession: null,
        hub: row.item,
        rows: [row],
        counts: countsOf([])
      }
      runs.push(current)
      continue
    }
    const known = closedRuns.get(row.startedBy)
    if (known) {
      current = known
    } else {
      current = {
        key: leadKeyOf(row.startedBy),
        lead: null,
        leadSession: row.startedBy,
        hub: null,
        rows: [],
        counts: countsOf([])
      }
      closedRuns.set(row.startedBy, current)
      runs.push(current)
    }
    current.rows.push(row)
  }
  // T5: an open chat that started others is a lead even when every worker is closed — the tree drops it
  // (nothing hangs from it), so its card stays here on its own until the lead is closed too.
  const listed = new Set(runs.flatMap((run) => run.rows.map((row) => row.item.key)))
  const startedSome = new Set(
    (links?.links ?? [])
      .filter(
        (link) => link.via === 'launch' && lineOf(link.sessionId) !== lineOf(link.parentSessionId)
      )
      .map((link) => lineOf(link.parentSessionId))
  )
  // Why by key (Codex 02.12): two open chats of one handoff chain are one card, headed by the newest open one
  // — the one furthest from the chain's first chat (a later chat may be closed).
  const hopsOf = (sessionId: string): number => {
    let hops = 0
    for (let at = previous.get(sessionId); at && hops < 64; at = previous.get(at)) {
      hops += 1
    }
    return hops
  }
  const byKey = new Map(runs.map((run) => [run.key, run]))
  for (const item of chats ?? []) {
    if (item.kind === 'chat' && !listed.has(item.key) && startedSome.has(lineOf(sessionOf(item)))) {
      const key = leadKeyOf(lineOf(sessionOf(item)))
      const row = { item, depth: 0, children: 0, earlier: false, startedBy: null }
      const known = byKey.get(key)
      if (!known) {
        const run = {
          key,
          lead: item,
          leadSession: null,
          hub: item,
          rows: [row],
          counts: countsOf([])
        }
        byKey.set(key, run)
        runs.push(run)
      } else if (known.lead && hopsOf(sessionOf(item)) > hopsOf(sessionOf(known.lead))) {
        known.rows.unshift(row)
        known.lead = item
        known.hub = item
      } else {
        known.rows.push(row)
      }
    }
  }
  for (const run of runs) {
    run.counts = countsOf(run.rows)
    if (!run.lead) {
      // Why most chats under it: a closed lead's block may hold several open sub-leads; the biggest team
      // is the hub, the first in tree order on a tie.
      let best: HqPlusTreeRow | null = null
      for (const row of run.rows) {
        if (row.depth === 0 && !row.earlier && row.children > (best?.children ?? 0)) {
          best = row
        }
      }
      run.hub = best?.item ?? null
    }
  }
  const openIds = new Set(
    [...runs.flatMap((run) => run.rows.map((row) => row.item)), ...(open ?? [])].flatMap((item) =>
      item.kind === 'chat' ? [item.tab.entityId] : []
    )
  )
  const ordered = order ? hqPlusStableRunOrder(runs, order) : runs
  return {
    needsYou: ordered.flatMap((run) =>
      run.rows.filter((row) => row.item.group === 'needs').map((row) => row.item)
    ),
    runs: ordered,
    closedActiveToday: [
      ...new Map(
        sessions
          .filter(
            (session) => hqClosedActiveSince(session, since) && !openIds.has(session.sessionId)
          )
          .map((session) => [session.sessionId, session])
      ).values()
    ].sort((a, b) => hqLastTouchedAt(b) - hqLastTouchedAt(a))
  }
}

/** T5f (board): the chats on view that no run lists, newest first — each open chat shows exactly once. */
export function hqPlusLooseRows(
  model: Pick<HqPlusWorkModel, 'runs'>,
  chats: readonly HqChatItem[]
): HqPlusTreeRow[] {
  const listed = new Set(model.runs.flatMap((run) => run.rows.map((row) => row.item.key)))
  return chats
    .filter((item) => !listed.has(item.key))
    .sort(compareHqChatPlacement)
    .map((item) => ({ item, depth: 0, children: 0, earlier: false, startedBy: null }))
}

/** The first line of a reply, without its markdown marks; null when it has no words. */
export function hqPlusFirstLine(text: string | null | undefined): string | null {
  for (const raw of (text ?? '').split('\n')) {
    const line = raw
      .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s*|\d+[.)]\s+)/, '')
      .replace(/\*\*|__|`/g, '')
      .trim()
    if (line) {
      return line
    }
  }
  return null
}

/** The merge request a reply names — `!41`, a GitLab `merge_requests/41` or a GitHub `pull/41` link. */
export function hqPlusMrOf(text: string | null | undefined): string | null {
  if (!text) {
    return null
  }
  const link = /\/merge_requests\/(\d+)|\/pull\/(\d+)/.exec(text)
  if (link) {
    return link[1] ? `!${link[1]}` : `#${link[2]}`
  }
  const bang = /(?:^|[\s(«"'[])!(\d+)\b/.exec(text)
  return bang ? `!${bang[1]}` : null
}

/** Generated tab labels may flatten the launch brief into its first line. */
export function hqPlusWorkTopic(title: string): string {
  const first = hqStripRoleLabel(
    (hqPlusFirstLine(title) ?? '').replace(/^(?:\[Image #\d+\]\s*)+/i, '')
  )
    .trim()
    .replace(/^T\d+[a-z\d]*\s*[·:|]\s*/i, '')
  const topic = first.split(
    /(?:[.!?]\s+|\s+(?=(?:От лида|From the lead|Продолжи по|Continue from|\p{Lu}\p{Ll}+ прямо поручил)(?:\s|$)))/u,
    1
  )[0]
  return topic.trim() || first || title
}
