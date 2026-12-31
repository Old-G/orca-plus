/* eslint-disable max-lines -- Why: custom build (hq-sessions-find) adds the sessions filters; split the hq handlers when this next grows */
// Custom build (hq-plus-journal): `orca hq …` over the hq.* RPC.
import {
  parseHqJournalSince,
  type HqChatSendResult,
  type HqEventsResult,
  type HqReportResult,
  type HqThreadResult,
  type HqWhoami
} from '../../shared/hq-journal'
import type { HqMergeSlotResult, HqRouteResult, HqSettleResult } from '../../shared/hq-routing'
import {
  HQ_TASK_EVENTS,
  type HqTaskEvent,
  type HqTaskProgressResult
} from '../../shared/hq-task-progress'
import { formatHqTaskEvent } from '../hq-task-event-format'
import type { HqWorkStageResult } from '../../shared/hq-work-stage'
import { formatHqWorkStage } from '../hq-work-stage-format'
import type { HqLadderReport } from '../../shared/hq-ladder'
import type { HqDispatchResult, HqSessionsResult } from '../../shared/hq-sessions'
import type { HqLeadReassignResult } from '../../shared/hq-chat-links'
import { formatHqReassign } from '../hq-reassign-format'
import type { HqLeadResult } from '../../shared/hq-lead-of'
import { formatHqLead } from '../hq-lead-format'
import { formatHqBoard, type HqBoard } from '../../shared/hq-board'
import type {
  HqContextResult,
  HqRoomAddResult,
  HqSessionStartResult,
  HqStepResult,
  HqWhereResult
} from '../../shared/hq-context'
import type { CommandHandler } from '../dispatch/dispatch'
import { formatHqRouteExplain, type HqRouteExplainResult } from '../../shared/hq-route-explain'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getOptionalStringFlagAllowingEmpty,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import type { HqAttributionAccuracy } from '../../shared/hq-attribution'
import {
  filterHqSessionsResult,
  hasHqSessionsFilter,
  hqSessionsFilterOfFlags
} from '../hq-sessions-filter'
import { readShipRange, type ShipRange } from '../hq-ship-range'
import { formatHqAccuracy } from '../hq-accuracy-format'
import { formatHqRouterStats } from '../hq-router-stats-format'
import type { HqRouterStats } from '../../shared/hq-router-stats'
import {
  formatHqDispatch,
  formatHqEvents,
  formatHqLadder,
  formatHqMergeSlot,
  formatHqRoute,
  formatHqSessions,
  formatHqThread,
  formatHqWhere,
  formatHqWhoami
} from '../hq-format'
import {
  formatHqPerson,
  formatHqWho,
  type HqPersonResult,
  type HqWhoResult
} from '../hq-people-format'
import { hqChatPinHandler } from './hq-chat-pin'
import { hqSendForwardLine } from './hq-send-forward-line'
import { hqStatusHint } from './hq-status-hint'

/** Who is asking, as the agent's environment says; the host turns it into a room. */
function caller(): { callerSessionId?: string; callerWorktreeId?: string; callerCwd: string } {
  return {
    callerSessionId: process.env.ORCA_AGENT_SESSION_ID || undefined,
    callerWorktreeId: process.env.ORCA_WORKTREE_ID || process.env.ORCA_WORKSPACE_ID || undefined,
    callerCwd: process.cwd()
  }
}

