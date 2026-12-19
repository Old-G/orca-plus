// Custom build (outgoing-approval): the bell card for a held outgoing call.
import type { PulseBellInput } from '../pulse-bell'
import type { PulseDraft } from '../pulse-types'
import { clickUpChatInput } from './outgoing-clickup-operator-rules'
import { readInputString } from './outgoing-action'
import type { OutgoingTaskRef } from './outgoing-footer'

export const OUTGOING_APPROVAL_BELL_KIND = 'outgoing-approval'

export const OUTGOING_APPROVAL_ACTION = {
  approve: 'approve',
  edit: 'edit',
  reject: 'reject'
} as const

/** Custom build (outgoing-approval-target): who the call reaches and where it comes from, named for
 *  the owner; the raw target stands in for what could not be named. */
/** Custom build (hq-approve-source, U5): the message a held reply answers, whole — the card's «What
 *  came in» block. Read from the ledger, which keeps each Slack message's author, text and link. */
export type OutgoingSourceMessage = {
  /** Who wrote it; null when the ledger did not name them. */
  author: string | null
  /** Where it was said: `#channel`, `DM with Name`; null when it could not be named. */
  where: string | null
  /** When it was said, ms since the epoch. */
  at: number
  text: string
  /** The message's permalink, when the ledger kept it. */
  link: string | null
}

export type OutgoingApprovalContext = {
  /** Custom build (hq-approve-source): the whole message the call answers, when the ledger has it. */
  source?: OutgoingSourceMessage | null
  /** `#channel`, `DM with Name`, … */
  targetName?: string | null
  /** In a thread: who said what the call answers, when known. */
  replyingTo?: string | null
  /** Custom build (approve-slack-place): whose thread a reply goes to — a name alone, read
   *  from the scout or the ledger by the call's channel and thread_ts. */
  threadAuthor?: string | null
  /** The agent chat that wants to send it. */
  chatName?: string | null
  /** Custom build (outgoing-footer): the ClickUp task the message is about, when one is known. */
  task?: OutgoingTaskRef | null
  /** Custom build (hq-router crumbs): the sending chat's Lead, for the footer's breadcrumb. */
  leadName?: string | null
  /** Custom build (hq-router graph): the task the sending chat writes for; its short id ends the footer. */
  taskId?: string | null
}

export function lastPathSegment(path: string | null | undefined): string | null {
  const segments = path?.split(/[\\/]/) ?? []
  return segments.findLast(Boolean) ?? null
}

function fromLabel(chatName: string | null, project: string | null): string | null {
  if (chatName) {
    return project ? `from «${chatName}» (${project})` : `from «${chatName}»`
  }
  return project ? `from ${project}` : null
}

/** Custom build (hq-spaces): the project a card's first line names — its workspace's stripe. */
export function outgoingApprovalHeadProject(head: string): string | null {
  const from = head.split(' · ').at(-1) ?? ''
  const match = /^from (?:«.*» \((.+)\)|([^«\s][^\s]*))$/.exec(from)
  return match ? (match[1] ?? match[2] ?? null) : null
}

/** Custom build (hq-spaces): where the card's call goes — `slack`, `clickup`… — from its first word. */
export function outgoingApprovalHeadChannel(head: string): string | null {
  return /^([A-Za-z][\w-]*) ·/.exec(head)?.[1]?.toLowerCase() ?? null
}

export function clickUpMessagePlace(draft: PulseDraft, name?: string | null): string | null {
  // Audience and message scope must survive a lookup timeout.
  const call = draft.call
  const chat = call && clickUpChatInput(call.service, call.operation, call.toolInput)
  const parent = readInputString(chat, 'parent_message_id')
  const message = readInputString(chat, 'message_id')
  const scope = parent
    ? `${chat?.send_reply_to_channel === true ? 'thread reply + channel' : 'thread reply'} ${parent}`
    : message
      ? `message ${message}`
      : null
  return scope ? `${scope} · ${name || 'unknown channel'}` : null
}

