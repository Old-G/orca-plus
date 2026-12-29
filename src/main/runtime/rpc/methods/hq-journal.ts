/* eslint-disable max-lines -- Why: custom build (hq-task-progress, C7) adds one more hq command; the file was past the limit already, split it when it next grows */
import { journalEntryAsInput } from '../../../hq-journal/hq-journal-adapters'
import { defineMethod } from '../core'
import {
  ChatPinParams,
  ChatSendParams,
  HqContextParams,
  HqConversationProjectParams,
  HqSkipOwnerParams,
  HqDispatchParams,
  HqEventsParams,
  HqFeedParams,
  HqMergeSlotParams,
  HqReportParams,
  HqRouteParams,
  HqFixReportParams,
  HqLadderParams,
  HqLeadParams,
  HqBoardParams,
  HqSessionsParams,
  HqSettleParams,
  HqTaskEventParams,
  HqStepParams,
  HqThreadParams,
  HqWhereParams,
  HqWhoamiParams,
  HqWorkStagesParams,
  HqWorkspaceAddParams
} from '../../../../shared/rpc-contract/hq-journal-params'
import { HqBoardReviewParams } from '../../../../shared/rpc-contract/hq-board-params'
import { answerBoardPhone } from '../../../orca-plus/outgoing-approval/board-review'
import {
  HQ_CHAT_OPENED_METHOD,
  HQ_CLOSED_DID_METHOD,
  HQ_FEED_METHOD,
  HQ_STOPPED_SEEN_METHOD
} from './hq-feed-method'
import { stoppedLinesOf, withStatusLines } from '../../../hq-today/hq-status-lines'
import { HQ_SECRET_PUT_METHOD } from './hq-secret-put-method'
import {
  HQ_PLUS_FEED_WINDOW_MS,
  HQ_PLUS_WORK_KINDS,
  hqPlusActivitySlotMs,
  type HqPlusScreenStats
} from '../../../../shared/hq-plus-screen'
import { getHqBoard } from '../../../hq-journal/hq-board'
import { hqChatSendSourceCard } from '../../../hq-today/hq-agent-source-card'
import { getHqThreads, type HqThreads } from '../../../hq-journal/hq-journal-threads'
import { getHqJournalService, type HqJournalService } from '../../../hq-journal/hq-journal-service'
import { getHqRouting } from '../../../hq-routing/hq-routing'
import { getHqMergeSlots } from '../../../hq-routing/hq-merge-slot'
import { getHqTaskProgress } from '../../../hq-journal/hq-task-progress'
import { getHqWorkStages } from '../../../hq-journal/hq-work-stage-record'
import { readHqProgressFacts, readHqProgressSince } from '../../../hq-journal/hq-progress-facts'
import { getHqLadderReport } from '../../../hq-routing/hq-ladder-report'

const LADDER_DEFAULT_MS = 30 * 24 * 60 * 60_000
import { getHqPlusStats } from '../../../hq-plus-ui/hq-plus-screen-stats'
import { getHqContext, type HqContextService } from '../../../hq-context/hq-context'
import { createHqRoomWithGroup, hqRoomGroupsOf } from '../../../hq-context/hq-room-edit'
import { getHqSessions, type HqSessionsService } from '../../../hq-sessions/hq-sessions'

const DAY_MS = 24 * 60 * 60_000

function context(): HqContextService {
  const provided = getHqContext()
  if (!provided) {
    throw new Error('HQ+ project cards are not available on this host.')
  }
  return provided
}

function sessions(): HqSessionsService {
  const provided = getHqSessions()
  if (!provided) {
    throw new Error('The HQ+ session dispatcher is not available on this host.')
  }
  return provided
}

function journal(): HqJournalService {
  const service = getHqJournalService()
  if (!service) {
    throw new Error('The HQ+ journal is not available on this host.')
  }
  return service
}

