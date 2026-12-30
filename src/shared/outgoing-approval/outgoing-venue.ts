// Custom build (outgoing-venue): where else a held message could go — the ClickUp task it is about
// instead of Slack, Slack instead of a task comment, or a thread this chat already has in the channel —
// offered on the card for the owner to pick. Nothing moves on its own.
import { readInputString } from './outgoing-action'
import type { OutgoingTaskRef } from './outgoing-footer'
import type { PulseDecision, PulseDraft, PulsePerson, PulseWaiting } from '../pulse-types'
import { parseSlackThreadRef } from '../hq-waiting-replies'

export type OutgoingMove =
  | { to: 'clickup'; task: OutgoingTaskRef }
  | { to: 'slack'; task: OutgoingTaskRef | null }

export type OutgoingThreadChoice = {
  ts: string
  /** When the thread started or was last written in, ms. */
  at: number
  /** A few words of what was said there. */
  said: string
}

const SAID_MAX = 60
const THREADS_MAX = 3
// Why: past a week a thread is a new conversation, not one to continue.
const THREAD_AGE_MS = 7 * 24 * 60 * 60_000

function isSlackMessage(draft: PulseDraft): boolean {
  const call = draft.call
  return Boolean(
    call && /slack/i.test(call.service) && /\b(send|reply|schedule)\b/.test(call.operation)
  )
}

function isClickUpComment(draft: PulseDraft): boolean {
  const call = draft.call
  return Boolean(
    call && /clickup/i.test(call.service) && /\bcreate\b.*\bcomment\b/.test(call.operation)
  )
}

export function outgoingMove(draft: PulseDraft, task: OutgoingTaskRef | null): OutgoingMove | null {
  if (isSlackMessage(draft) && task) {
    return { to: 'clickup', task }
  }
  return isClickUpComment(draft) ? { to: 'slack', task } : null
}

function quoted(text: string): string {
  return `"""\n${text.replaceAll('"""', '"​""')}\n"""`
}

/** The one person a moved message is for, with the id it is sent to on each side. */
export type OutgoingAddressee = { name: string; slackUserId: string; clickupUserId: string }

type AddresseeSources = {
  people: readonly Pick<PulsePerson, 'name' | 'slackUserId' | 'clickupUserId'>[]
  /** Whose DM a `D…` channel is; null when that is not certain. */
  slackDmPeer: (channelId: string) => string | null
}