/** The card's first line: what, to whom, in which thread, from which chat. */
export function outgoingApprovalHead(
  draft: PulseDraft,
  context: OutgoingApprovalContext = {}
): string {
  // Custom build (approve-slack-names): a ClickUp comment names its task, not the task's bare id.
  const task = context.task
  // Why: ClickUp may answer a native id with the task's custom id; its link ends with the native one.
  const linked = task?.url?.split(/[?#]/)[0]?.split('/').findLast(Boolean)
  const isTarget = Boolean(draft.target) && (task?.id === draft.target || linked === draft.target)
  const taskName = task?.name && isTarget ? `task «${task.name}»` : null
  const target =
    clickUpMessagePlace(draft, context.targetName) ?? context.targetName ?? taskName ?? draft.target
  const inThread = readInputString(draft.call?.toolInput, 'thread_ts')
  const thread = inThread
    ? context.replyingTo
      ? `in a thread, replying to ${context.replyingTo}`
      : 'in a thread'
    : null
  return [
    [draft.title, target ? `→ ${target}` : null].filter(Boolean).join(' '),
    thread,
    fromLabel(context.chatName ?? null, lastPathSegment(draft.call?.cwd))
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Custom build (approve-slack-place): a place line starts with this mark and nothing else does — a
 *  head starts with the draft's title, the message comes after the head. */
const PLACE_MARK = '📍 '
const UNKNOWN = ' — Slack could not name it'

/** The two ways a DM is named: `DM with Name` (Slack), `DM Name` (the scout). */
function dmPerson(name: string): string | null {
  return /^DM (?:with )?(.+)$/.exec(name)?.[1]?.trim() || null
}

/**
 * Custom build (approve-slack-place): where a Slack message lands, for the card's first line —
 * `📍 DM: Name`, `📍 Thread in #channel: Name`, `📍 Channel #channel`, `📍 Unknown place: <id>`. Built
 * from the call's own target and thread_ts, named by Slack (or the scout) from those ids — never from
 * what the agent says it is doing. Null for anything that is not a Slack call with a target.
 */
export function outgoingSlackPlace(
  draft: PulseDraft,
  context: OutgoingApprovalContext = {}
): string | null {
  const call = draft.call
  if (!call || !/slack/i.test(call.service) || !draft.target) {
    return null
  }
  const ids = draft.target.split(',').map((id) => id.trim())
  const named = context.targetName?.trim() || null
  const inThread = Boolean(readInputString(call.toolInput, 'thread_ts'))
  const place = (line: string): string => `${PLACE_MARK}${line}`
  if (!named || named === 'a direct message' || named === ids.join(', ')) {
    return place(`Unknown place: ${draft.target}${UNKNOWN}`)
  }
  if (ids.length > 1) {
    return place(`To: ${named}`)
  }
  const person = dmPerson(named)
  if (person) {
    return place(inThread ? `DM: ${person}, in a thread` : `DM: ${person}`)
  }
  if (named === 'a group DM') {
    return place(inThread ? 'Group DM, in a thread' : 'Group DM')
  }
  // Why: the scout keeps a channel's bare name, Slack's lookup gives `#name`.
  const channel = named.startsWith('#') ? named : `#${named}`
  if (!inThread) {
    return place(`Channel ${channel}`)
  }
  return place(
    context.threadAuthor ? `Thread in ${channel}: ${context.threadAuthor}` : `Thread in ${channel}`
  )
}

/** Custom build (approve-slack-place): the place once the owner moved a top-level message into a
 *  thread on the card — the stored line still says `Channel #x`. */
export function outgoingPlaceInPickedThread(
  place: string | null,
  threadPicked: boolean
): string | null {
  return place && threadPicked
    ? place.replace(`${PLACE_MARK}Channel `, `${PLACE_MARK}Thread in `)
    : place
}

/** Custom build (approve-slack-place): the card body is `[📍 place]\n<head>\n<full text>`; a card from
 *  before the place line, or one that is not a Slack message, has no place. */
export function splitOutgoingApprovalBody(body: string | null): {
  place: string | null
  head: string
  text: string
} {
  const value = body ?? ''
  const first = value.indexOf('\n')
  const place = first !== -1 && value.startsWith(PLACE_MARK) ? value.slice(0, first) : null
  const rest = place === null ? value : value.slice(first + 1)
  const newline = rest.indexOf('\n')
  return newline === -1
    ? { place, head: rest, text: '' }
    : { place, head: rest.slice(0, newline), text: rest.slice(newline + 1) }
}

/** Body holds the whole text: the owner approves what they read, so it is never clipped here. */
export function outgoingApprovalBellItem(
  draft: PulseDraft,
  context?: OutgoingApprovalContext
): PulseBellInput {
  return {
    kind: OUTGOING_APPROVAL_BELL_KIND,
    title: 'Approve an outgoing action',
    // Why: a name with a line break would split the place or head into the text the owner edits.
    body: [
      ...[outgoingSlackPlace(draft, context), outgoingApprovalHead(draft, context)]
        .filter((line): line is string => line !== null)
        .map((line) => line.replace(/\s*[\r\n]+\s*/g, ' ')),
      draft.body
    ].join('\n'),
    urgency: 'urgent',
    refKind: 'draft',
    refId: draft.id,
    actions: [
      { id: OUTGOING_APPROVAL_ACTION.approve, label: 'Approve' },
      ...(draft.call?.editField ? [{ id: OUTGOING_APPROVAL_ACTION.edit, label: 'Edit' }] : []),
      { id: OUTGOING_APPROVAL_ACTION.reject, label: 'Reject' }
    ],
    dedupeKey: `${OUTGOING_APPROVAL_BELL_KIND}:${draft.id}`
  }
}
