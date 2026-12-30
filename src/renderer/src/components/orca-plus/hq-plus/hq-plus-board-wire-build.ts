// Custom build (board-on-phone, owner 22.12): one room's Board as plain data for the phone — the Mac's own
// sections, run counts and row text, cut to what the wire holds.
import type { LeadSummary } from '../../../../../shared/agent-session/requests/lead-summary-pin'
import type { HqBoardProject, HqBoardRoom, HqBoardRow } from '../../../../../shared/hq-board-wire'
import type { HqChatItem } from '../hq/hq-chat-list'
import type { HqPlusWorkActions } from './HqPlusWork'
import type { HqPlusBoardReaders } from './hq-plus-board-model'
import { boardSections, hqPlusRunNames, type BoardProject } from './hq-plus-board-projects'
import { hqPlusChatState } from './hq-plus-chat-state'
import type { HqPlusTreeRow } from './hq-plus-chat-tree'
import { boardUrgency, hqPlusRowFolds, hqPlusRowName, hqPlusRowText } from './hq-plus-row-text'
import type { HqPlusWorkModel } from './hq-plus-work-view'
import { hqPlusLooseCount, hqPlusRunCount } from './hq-plus-work-text'

const cut = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text
const cutOrNull = (text: string | null | undefined, max: number): string | null =>
  text ? cut(text, max) : null

export type HqPlusBoardChatReads = {
  titleOf: (item: HqChatItem) => string
  /** The chat's whole newest answer; null while unread. */
  replyOf: (item: HqChatItem) => string | null
  summaryOf: (item: HqChatItem) => LeadSummary | undefined
  /** Extra names the owner is called by, from the notification settings. */
  ownerNames?: readonly string[]
}

export function hqPlusBoardWireRoom({
  room,
  model,
  projects,
  readers,
  reads,
  now
}: {
  room: string | null
  model: HqPlusWorkModel
  projects: readonly BoardProject[]
  readers: HqPlusBoardReaders
  reads: HqPlusBoardChatReads
  now: number
}): HqBoardRoom {
  const actions: HqPlusWorkActions = {
    ...readers,
    now,
    picked: null,
    onOpen: () => undefined,
    onOpenClosed: () => undefined,
    colorOfProject: () => null
  }
  const rowOf = (
    row: HqPlusTreeRow,
    { lead, foldable }: { lead: boolean; foldable: boolean }
  ): HqBoardRow => {
    const { item, depth, children } = row
    const reply = reads.replyOf(item)
    const leadSummary = lead ? reads.summaryOf(item) : undefined
    const state = hqPlusChatState(item, now, reply, reads.ownerNames)
    const { chip, under, ask, last, mr, urgency } = hqPlusRowText({
      item,
      lead,
      reply,
      state,
      leadSummary,
      actions
    })
    const tile = actions.tileOf(item)
    return {
      key: item.key,
      lead,
      depth,
      name: cut(hqPlusRowName(item, reads.titleOf(item), actions), 300),
      project: cut(actions.slugOf(item), 200),
      letters: tile.letters,
      color: tile.color,
      status: statusOf(chip),
      last: cut(last, 400),
      summary: cutOrNull(under.summary, 1200),
      newer: under.newer ? { at: under.newer.at, text: cut(under.newer.text, 400) } : null,
      // An id cannot be cut, and one over the wire's length would cost the phone its whole board.
      ...(leadSummary && leadSummary.itemId.length <= 400
        ? { summaryItemId: leadSummary.itemId }
        : {}),
      wait: under.wait
        ? { who: cutOrNull(under.wait.who, 200), text: cut(under.wait.text, 400) }
        : null,
      ask: cutOrNull(ask, 400),
      mr: cutOrNull(mr, 60),
      children,
      you: item.group === 'needs',
      live: state.live,
      ...(urgency ? { urgent: urgency } : {}),
      // By the whole answer, which the fold rule does not read: a blocked or waiting chat stays in sight.
      foldable: foldable && !urgency && !state.waitingFor && !state.asksOwner,
      placedAt: item.placedAt,
      at: item.sortAt || 0
    }
  }
  const projectOf = ({ repoId, slug, name, runs, folded }: BoardProject): HqBoardProject => ({
    key: repoId,
    slug: cut(slug, 200),
    name: cut(name, 200),
    ...(folded ? { folded: folded.map((part) => cut(part, 200)) } : {}),
    runs: runs.map((run) => {
      const head = run.hub ?? run.rows[0]?.item
      return {
        key: run.key,
        title: cut((head && actions.leadLabelOf?.(head)) || '', 300),
        count: hqPlusRunCount(run),
        names: [...new Set(hqPlusRunNames(run, actions).map((name) => cut(name, 300)))],
        rows: run.rows.map((row) =>
          rowOf(row, { lead: run.hub === row.item, foldable: hqPlusRowFolds(run, row, actions) })
        )
      }
    })
  })
  const loose = model.loose ?? []
  const { active, other } = boardSections(projects, '', actions, (item) => !!boardUrgency(item))
  return {
    room,
    active: active.map(projectOf),
    other: other.map(projectOf),
    loose: loose.map((row) => rowOf(row, { lead: false, foldable: false })),
    looseCount: cut(hqPlusLooseCount(loose, actions), 60)
  }
}

const statusOf = (chip: { label: string; tone: string } | null): HqBoardRow['status'] =>
  chip && { label: cut(chip.label, 60), tone: chip.tone }