function clockOf(at: number): string {
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** Advice next to the merge slot: whatever goes wrong reading git is a printed reason, never a failed merge. */
function safeShipRange(since?: string, target?: string): ShipRange {
  try {
    return readShipRange(process.cwd(), { since, target })
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
}

// Custom build (hq-work-stages): what only `task-event stage` takes.
const STAGE_FLAGS = ['stage', 'task', 'evidence', 'partial', 'report', 'ask'] as const

const ROUTE_RUN_TIMEOUT_MS = 5 * 60_000

export const HQ_HANDLERS: Record<string, CommandHandler> = {
  'hq events': async ({ flags, client, json }) => {
    const sinceFlag = getOptionalStringFlag(flags, 'since')
    const since = sinceFlag === undefined ? undefined : parseHqJournalSince(sinceFlag, Date.now())
    if (since === null) {
      throw new Error(`--since takes 90m, 24h, 7d, 2w or an ISO date, got "${sinceFlag}"`)
    }
    const limitFlag = getOptionalStringFlag(flags, 'limit')
    const limit = limitFlag === undefined ? undefined : Number(limitFlag)
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new Error('--limit must be a positive whole number')
    }
    const result = await client.call<HqEventsResult>('hq.events', {
      ...caller(),
      since,
      project: getOptionalStringFlag(flags, 'project'),
      needs: getOptionalStringFlag(flags, 'needs'),
      kind: getOptionalStringFlag(flags, 'kind'),
      limit,
      room: getOptionalStringFlag(flags, 'room'),
      query: getOptionalStringFlag(flags, 'query')
    })
    printResult(result, json, formatHqEvents)
  },

  // Custom build (hq-plus-reports)
  'hq report': async ({ flags, client, json }) => {
    const options = getOptionalStringFlag(flags, 'options')
    const result = await client.call<HqReportResult>('hq.report', {
      ...caller(),
      done: getRequiredStringFlag(flags, 'done'),
      ask: getOptionalStringFlag(flags, 'ask'),
      options: options?.split('|').map((option) => option.trim()),
      next: getOptionalStringFlag(flags, 'next'),
      blockedBy: getOptionalStringFlag(flags, 'blocked-by'),
      links: getRepeatedStringFlag(flags, 'link'),
      address: getOptionalStringFlag(flags, 'address')
    })
    printResult(result, json, (r) => `Reported in ${r.address} (${r.entry.needs}).  ${r.entry.id}`)
  },

  // Custom build (hq-closed-loop)
  'hq job': async ({ flags, client, json }) => {
    const options = getOptionalStringFlag(flags, 'options')
    const result = await client.call<{ address: string; needs: string; room: string }>('hq.job', {
      job: getRequiredStringFlag(flags, 'job'),
      found: getOptionalStringFlag(flags, 'found'),
      ask: getOptionalStringFlag(flags, 'ask'),
      options: options?.split('|').map((option) => option.trim()),
      did: getOptionalStringFlag(flags, 'did'),
      learned: getOptionalStringFlag(flags, 'learned'),
      links: getRepeatedStringFlag(flags, 'link'),
      project: getOptionalStringFlag(flags, 'project')
    })
    printResult(result, json, (r) => `Reported in ${r.address} (${r.needs}, room ${r.room}).`)
  },

  // Custom build (hq-closed-loop)
  'hq person': async ({ flags, client, json }) => {
    const result = await client.call<HqPersonResult>('hq.person', {
      query: getRequiredStringFlag(flags, 'query')
    })
    printResult(result, json, formatHqPerson)
  },

  'hq who': async ({ flags, client, json }) => {
    const result = await client.call<HqWhoResult>('hq.who', {
      project: getRequiredStringFlag(flags, 'project')
    })
    printResult(result, json, formatHqWho)
  },

  'hq thread': async ({ flags, client, json }) => {
    const result = await client.call<HqThreadResult>('hq.thread', {
      ...caller(),
      address: getOptionalStringFlag(flags, 'address')
    })
    printResult(result, json, formatHqThread)
  },

  // Custom build (hq-chat-pin, owner 19.12)
  'chat pin': hqChatPinHandler(true),
  'chat unpin': hqChatPinHandler(false),

  'chat send': async ({ flags, client, json }) => {
    const result = await client.call<HqChatSendResult>('chat.send', {
      ...caller(),
      address: getRequiredStringFlag(flags, 'address'),
      text: getRequiredStringFlag(flags, 'text'),
      replyTo: getOptionalStringFlag(flags, 'reply-to'),
      // Custom build (chat-send-live, A2): an agent reaches an open chat; a closed one only on --revive.
      onClosed: flags.get('revive') === true ? 'revive' : 'refuse',
      // Custom build (owner 10.12): what the message passes on — a «✓ went to» card in the Router.
      source: getOptionalStringFlag(flags, 'source')
    })
    // Custom build (hq-organism, B1): a message held for a Lead should open with its status.
    const hint =
      result.result.heldUntil !== undefined
        ? hqStatusHint(getRequiredStringFlag(flags, 'text'))
        : null
    if (hint) {
      console.error(hint)
    }
    printResult(
      result,
      json,
      (r) =>
        hqSendForwardLine(r) +
        (r.heldUntil !== undefined
          ? `Held for the Lead on ${r.entry.address}: it goes by ${clockOf(r.heldUntil)}, or when the Lead's turn ends if it is in one; a NEEDS DECISION or BLOCKED goes at once. Closing this chat does not lose it.  ${r.entry.id}`
          : r.reopened
            ? `Brought the closed chat back and handed it the message.  ${r.entry.id}`
            : `Handed the message to the chat on ${r.entry.address}.  ${r.entry.id}`)
    )
  },

  // Custom build (hq-plus-routing)
  // Custom build (hq-plus-ladder)
  'hq accuracy': async ({ flags, client, json }) => {
    const result = await client.call<HqAttributionAccuracy>('hq.accuracy', {
      days: getOptionalPositiveIntegerFlag(flags, 'days')
    })
    printResult(result, json, formatHqAccuracy)
  },

  // Custom build (hq-router T0, owner 28.11)
  'hq route explain': async ({ flags, client, json }) => {
    const result = await client.call<HqRouteExplainResult>('hq.routeExplain', {
      target: getRequiredStringFlag(flags, 'target')
    })
    printResult(result, json, formatHqRouteExplain)
  },

  'hq router-stats': async ({ flags, client, json }) => {
    const result = await client.call<HqRouterStats>('hq.routerStats', {
      days: getOptionalPositiveIntegerFlag(flags, 'days')
    })
    printResult(result, json, formatHqRouterStats)
  },

  'hq ladder': async ({ flags, client, json }) => {
    const sinceFlag = getOptionalStringFlag(flags, 'since')
    const since = sinceFlag === undefined ? undefined : parseHqJournalSince(sinceFlag, Date.now())
    if (since === null) {
      throw new Error(`--since takes 24h, 7d, 2w or an ISO date, got "${sinceFlag}"`)
    }
    const result = await client.call<HqLadderReport>('hq.ladder', { ...caller(), since })
    printResult(result, json, formatHqLadder)
  },

  'hq route': async ({ flags, client, json }) => {
    const sinceFlag = getOptionalStringFlag(flags, 'since')
    const since = sinceFlag === undefined ? undefined : parseHqJournalSince(sinceFlag, Date.now())
    if (since === null) {
      throw new Error(`--since takes 7d, 2w or an ISO date, got "${sinceFlag}"`)
    }
    const result = await client.call<HqRouteResult>(
      'hq.route',
      {
        ...caller(),
        run: flags.get('run') === true,
        now: flags.get('now') === true,
        since,
        report: getOptionalStringFlag(flags, 'report')
      },
      // Why: a run opens chats (2 min each batch) and waits for their first answer before it replies.
      flags.get('run') === true ? { timeoutMs: ROUTE_RUN_TIMEOUT_MS } : {}
    )
    printResult(result, json, formatHqRoute)
  },

  // Custom build (hq-fix-now-all)
  'hq merge-slot': async ({ flags, client, json }) => {
    const action = getRequiredStringFlag(flags, 'action')
    if (action !== 'take' && action !== 'release' && action !== 'status') {
      throw new Error(`Use take, release or status, got "${action}"`)
    }
    const result = await client.call<HqMergeSlotResult>('hq.mergeSlot', {
      ...caller(),
      project: getRequiredStringFlag(flags, 'project'),
      action
    })
    // Custom build (C5): next to a slot you hold (or look at), what else leaves with the next ship.
    // Advice only — a failed read prints its reason and never blocks the merge.
    const slot = result.result
    const showsRange = action === 'status' || (slot.action === 'take' && slot.ok)
    const foreign = showsRange
      ? safeShipRange(getOptionalStringFlag(flags, 'since'), getOptionalStringFlag(flags, 'target'))
      : undefined
    // Why `result.result`: `client.call` returns the RPC envelope; the slot and `foreign` live inside.
    printResult(
      { ...result, result: { ...slot, ...(foreign ? { foreign } : {}) } },
      json,
      formatHqMergeSlot
    )
  },

  // Custom build (hq-task-progress, C7)
  'hq task-event': async ({ flags, client, json }) => {
    const event = getRequiredStringFlag(flags, 'event')
    if (event === 'stage') {
      if (flags.has('link')) {
        throw new Error('--link is for opened, merged and shipped; a stage takes --evidence.')
      }
      const text = (name: string): string | undefined =>
        getOptionalStringFlagAllowingEmpty(flags, name)
      const recorded = await client.call<HqWorkStageResult>('hq.taskEvent', {
        ...caller(),
        event,
        stage: getRequiredStringFlag(flags, 'stage'),
        task: text('task'),
        evidence: text('evidence'),
        partial: text('partial'),
        report: text('report'),
        ask: text('ask'),
        note: getOptionalStringFlag(flags, 'note')
      })
      printResult(recorded, json, formatHqWorkStage)
      return
    }
    if (!(HQ_TASK_EVENTS as readonly string[]).includes(event)) {
      throw new Error(`Use ${HQ_TASK_EVENTS.join(', ')} or stage, got "${event}"`)
    }
    const stageOnly = STAGE_FLAGS.find((name) => flags.has(name))
    if (stageOnly) {
      throw new Error(`"${stageOnly}" goes with \`task-event stage\`, not with ${event}.`)
    }
    const result = await client.call<HqTaskProgressResult>('hq.taskEvent', {
      ...caller(),
      event: event as HqTaskEvent,
      link: getOptionalStringFlag(flags, 'link'),
      note: getOptionalStringFlag(flags, 'note')
    })
    printResult(result, json, formatHqTaskEvent)
  },

  'hq settle': async ({ flags, client, json }) => {
    const done = flags.get('done') === true
    const dropped = flags.get('dropped') === true
    if (done === dropped) {
      throw new Error('Pass one of --done or --dropped')
    }
    const result = await client.call<HqSettleResult>('hq.settle', {
      ...caller(),
      id: getRequiredStringFlag(flags, 'id'),
      status: done ? 'done' : 'dropped',
      commit: getOptionalStringFlag(flags, 'commit'),
      why: getOptionalStringFlag(flags, 'why')
    })
    printResult(result, json, (r) =>
      r.settled ? `Closed ${r.entryId} as ${r.status}.` : `${r.entryId} was already closed.`
    )
  },

  // Custom build (hq-plus-context)
  'hq context': async ({ flags, client, json }) => {
    if (flags.get('session-start') === true) {
      const result = await client.call<HqSessionStartResult>('hq.context', {
        ...caller(),
        sessionStart: true
      })
      printResult(result, json, (r) => r.text)
      return
    }
    const result = await client.call<HqContextResult>('hq.context', {
      ...caller(),
      project: getOptionalStringFlag(flags, 'project')
    })
    printResult(result, json, (r) => r.lines.join('\n'))
  },

  'hq step': async ({ flags, client, json }) => {
    const done = flags.get('done') === true
    if (done === (flags.get('undo') === true)) {
      throw new Error('Pass one of --done or --undo')
    }
    const result = await client.call<HqStepResult>('hq.step', {
      ...caller(),
      project: getOptionalStringFlag(flags, 'project'),
      id: getRequiredStringFlag(flags, 'id'),
      done
    })
    printResult(result, json, (r) =>
      r.changed
        ? `${r.project}: step ${r.step.id} «${r.step.title}» is now ${r.step.done ? 'done' : 'open'}.`
        : `${r.project}: step ${r.step.id} was already ${r.step.done ? 'done' : 'open'}.`
    )
  },

  'hq where': async ({ flags, client, json }) => {
    const result = await client.call<HqWhereResult>('hq.where', {
      ...caller(),
      question: getRequiredStringFlag(flags, 'question')
    })
    printResult(result, json, formatHqWhere)
  },

  'hq workspace add': async ({ flags, client, json }) => {
    const result = await client.call<HqRoomAddResult>('hq.workspaceAdd', {
      ...caller(),
      name: getRequiredStringFlag(flags, 'name'),
      slug: getOptionalStringFlag(flags, 'slug'),
      color: getOptionalStringFlag(flags, 'color'),
      messenger: getOptionalStringFlag(flags, 'messenger'),
      tasks: getOptionalStringFlag(flags, 'tasks')
    })
    printResult(result, json, (r) => `Room ${r.slug} created: ${r.created.join(', ')}`)
  },

  // Custom build (hq-plus-sessions)
  'hq dispatch': async ({ flags, client, json }) => {
    const result = await client.call<HqDispatchResult>('hq.dispatch', {
      ...caller(),
      address: getRequiredStringFlag(flags, 'address'),
      prompt: getRequiredStringFlag(flags, 'prompt'),
      dryRun: flags.get('dry-run') === true
    })
    printResult(result, json, formatHqDispatch)
  },

  // Custom build (hq-lead-reassign)
  'hq reassign': async ({ flags, client, json }) => {
    const chats = getOptionalStringFlag(flags, 'chats')
      ?.split(',')
      .map((chat) => chat.trim())
      .filter(Boolean)
    const plans = getOptionalStringFlag(flags, 'plans')
      ?.split(',')
      .map((plan) => plan.trim())
      .filter(Boolean)
    const result = await client.call<HqLeadReassignResult>('hq.reassign', {
      ...caller(),
      from: getOptionalStringFlag(flags, 'from'),
      to: getOptionalStringFlag(flags, 'to'),
      chats: chats?.length ? chats : undefined,
      plans: plans?.length ? plans : undefined,
      dryRun: flags.get('dry-run') === true,
      keepOld: flags.get('keep-old') === true || undefined
    })
    printResult(result, json, formatHqReassign)
  },

  'hq sessions': async ({ flags, client, json }) => {
    // Custom build (hq-sessions-find, A6+A7): filters apply here; with none, --json is the whole list as before.
    const filter = hqSessionsFilterOfFlags(flags)
    // Custom build (hq-smart-close, 07.12): the cleanup mode from the CLI, through settings.update; checked
    // with the other flags before anything is saved or run.
    const cleanup = flags.get('cleanup')
    if (cleanup !== undefined) {
      if (cleanup !== 'off' && cleanup !== 'report' && cleanup !== 'on') {
        throw new Error(`--cleanup takes off, report or on, got "${String(cleanup)}"`)
      }
      await client.call('settings.update', { hqDispatcherCleanup: cleanup })
    }
    const result = await client.call<HqSessionsResult>('hq.sessions', {
      ...caller(),
      run: flags.get('run') === true,
      plan: true
    })
    const filtered = hasHqSessionsFilter(filter)
    printResult(
      filtered ? { ...result, result: filterHqSessionsResult(result.result, filter) } : result,
      json,
      (value) => formatHqSessions(value, filtered ? { filtered: true } : undefined)
    )
  },

  // Custom build (hq-lead-of, A1)
  'hq lead': async ({ flags, client, json }) => {
    const result = await client.call<HqLeadResult>('hq.lead', {
      ...caller(),
      plan: getOptionalStringFlag(flags, 'plan')
    })
    printResult(result, json, formatHqLead)
  },

  // Custom build (hq-organism, B1)
  'hq board': async ({ flags, client, json }) => {
    const result = await client.call<HqBoard>('hq.board', {
      ...caller(),
      plan: getOptionalStringFlag(flags, 'plan')
    })
    printResult(result, json, formatHqBoard)
  },

  'hq whoami': async ({ client, json }) => {
    const result = await client.call<HqWhoami>('hq.whoami', caller())
    printResult(result, json, formatHqWhoami)
  }
}