const SLACK_MENTION = /<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g
const CLICKUP_MENTION = /\[@?([^\]]*)\]\(#user_mention#(\d+)\)/g
const ANY_CLICKUP_MENTION = /#\w*mention#[\w-]*/g
const mentionOf = (clickupUserId: string): string => `#user_mention#${clickupUserId}`

// Why a closed list: any other field (assignee, notify_all, the comment it answers) may bring in people
// the text does not name.
const SOURCE_FIELDS = {
  slack: new Set(['channel_id', 'message', 'thread_ts', 'reply_broadcast']),
  clickup: new Set(['entity_id', 'entity_type', 'comment_text', 'workspace_id'])
}
// Why: written as code or escaped, a mention calls nobody.
const LITERAL_TEXT = /[`\\]|^(?: {4}|\t)/m
const SLACK_GROUP_MENTION = /<!/

/** Whom the owner sends to by moving `text`; null unless the call names exactly one known person. */
export function outgoingAddressee(
  draft: PulseDraft,
  text: string,
  { people, slackDmPeer }: AddresseeSources
): OutgoingAddressee | null {
  const slack = isSlackMessage(draft)
  const target = draft.target?.trim() ?? ''
  const mentioned = slack
    ? [...text.matchAll(SLACK_MENTION)].map((match) => match[1])
    : (text.match(ANY_CLICKUP_MENTION) ?? [])
  const fields = Object.keys(draft.call?.toolInput ?? {})
  const known = SOURCE_FIELDS[slack ? 'slack' : 'clickup']
  if (
    fields.some((field) => !known.has(field)) ||
    (mentioned.length > 0 && LITERAL_TEXT.test(text))
  ) {
    return null
  }
  let ids = [...new Set(mentioned)]
  if (slack && /^[UW][A-Z0-9]+$/.test(target)) {
    ids = [target]
  } else if (slack && /^D[A-Z0-9]+$/.test(target)) {
    ids = [slackDmPeer(target) ?? '']
  } else if (slack && (fields.includes('thread_ts') || SLACK_GROUP_MENTION.test(text))) {
    // Why: in a channel a thread is read by whoever is in it, and <!here> calls everyone.
    return null
  }
  const person = people.find(
    (one) =>
      (slack ? one.slackUserId : one.clickupUserId && mentionOf(one.clickupUserId)) === ids[0]
  )
  return ids.length === 1 && person?.slackUserId && person.clickupUserId
    ? { name: person.name, slackUserId: person.slackUserId, clickupUserId: person.clickupUserId }
    : null
}

/** The approved text as it goes to the new place, whole: Orca+ adds the mention or the task link
 *  itself, so the agent has nothing to change. Null when it would also call somebody else. */
export function outgoingMovedText(
  move: OutgoingMove,
  text: string,
  to: OutgoingAddressee
): string | null {
  if (move.to === 'slack') {
    const said = text.replace(CLICKUP_MENTION, '$1')
    const link = move.task?.url
    return link && !said.includes(link) ? `${said.trimEnd()}\n${link}` : said
  }
  const mention = `[@${to.name.replace(/[[\]()]/g, '')}](${mentionOf(to.clickupUserId)})`
  const said = text.replace(SLACK_MENTION, (raw, id: string) =>
    id === to.slackUserId ? mention : raw
  )
  const called = said.match(ANY_CLICKUP_MENTION) ?? []
  if (called.some((one) => one !== mentionOf(to.clickupUserId))) {
    return null
  }
  return called.length > 0 ? said : `${mention} ${said}`
}

const NO_CARD =
  'Change nothing in it: only this exact text goes without a second Approve. The text:'
const OWN_CARD =
  'Orca+ could not tell for certain whom it is for, so your message gets its own Approve card. The text:'

/** What the agent is told instead of running the call: send the text where the owner chose. With
 *  `ready` the text is final and passes without a card; without it the agent addresses it itself. */
export function outgoingMoveReason(
  move: OutgoingMove,
  text: string,
  ready: { to: OutgoingAddressee; text: string } | null
): string {
  if (move.to === 'clickup') {
    const where = move.task.url ? `${move.task.id} (${move.task.url})` : move.task.id
    return [
      `The user chose to ask this in ClickUp task ${where} instead of Slack. Do not send the Slack message.`,
      `Post the text below as a comment on that task with clickup_create_comment (entity_id ${move.task.id}, entity_type task, comment_text and no other field).`,
      ...(ready
        ? [NO_CARD]
        : [
            'Add an @mention of the person it was for as [@Name](#user_mention#<their ClickUp user id from',
            `clickup_resolve_assignees>). Change nothing else in the text. ${OWN_CARD}`
          ]),
      quoted(ready?.text ?? text)
    ].join('\n')
  }
  const about = move.task
    ? ` Add the task link ${move.task.url ?? move.task.id} so they know what it is about.`
    : ''
  return [
    'The user chose to send this in Slack instead of a ClickUp comment. Do not post the comment.',
    ...(ready
      ? [
          `Send the text below with slack_send_message (channel_id ${ready.to.slackUserId}, message and no other field). ${NO_CARD}`
        ]
      : [
          `Send the text below as a Slack DM to the person it was for (their user id from slack_search_users).${about}`,
          `Change nothing else in the text. ${OWN_CARD}`
        ]),
    quoted(ready?.text ?? text)
  ].join('\n')
}

function said(text: string | null): string {
  const line = (text ?? '').replace(/\s+/g, ' ').trim()
  return line.length > SAID_MAX ? `${line.slice(0, SAID_MAX - 1)}…` : line
}

/** Threads this chat already has in the channel a new top-level Slack message goes to, newest first. */
export function outgoingThreadChoices(
  draft: PulseDraft,
  decisions: readonly PulseDecision[],
  waitings: readonly PulseWaiting[],
  now: number
): OutgoingThreadChoice[] {
  const call = draft.call
  const channel = draft.target?.split(',')[0]?.trim() ?? ''
  if (!call?.agentSessionId || !isSlackMessage(draft) || !/^[CG]/.test(channel)) {
    return []
  }
  if (readInputString(call.toolInput, 'thread_ts')) {
    return []
  }
  const threads = new Map<string, OutgoingThreadChoice>()
  const add = (ts: string, at: number, text: string | null): void => {
    const known = threads.get(ts)
    if (now - at <= THREAD_AGE_MS && (!known || known.at < at)) {
      threads.set(ts, { ts, at, said: said(text) || (known?.said ?? '') })
    }
  }
  for (const decision of decisions) {
    const sent = decision.sentContext
    if (
      decision.outcome !== 'rejected' &&
      sent?.agentSessionId === call.agentSessionId &&
      sent.threadTs &&
      sent.targetId?.split(',')[0]?.trim() === channel
    ) {
      add(sent.threadTs, decision.decidedAt, decision.body)
    }
  }
  for (const waiting of waitings) {
    const thread = parseSlackThreadRef(waiting.sourceRef)
    if (waiting.agentSessionId === call.agentSessionId && thread?.channel === channel) {
      add(thread.threadTs, waiting.createdAt, waiting.title)
    }
  }
  return [...threads.values()].sort((a, b) => b.at - a.at).slice(0, THREADS_MAX)
}
