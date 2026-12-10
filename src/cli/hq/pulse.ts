/* eslint-disable max-lines -- Why: one handler per `orca pulse` command; split when it next grows */
// Custom build (pulse): `orca pulse …` over the pulse.* RPC.
import type {
  PulseAddResult,
  PulseDecision,
  PulseDraft,
  PulsePerson,
  PulseWaiting,
  PulseWaitingAdded
} from '../../shared/pulse-types'
import { matchPersonByName } from '../../shared/hq-pulse-snapshot'
import type { PulseWorkCard } from '../../shared/hq-work-plan'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import {
  formatDecisionList,
  formatDraftList,
  formatPersonShow,
  formatWaitingList,
  formatWorkList,
  formatWorkShow,
  matchesDecisionQuery,
  type PulsePersonShow
} from '../pulse-format'

const DEFAULT_SOURCE = 'agent'
const DECISION_SEARCH_DEPTH = 2000

function oneOfFlag<T extends string>(
  flags: Map<string, string | boolean>,
  name: string,
  allowed: readonly T[]
): T | undefined {
  const value = getOptionalStringFlag(flags, name)
  if (value === undefined) {
    return undefined
  }
  const match = allowed.find((candidate) => candidate === value)
  if (match === undefined) {
    throw new Error(`--${name} must be one of: ${allowed.join(', ')}`)
  }
  return match
}

async function listPeople(client: RuntimeClient): Promise<PulsePerson[]> {
  return (await client.call<PulsePerson[]>('pulse.listPeople')).result
}

/** An id, or a name matched case-insensitively — name first, then an HQ alias, then a single partial match. */
function findPerson(people: PulsePerson[], value: string): PulsePerson | 'ambiguous' | null {
  return matchPersonByName(people, value)
}

async function personIdFlag(
  client: RuntimeClient,
  flags: Map<string, string | boolean>,
  create: boolean
): Promise<string | undefined> {
  const value = getOptionalStringFlag(flags, 'person')
  if (value === undefined) {
    return undefined
  }
  const people = await listPeople(client)
  const found = findPerson(people, value)
  if (found === 'ambiguous') {
    const needle = value.toLocaleLowerCase()
    const names = people
      .filter(
        (p) =>
          p.name.toLocaleLowerCase().includes(needle) ||
          (p.aliases ?? []).some((alias) => alias.toLocaleLowerCase() === needle)
      )
      .map((p) => `${p.name} (${p.id})`)
    throw new Error(`--person "${value}" matches several people: ${names.join(', ')}`)
  }
  if (found) {
    return found.id
  }
  if (!create) {
    throw new Error(`No person matches "${value}"`)
  }
  return (await client.call<PulsePerson>('pulse.upsertPerson', { name: value })).result.id
}

function dueFlag(flags: Map<string, string | boolean>): number | undefined {
  const value = getOptionalStringFlag(flags, 'due')
  if (value === undefined) {
    return undefined
  }
  const at = Date.parse(value)
  if (Number.isNaN(at)) {
    throw new Error(`--due must be an ISO date or date-time, got "${value}"`)
  }
  return at
}

function requiredDirection(flags: Map<string, string | boolean>): 'on-me' | 'on-them' {
  const direction = oneOfFlag(flags, 'direction', ['on-me', 'on-them'] as const)
  if (!direction) {
    throw new Error('--direction is required: on-me or on-them')
  }
  return direction
}

/** Custom build (pulse-wake, C2): `--wake self` (or a bare `--wake`) is the chat running the command. */
function wakeFlag(flags: Map<string, string | boolean>): string | undefined {
  const wake = flags.get('wake')
  if (wake === undefined || wake === false) {
    return undefined
  }
  if (wake === true || wake === 'self') {
    const own = process.env.ORCA_AGENT_SESSION_ID
    if (!own) {
      throw new Error(
        '--wake self works from an Orca chat only; elsewhere give the chat address or session id'
      )
    }
    return own
  }
  return wake
}

const source = (flags: Map<string, string | boolean>): string =>
  getOptionalStringFlag(flags, 'source') ?? DEFAULT_SOURCE

const DRAFT_FROM_CHAT =
  'Send it from this chat with the Slack or ClickUp tool: the owner approves it right here, as always. ' +
  'No such tool in your list? Load it with ToolSearch ("slack", "clickup"); after a restart connectors take ' +
  'a minute to connect. `orca pulse draft add` is for scripts that run without a chat.'

