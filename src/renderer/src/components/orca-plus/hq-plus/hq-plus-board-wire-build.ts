// Custom build (board-on-phone, owner 22.12): one room's Board as plain data for the phone — the Mac's own
// sections, run counts and row text, cut to what the wire holds.
import type { LeadSummary } from '../../../../../shared/agent-session/requests/lead-summary-pin'
import type {
  HqBoardProject,
  HqBoardRoom,
  HqBoardRow,
  HqWorkRoom
} from '../../../../../shared/hq-board-wire'
import { hqLastTouchedAt } from '../../../../../shared/hq-sessions'
import type { HqChatItem } from '../hq/hq-chat-list'
import type { HqPlusWorkActions } from './HqPlusWork'
import type { HqPlusBoardReaders } from './hq-plus-board-model'
import { boardSections, hqPlusRunNames, type BoardProject } from './hq-plus-board-projects'
import { hqPlusChatState } from './hq-plus-chat-state'
import type { HqPlusTreeRow } from './hq-plus-chat-tree'
import { boardUrgency, hqPlusRowFolds, hqPlusRowName, hqPlusRowText } from './hq-plus-row-text'
import { hqPlusClosedDraftChip } from './hq-plus-draft-chip'
import type { HqPlusWorkModel } from './hq-plus-work-view'
import {
  hqPlusLooseCount,
  hqPlusNeedText,
  hqPlusRunCount,
  hqPlusRunHead,
  hqPlusRunHeading,
  hqPlusRunSummary
} from './hq-plus-work-text'

const cut = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text
const cutOrNull = (text: string | null | undefined, max: number): string | null =>
  text ? cut(text, max) : null

export type HqPlusBoardChatReads = {
  titleOf: (item: HqChatItem) => string
  /** The chat's whole newest answer; null while unread. */
  replyOf: (item: HqChatItem) => string | null
  summaryOf: (item: HqChatItem) => LeadSummary | undefined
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
    const state = hqPlusChatState(item, now, reply)
    const { chip, under, ask, last, mr, urgency } = hqPlusRowText({
      item,
      lead,
      board: true,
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
      foldable: foldable && !urgency && !state.waitingFor,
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

/** Work of the same room: the Mac's blocks, rows and closed chats, in its words. */
export function hqPlusWorkWireRoom({
  model,
  readers,
  reads,
  colorOfProject,
  draftOfSession,
  now
}: {
  model: HqPlusWorkModel
  readers: HqPlusBoardReaders
  reads: HqPlusBoardChatReads
  colorOfProject: (project: string | null) => string | null
  draftOfSession: (sessionId: string) => string | null
  now: number
}): HqWorkRoom {
  return {
    needsYou: model.needsYou.map((item) => {
      const { task, text } = hqPlusNeedText(item, reads.titleOf(item), reads.replyOf(item))
      return {
        key: item.key,
        project: cut(readers.slugOf(item), 200),
        color: readers.colorOf(item),
        task: cut(task, 300),
        text: cut(text, 400)
      }
    }),
    runs: model.runs.flatMap((run) => {
      const head = hqPlusRunHead(run)
      if (!head) {
        return []
      }
      const heading = hqPlusRunHeading(run, head, reads.titleOf(head), readers)
      return [
        {
          key: run.key,
          lead: !!run.hub,
          head: head.key,
          title: cut(heading.title, 300),
          projects: cut(heading.projects, 420),
          hint: cut(heading.hint, 600),
          count: hqPlusRunSummary(run, readers),
          rows: run.rows.map(({ item, depth, children }) => {
            const reply = reads.replyOf(item)
            const state = hqPlusChatState(item, now, reply)
            const { chip, last, mr } = hqPlusRowText({
              item,
              lead: false,
              board: false,
              reply,
              state,
              leadSummary: undefined,
              actions: readers
            })
            return {
              key: item.key,
              depth,
              children,
              name: cut(reads.titleOf(item), 300),
              project: cut(readers.slugOf(item), 200),
              color: readers.colorOf(item),
              status: statusOf(chip),
              last: cut(last, 400),
              mr: cutOrNull(mr, 60),
              you: item.group === 'needs',
              live: state.live,
              at: item.sortAt || 0
            }
          })
        }
      ]
    }),
    closed: model.closedActiveToday.map((session) => ({
      sessionId: session.sessionId,
      worktreeId: session.worktreeId ?? null,
      name: cutOrNull(session.name, 300),
      project: cutOrNull(session.project, 200),
      color: colorOfProject(session.project),
      draft: statusOf(hqPlusClosedDraftChip(draftOfSession(session.sessionId))),
      at: hqLastTouchedAt(session)
    }))
  }
}