function threads(): HqThreads {
  const provided = getHqThreads()
  if (!provided) {
    throw new Error('HQ+ threads are not available on this host.')
  }
  return provided
}

const callerOf = (params: {
  callerSessionId?: string
  callerWorktreeId?: string
  callerCwd?: string
}) => ({
  sessionId: params.callerSessionId,
  worktreeId: params.callerWorktreeId,
  cwd: params.callerCwd
})

// Custom build (hq-plus-journal): HQ+'s journal for agents. A chat reads only its own room; a chat
// in the HQ repo (HQ+) reads every room's headings, and one room in full with `room`.
// Why caller fields come from params: rooms keep each chat's context clean, they are not a security
// boundary — agents run as the owner and can read the database itself (same as pulse.addWaiting).
export const HQ_JOURNAL_METHODS = [
  defineMethod({
    name: 'hq.events',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqEventsParams,
    handler: async (params) =>
      journal().events({
        sessionId: params.callerSessionId,
        worktreeId: params.callerWorktreeId,
        cwd: params.callerCwd,
        since: params.since,
        project: params.project,
        needs: params.needs,
        kind: params.kind,
        limit: params.limit,
        room: params.room,
        text: params.query
      })
  }),
  // Custom build (hq-plus-reports): a turn's report, a thread, a message into another chat's thread.
  defineMethod({
    name: 'hq.report',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqReportParams,
    handler: async ({ callerSessionId, callerWorktreeId, callerCwd, ...report }) =>
      threads().report(callerOf({ callerSessionId, callerWorktreeId, callerCwd }), report)
  }),
  defineMethod({
    name: 'hq.thread',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqThreadParams,
    handler: async (params) => threads().thread(callerOf(params), params.address)
  }),
  defineMethod({
    name: 'chat.send',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: ChatSendParams,
    handler: async (params, { pressedPhone }) => {
      const result = await threads().send(callerOf(params), {
        address: params.address,
        text: params.text,
        replyTo: params.replyTo,
        onClosed: params.onClosed,
        exact: params.exact,
        phonePaired: pressedPhone?.stillPaired
      })
      // Custom build (owner 10.12): an agent passed a ClickUp / mail / GitLab / Slack item on — a card.
      void hqChatSendSourceCard(params, result.sessionId)
      return result
    }
  }),
  // Custom build (hq-chat-pin, owner 19.12)
  defineMethod({
    name: 'chat.pin',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatPinParams,
    handler: async (params) => sessions().pin(params.target, params.pinned, params.exact === true)
  }),
  // Custom build (hq-lead-of, A1)
  defineMethod({
    name: 'hq.lead',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqLeadParams,
    handler: async (params) => threads().lead(callerOf(params), params.plan)
  }),
  // Custom build (hq-organism, B1)
  defineMethod({
    name: 'hq.board',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: HqBoardParams,
    handler: async (params) => {
      const board = getHqBoard()
      if (!board) {
        throw new Error('The HQ board is not available on this host.')
      }
      return board.board(callerOf(params), params.plan)
    }
  }),
  defineMethod({
    name: 'hq.whoami',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqWhoamiParams,
    handler: async (params) =>
      journal().whoami({
        sessionId: params.callerSessionId,
        worktreeId: params.callerWorktreeId,
        cwd: params.callerCwd
      })
  }),
  // Custom build (hq-plus-routing): what HQ/routing.yaml does now, and a chat closing a row it was handed.
  defineMethod({
    name: 'hq.route',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqRouteParams,
    handler: async (params) => {
      const routing = getHqRouting()
      if (!routing) {
        throw new Error('HQ+ routing is not available on this host.')
      }
      return routing.run({
        dryRun: params.run !== true,
        manual: params.run === true || params.now === true || params.report !== undefined,
        since: params.since,
        report: params.report
      })
    }
  }),
  // Custom build (hq-fix-now-p1-only): «Fix now» on a Codex report — P0/P1 only; older hosts lack it.
  defineMethod({
    name: 'hq.fixReport',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqFixReportParams,
    handler: async (params) => {
      const routing = getHqRouting()
      if (!routing) {
        throw new Error('HQ+ routing is not available on this host.')
      }
      return routing.run({ dryRun: false, manual: true, report: params.report })
    }
  }),
  // Custom build (hq-plus-ladder): per kind of action, how the owner decided and the step it has.
  defineMethod({
    name: 'hq.ladder',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqLadderParams,
    handler: async (params) => {
      const report = getHqLadderReport()
      if (!report) {
        throw new Error('The HQ+ trust ladder is not available on this host.')
      }
      return report(params.since ?? Date.now() - LADDER_DEFAULT_MS)
    }
  }),
  // Custom build (hq-fix-now-all): a fixing chat takes the project's merge slot before merging.
  defineMethod({
    name: 'hq.mergeSlot',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqMergeSlotParams,
    handler: async ({ project, action, ...caller }) => {
      const slots = getHqMergeSlots()
      if (!slots) {
        throw new Error('HQ+ merge slots are not available on this host.')
      }
      if (action === 'status') {
        return { project, action, slot: slots.status(project) }
      }
      const me = await journal().whoami({
        sessionId: caller.callerSessionId,
        worktreeId: caller.callerWorktreeId,
        cwd: caller.callerCwd
      })
      // Why: a handoff and the chat it resumed share an address; the slot belongs to one session.
      const holder = me.sessionId ?? me.address ?? caller.callerWorktreeId ?? caller.callerCwd
      if (!holder) {
        throw new Error('Run it from an agent chat: the slot is held by the chat that takes it.')
      }
      return action === 'take'
        ? { project, action, holder, ...slots.take(project, holder) }
        : { project, action, holder, ok: slots.release(project, holder) }
    }
  }),
  // Custom build (hq-task-progress, C7): a PR opened, merged or shipped goes to the row file's «Ход».
  defineMethod({
    name: 'hq.taskEvent',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqTaskEventParams,
    handler: async ({
      event,
      link,
      note,
      stage,
      task,
      evidence,
      partial,
      report,
      ask,
      ...caller
    }) => {
      const progress = getHqTaskProgress()
      const stages = getHqWorkStages()
      if (!progress || !stages) {
        throw new Error('Plan row progress is not available on this host.')
      }
      const me = await journal().whoami({
        sessionId: caller.callerSessionId,
        worktreeId: caller.callerWorktreeId,
        cwd: caller.callerCwd
      })
      if (!me.sessionId) {
        throw new Error('Run it from an agent chat: the row is the one this chat holds.')
      }
      const callerSessionId = me.sessionId
      return event === 'stage'
        ? stages.record({ callerSessionId, stage, task, evidence, partial, report, ask, note })
        : progress.record({ callerSessionId, event, link, note })
    }
  }),
  // Custom build (hq-work-stages): what the owner's Progress screen is drawn from.
  defineMethod({
    name: 'hq.workStages',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqWorkStagesParams,
    handler: ({ since }, { runtime }) =>
      since ? readHqProgressSince(runtime, since) : readHqProgressFacts(runtime)
  }),
  defineMethod({
    name: 'hq.settle',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqSettleParams,
    handler: async ({ callerSessionId, callerWorktreeId, callerCwd, ...input }) =>
      threads().settle(callerOf({ callerSessionId, callerWorktreeId, callerCwd }), input)
  }),
  // Custom build (hq-plus-context): a project's card, a new chat's start, plan steps, the knowledge map, rooms.
  defineMethod({
    name: 'hq.context',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqContextParams,
    handler: async (params) =>
      params.sessionStart
        ? context().sessionStart(callerOf(params))
        : context().context(callerOf(params), params.project)
  }),
  defineMethod({
    name: 'hq.step',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqStepParams,
    handler: async (params) =>
      context().step(callerOf(params), {
        project: params.project,
        id: params.id,
        done: params.done
      })
  }),
  defineMethod({
    name: 'hq.where',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqWhereParams,
    handler: async (params) => context().where(params.question)
  }),
  defineMethod({
    name: 'hq.workspaceAdd',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqWorkspaceAddParams,
    // Custom build (hq-rooms): a room made here is a sidebar group too, as from HQ+'s «+».
    handler: async (
      { callerSessionId: _s, callerWorktreeId: _w, callerCwd: _c, ...input },
      { runtime }
    ) =>
      createHqRoomWithGroup(hqRoomGroupsOf(runtime), input, (groupId) =>
        context().addRoom({ ...input, groupId })
      )
  }),
  // Custom build (hq-plus-sessions): hand work to a thread; the chats and what the dispatcher would do.
  defineMethod({
    name: 'hq.dispatch',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqDispatchParams,
    handler: async (params) =>
      sessions().dispatch(callerOf(params), {
        address: params.address,
        prompt: params.prompt,
        dryRun: params.dryRun
      })
  }),
  // Custom build (hq-plus-ui): the owner's screen — every room's rows with their threads' chats;
  // not an agent's read, so nothing is journaled for it.
  HQ_FEED_METHOD,
  HQ_CLOSED_DID_METHOD,
  HQ_STOPPED_SEEN_METHOD,
  HQ_CHAT_OPENED_METHOD,
  defineMethod({
    name: 'hq.boardReview',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: HqBoardReviewParams,
    handler: async (params, context) => answerBoardPhone(context, params)
  }),
  HQ_SECRET_PUT_METHOD,
  defineMethod({
    name: 'hq.conversationProject',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqConversationProjectParams,
    handler: async (params, { runtime }) => {
      runtime.pulseSetLedgerProject(params.key, params.project)
      return { ok: true }
    }
  }),
  // Custom build (hq-project-cards): the owner's «Skip» on a chat's question — its open row on the
  // owner is done, so it leaves «Your move»; the chat itself is not told (owner, 01.11).
  defineMethod({
    name: 'hq.skipOwner',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqSkipOwnerParams,
    handler: async (params, { runtime }) => {
      const entry = runtime.pulseGetJournalEntry(params.id)
      if (!entry || entry.status !== 'open' || !entry.needs.startsWith('owner:')) {
        return { ok: true, skipped: false }
      }
      runtime.pulseRecordJournal([journalEntryAsInput(entry, { status: 'done' })])
      return { ok: true, skipped: true }
    }
  }),
  // Custom build (hq-plus-ui): the screen's numbers the journal does not hold.
  defineMethod({
    name: 'hq.screenStats',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqFeedParams,
    handler: async (params, { runtime }): Promise<HqPlusScreenStats> => {
      const stats = getHqPlusStats()
      const now = Date.now()
      const since = params.since ?? now - HQ_PLUS_FEED_WINDOW_MS
      return {
        ...(stats ? await stats.read() : { plan: null, manual: null }),
        journalDay: runtime.pulseCountJournal(now - DAY_MS),
        activity: runtime.pulseJournalActivity({
          since,
          slotMs: hqPlusActivitySlotMs(),
          kinds: [...HQ_PLUS_WORK_KINDS]
        })
      }
    }
  }),
  defineMethod({
    name: 'hq.sessions',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqSessionsParams,
    handler: async (params, { runtime }) => {
      const result = await sessions().sweep({
        run: params.run === true,
        plan: params.plan === true
      })
      if (params.run === true) {
        return result
      }
      // Custom build (hq-status-line): the Board's rows say when a silent chat waits or missed its check.
      return stoppedLinesOf(runtime, null, 'board').then(
        (lines) => withStatusLines(result, lines),
        (error: unknown) => {
          console.warn('[hq-status-line] the lines could not be read:', error)
          return result
        }
      )
    }
  })
]