export const PULSE_HANDLERS: Record<string, CommandHandler> = {
  'pulse wait add': async ({ flags, client, json }) => {
    const result = await client.call<PulseWaitingAdded>('pulse.addWaiting', {
      direction: requiredDirection(flags),
      title: getRequiredStringFlag(flags, 'title'),
      personId: await personIdFlag(client, flags, true),
      project: getOptionalStringFlag(flags, 'project'),
      detail: getOptionalStringFlag(flags, 'detail'),
      // Custom build (pulse-next, C1): what to do once the answer comes.
      nextAction: getOptionalStringFlag(flags, 'next'),
      dueAt: dueFlag(flags),
      source: source(flags),
      sourceRef: getOptionalStringFlag(flags, 'source-ref'),
      // Custom build (hq-waiting-replies): an answer reaches the chat that recorded the waiting.
      agentSessionId: process.env.ORCA_AGENT_SESSION_ID || undefined,
      // Custom build (pulse-wake, C2): the chat the answer brings back; `self` is this chat.
      wake: wakeFlag(flags),
      paneKey: process.env.ORCA_PANE_KEY || undefined,
      allowDuplicate: flags.get('force') === true || undefined
    })
    printResult(result, json, (w) =>
      w.duplicate
        ? `Already open, not added again: waiting ${w.id}: [${w.direction}] ${w.title} (--force adds anyway; pulse wait update changes it)`
        : `Waiting ${w.id}: [${w.direction}] ${w.title}${w.wake ? ` · the answer wakes chat ${w.agentSessionId}: you may close this chat` : ''}`
    )
  },

  'pulse wait update': async ({ flags, client, json }) => {
    const due = getOptionalStringFlag(flags, 'due')
    const detail = getOptionalStringFlag(flags, 'detail')
    const next = getOptionalStringFlag(flags, 'next')
    const result = await client.call<PulseWaiting>('pulse.updateWaiting', {
      id: getRequiredStringFlag(flags, 'id'),
      title: getOptionalStringFlag(flags, 'title'),
      // Custom build (hq-plus-round6): `--detail none` clears it, as `--due none` does the date.
      ...(detail === undefined ? {} : { detail: detail === 'none' ? null : detail }),
      // Custom build (pulse-next, C1): `--next none` clears it.
      ...(next === undefined ? {} : { nextAction: next === 'none' ? null : next }),
      ...(due === undefined ? {} : { dueAt: due === 'none' ? null : dueFlag(flags) })
    })
    printResult(result, json, (w) => `Waiting ${w.id} updated: [${w.direction}] ${w.title}`)
  },

  'pulse wait resolve': async ({ flags, client, json }) => {
    const result = await client.call<PulseWaiting>('pulse.closeWaiting', {
      id: getRequiredStringFlag(flags, 'id'),
      status: flags.get('cancel') === true ? 'cancelled' : 'resolved',
      resolution: getOptionalStringFlag(flags, 'resolution')
    })
    printResult(result, json, (w) => `Waiting ${w.id} ${w.status}: ${w.title}`)
  },

  'pulse wait reopen': async ({ flags, client, json }) => {
    const result = await client.call<PulseWaiting>('pulse.reopenWaiting', {
      id: getRequiredStringFlag(flags, 'id')
    })
    printResult(result, json, (w) => `Waiting ${w.id} open again: ${w.title}`)
  },

  'pulse wait list': async ({ flags, client, json }) => {
    const status = oneOfFlag(flags, 'status', ['open', 'resolved', 'cancelled', 'all'] as const)
    const [result, people] = await Promise.all([
      client.call<PulseWaiting[]>('pulse.listWaitings', {
        status: status === 'all' ? undefined : (status ?? 'open'),
        direction: oneOfFlag(flags, 'direction', ['on-me', 'on-them'] as const),
        personId: await personIdFlag(client, flags, false),
        project: getOptionalStringFlag(flags, 'project')
      }),
      listPeople(client)
    ])
    printResult(result, json, (waitings) => formatWaitingList(waitings, people, Date.now()))
  },

  'pulse decision log': async ({ flags, client, json }) => {
    const result = await client.call<PulseDecision>('pulse.logDecision', {
      title: getRequiredStringFlag(flags, 'title'),
      body: getOptionalStringFlag(flags, 'body'),
      project: getOptionalStringFlag(flags, 'project'),
      personId: await personIdFlag(client, flags, true),
      source: source(flags)
    })
    printResult(result, json, (d) => `Decision ${d.id}: ${d.title}`)
  },

  // Custom build (hq-ask): «what did we decide about X» reads decisions and sent messages here.
  'pulse decision list': async ({ flags, client, json }) => {
    const query = getOptionalStringFlag(flags, 'query')
    const project = getOptionalStringFlag(flags, 'project')
    const limitFlag = getOptionalStringFlag(flags, 'limit')
    const limit = limitFlag === undefined ? 30 : Number(limitFlag)
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error('--limit must be a positive whole number')
    }
    const response = await client.call<PulseDecision[]>('pulse.listDecisions', {
      limit: query || project ? DECISION_SEARCH_DEPTH : limit
    })
    const found = response.result
      .filter(
        (decision) =>
          !project || decision.project === project || decision.sentContext?.project === project
      )
      .filter((decision) => !query || matchesDecisionQuery(decision, query))
      .slice(0, limit)
    printResult({ ...response, result: found }, json, (rows) => formatDecisionList(rows))
  },

  'pulse draft add': async ({ flags, client, json }) => {
    // Custom build (draft-from-chat): a chat's message is approved in that chat, by the gate on its
    // Slack/ClickUp call. A draft parked here surfaced in HQ+ as «Send via HQ» from another chat (owner 04.11).
    if (process.env.CLAUDECODE === '1') {
      throw new Error(DRAFT_FROM_CHAT)
    }
    const result = await client.call<PulseAddResult<PulseDraft>>('pulse.addDraft', {
      kind:
        oneOfFlag(flags, 'kind', [
          'message',
          'clickup-task',
          'clickup-comment',
          'other'
        ] as const) ?? 'message',
      body: getRequiredStringFlag(flags, 'body'),
      target: getOptionalStringFlag(flags, 'target'),
      title: getOptionalStringFlag(flags, 'title'),
      project: getOptionalStringFlag(flags, 'project'),
      personId: await personIdFlag(client, flags, true),
      fingerprint: getOptionalStringFlag(flags, 'fingerprint'),
      source: source(flags),
      sourceRef: getOptionalStringFlag(flags, 'source-ref')
    })
    printResult(result, json, ({ record, created }) =>
      created
        ? `Draft ${record.id} waits for approval.`
        : `Draft ${record.id} already exists (${record.status}); nothing added.`
    )
  },

  // Custom build (hq-clickup-review): a «Разобрать» chat's draft back to its HQ card.
  'pulse review reply': async ({ flags, client, json }) => {
    const result = await client.call<{ ok: true } | { ok: false; error: string }>(
      'hqProjects.replyClickUpReview',
      {
        taskId: getRequiredStringFlag(flags, 'task'),
        reply: getRequiredStringFlag(flags, 'reply'),
        summary: getOptionalStringFlag(flags, 'summary')
      }
    )
    if (!result.result.ok) {
      throw new Error(result.result.error)
    }
    printResult(result, json, () => 'The draft is on its HQ card; the owner sends it.')
  },

  'pulse draft list': async ({ flags, client, json }) => {
    const status = oneOfFlag(flags, 'status', [
      'pending',
      'approved',
      'rejected',
      'sent',
      'failed',
      'all'
    ] as const)
    const result = await client.call<PulseDraft[]>('pulse.listDrafts', {
      status: status === 'all' ? undefined : (status ?? 'pending')
    })
    printResult(result, json, formatDraftList)
  },

  'pulse person show': async ({ flags, client, json }) => {
    const value = getRequiredStringFlag(flags, 'person')
    const people = await listPeople(client)
    const person = findPerson(people, value)
    if (person === 'ambiguous') {
      throw new Error(`"${value}" matches several people; use their id`)
    }
    if (!person) {
      throw new Error(`No person matches "${value}"`)
    }
    const [waitings, decisions] = await Promise.all([
      client.call<PulseWaiting[]>('pulse.listWaitings', { status: 'open', personId: person.id }),
      client.call<PulseDecision[]>('pulse.listDecisions', { limit: 100 })
    ])
    const show: PulsePersonShow = {
      person,
      waitings: waitings.result,
      decisions: decisions.result.filter((d) => d.personId === person.id).slice(0, 10)
    }
    printResult({ ...waitings, result: show }, json, (s) => formatPersonShow(s, Date.now()))
  },

  // Custom build (hx-work-mirror): the work cards, read-only.
  'pulse work list': async ({ flags, client, json }) => {
    const state = oneOfFlag(flags, 'state', ['going', 'waiting', 'done', 'all'] as const)
    const response = await client.call<PulseWorkCard[]>('pulse.listWorks')
    const shown = response.result.filter((card) =>
      state === undefined ? card.state !== 'done' : state === 'all' || card.state === state
    )
    printResult({ ...response, result: shown }, json, formatWorkList)
  },

  'pulse work show': async ({ flags, client, json }) => {
    const key = getRequiredStringFlag(flags, 'key')
    const response = await client.call<PulseWorkCard[]>('pulse.listWorks')
    const card = response.result.find((candidate) => candidate.key === key)
    if (!card) {
      throw new Error(`No work with key "${key}"; see \`orca pulse work list --state all\``)
    }
    printResult({ ...response, result: card }, json, formatWorkShow)
  }
}
