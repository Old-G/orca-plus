// Custom build (hq-plus-phone): what a decision card says and offers on the phone — the desktop
// card's question, its buttons' names and hints, where it came from and how it was settled.
import type { HqPlusCard, HqPlusDone } from '../../../src/shared/hq-plus-log'
import {
  HQ_PLUS_DONE_HANDED_OFF,
  HQ_PLUS_DONE_IN_CHAT,
  HQ_PLUS_QUESTION_LINE,
  hqPlusChoices
} from '../../../src/shared/hq-plus-log'
import type { HqPlusLook } from '../../../src/shared/hq-plus-kinds'
import { PULSE_BELL_ACTION } from '../../../src/shared/pulse-bell'
import { hqSourceService, type HqSourceService } from '../../../src/shared/hq-source-link'
import { readHqSlackRequestRef } from '../../../src/shared/hq-slack-request-bell'
import {
  HQ_WAITING_REPLY_ACTION,
  readHqWaitingReplyRef
} from '../../../src/shared/hq-waiting-reply-bell'
import { HQ_FIX_NOW_DONE_PREFIX } from '../../../src/shared/hq-fix-now'
import { HQ_REPORT_FOLDERS } from '../../../src/shared/hq-reports'
import { hqPlusLedgerOnly } from '../../../src/shared/hq-plus-ledger-cards'
import { HQ_JOB_UNDO } from '../../../src/shared/hq-journal'
import { clock } from './hqp-clock'

export type HqpCardAction = { id: string; label: string; hint?: string; ghost?: boolean }

/** Buttons that open the card's chat: the phone opens it here, not in the Mac's window. */
export const HQP_OPEN_CHAT_ACTIONS: ReadonlySet<string> = new Set([
  HQ_WAITING_REPLY_ACTION.open,
  PULSE_BELL_ACTION.open
])

const INBOX_ACTION_LABEL: Readonly<Record<string, string>> = {
  'slack-do': 'To work',
  'intake-open': 'To work',
  'slack-answer': 'Reply',
  'slack-review': 'Investigate'
}

const DONE_ACTION: Readonly<Record<string, string>> = {
  open: 'opened',
  dismiss: 'not now',
  seen: 'got it',
  done: 'done',
  'fix-now': 'fixing chats opened',
  'wait-rule': 'left to the evening rule',
  review: 'handed to an HQ chat',
  accept: 'proposals accepted',
  approve: 'sent',
  reject: 'rejected',
  edit: 'edited and sent'
}

export function hqpDoneLabel(done: HqPlusDone): string {
  if (done.by === 'reply') {
    const text = done.text.length > 80 ? `${done.text.slice(0, 78)}…` : done.text
    return `you: «${text}» · ${clock(done.at)}`
  }
  if (done.by === 'status') {
    return done.status === 'superseded'
      ? 'a newer report came'
      : done.status === HQ_PLUS_DONE_IN_CHAT
        ? 'answered in the chat'
        : done.status === HQ_PLUS_DONE_HANDED_OFF
          ? 'a new chat took it over'
          : done.status === 'dropped'
            ? 'dropped'
            : 'closed'
  }
  if (done.action?.startsWith(HQ_FIX_NOW_DONE_PREFIX)) {
    return done.action.slice(HQ_FIX_NOW_DONE_PREFIX.length)
  }
  const label = (done.action ? DONE_ACTION[done.action] : undefined) ?? 'decided'
  return done.at ? `${label} · ${clock(done.at)}` : label
}

/** The question a turn ends on, else its title — as the desktop card shows it. */
export function hqpQuestionOf(card: HqPlusCard): string {
  // Custom build (hq-ledger-feed): a conversation leads with its gist; its lines are the body.
  if (card.type === 'conversation') {
    return card.title
  }
  if (card.report?.ask) {
    return card.report.ask
  }
  if (card.job && card.report?.learned) {
    return card.report.learned
  }
  const lines = (card.body ?? '').split('\n').map((line) => line.replace(/\*\*/g, '').trim())
  return lines.toReversed().find((line) => HQ_PLUS_QUESTION_LINE.test(line)) ?? card.title
}

export function hqpChoices(card: HqPlusCard): string[] {
  return card.report?.options.length ? card.report.options : hqPlusChoices(card.body)
}

/** The bell buttons a card offers, named as on the desktop; a person's answer says what each does. */
export function hqpInboxActions(card: HqPlusCard, look: HqPlusLook): HqpCardAction[] {
  const actions = card.inbox?.actions ?? []
  if (card.type === 'reply') {
    const author = readHqWaitingReplyRef(card.inbox?.refId ?? null)?.author ?? 'the person'
    return actions.map((action) => {
      switch (action.id) {
        case HQ_WAITING_REPLY_ACTION.deliver:
          return {
            id: action.id,
            label: 'Send answer to chat',
            hint: `Sends ${author}’s answer to the chat that asked, and the chat carries on with it`
          }
        case HQ_WAITING_REPLY_ACTION.open:
          return { id: action.id, label: 'Open chat' }
        case HQ_WAITING_REPLY_ACTION.skip:
          return { id: action.id, label: action.label, ghost: true }
        default:
          return action
      }
    })
  }
  if (look.kind !== 'inbox') {
    return actions.map((action) =>
      action.id === PULSE_BELL_ACTION.dismiss ? { ...action, ghost: true } : action
    )
  }
  const picked = actions.flatMap((action) => {
    const label = INBOX_ACTION_LABEL[action.id]
    return label ? [{ id: action.id, label }] : []
  })
  return picked.length > 0 ? picked : actions
}

/** A word beside the badges: which report, what the person wants from the owner. */
export function hqpNoteOf(card: HqPlusCard, reportFolder: string | null): string | null {
  if (card.type === 'report') {
    return reportFolder
  }
  if (card.type !== 'bell') {
    return null
  }
  const ask = readHqSlackRequestRef(card.inbox?.refId ?? null)?.kind
  return ask === 'answer' ? 'wants your answer' : ask === 'do' ? 'asks you to do it' : null
}

function linkOfRef(refId: string | null): string | null {
  try {
    const parsed: unknown = refId ? JSON.parse(refId) : null
    const raw: unknown =
      parsed && typeof parsed === 'object'
        ? (Reflect.get(parsed, 'link') ?? Reflect.get(parsed, 'permalink'))
        : null
    return typeof raw === 'string' ? raw : null
  } catch {
    return null
  }
}

const SOURCE_LABEL: Readonly<Record<HqSourceService, string>> = {
  slack: 'Slack',
  clickup: 'ClickUp',
  gmail: 'Gmail',
  gitlab: 'GitLab'
}

/** The Slack thread, ClickUp task or mail a card came from. */
export function hqpSourceLink(card: HqPlusCard): { url: string; label: string } | null {
  const raw = linkOfRef(card.inbox?.refId ?? null) ?? card.entry?.links[0]?.url ?? null
  if (!raw || !raw.startsWith('https://')) {
    return null
  }
  const service = hqSourceService(raw)
  return { url: raw, label: `${service ? SOURCE_LABEL[service] : 'Link'} ↗` }
}

/** A report card's file under HQ, when its bell item names one. */
export function hqpReportPath(card: HqPlusCard): { path: string; folder: string } | null {
  const path = card.inbox?.refId ?? null
  const folder = path?.split('/').at(-2) ?? null
  return path && folder && HQ_REPORT_FOLDERS.some((known) => known === folder)
    ? { path, folder }
    : null
}

/** One button of a card; `act` says what a press does, `value` what it says or opens. */
export type HqpOffered = {
  id: string
  act:
    | 'reply'
    | 'to-chat'
    | 'done'
    | 'skip'
    | 'wait'
    | 'bell'
    | 'open-report'
    | 'open-link'
    | 'conversation-done'
  value: string
  label: string
  hint?: string
  main?: boolean
  ghost?: boolean
  /** Nothing here can carry it out. */
  off?: boolean
}

function decisionsOf(card: HqPlusCard, look: HqPlusLook, chat: boolean): HqpOffered[] {
  if (!card.open) {
    return !card.done && card.job && card.report?.learned
      ? [{ id: 'undo', act: 'reply', value: HQ_JOB_UNDO, label: 'Undo', ghost: true }]
      : []
  }
  const openChat: HqpOffered[] = chat
    ? [{ id: 'to-chat', act: 'to-chat', value: '', label: 'Open chat' }]
    : []
  // Custom build (hq-ledger-sources): an MR or a mail thread no other card stands for.
  if (hqPlusLedgerOnly(card)) {
    const link = card.conversation?.link?.startsWith('https://') ? card.conversation.link : null
    const yours = card.conversation?.ledgerState === 'you'
    return [
      ...(link
        ? [
            {
              id: 'open',
              act: 'open-link' as const,
              value: link,
              label: 'Open ↗',
              main: yours,
              ghost: !yours
            }
          ]
        : []),
      { id: 'done', act: 'conversation-done', value: '', label: 'Done', ghost: true }
    ]
  }
  if (card.type === 'move') {
    return [
      ...hqpChoices(card).map((choice, index) => ({
        id: `choice-${index}`,
        act: 'reply' as const,
        value: choice,
        label: choice,
        main: index === 0,
        off: !card.address
      })),
      ...openChat,
      ...(card.inbox
        ? [{ id: 'got-it', act: 'done' as const, value: 'seen', label: 'Got it', ghost: true }]
        : card.entry?.status === 'open'
          ? [{ id: 'skip', act: 'skip' as const, value: '', label: 'Skip', ghost: true }]
          : [])
    ]
  }
  if (card.type === 'wait') {
    return [
      { id: 'wait-done', act: 'wait', value: 'resolved', label: 'Done', main: true },
      { id: 'wait-drop', act: 'wait', value: 'cancelled', label: 'Not needed', ghost: true }
    ]
  }
  if (card.type === 'report') {
    const report = hqpReportPath(card)
    // Why: read on the phone, the report leaves «Waiting on you» there too, as Done does on the Mac.
    return [
      ...(report
        ? [
            {
              id: 'open-report',
              act: 'open-report' as const,
              value: report.path,
              label: 'Open report',
              main: true
            }
          ]
        : []),
      {
        id: 'seen',
        act: 'done',
        value: 'seen',
        label: 'Done',
        main: !report,
        ghost: report !== null,
        off: !card.inbox
      }
    ]
  }
  if (!card.inbox || card.type === 'approve') {
    return []
  }
  return [
    ...hqpInboxActions(card, look).map((action, index): HqpOffered => ({
      ...action,
      act: chat && HQP_OPEN_CHAT_ACTIONS.has(action.id) ? 'to-chat' : 'bell',
      value: action.id,
      main: index === 0
    })),
    ...(look.kind === 'inbox'
      ? [{ id: 'queue-done', act: 'done' as const, value: 'done', label: 'Done', ghost: true }]
      : [])
  ]
}

/** The buttons a card shows on the phone, with where it came from at the end. */
export function hqpCardButtons(card: HqPlusCard, look: HqPlusLook, chat: boolean): HqpOffered[] {
  const source = hqPlusLedgerOnly(card) ? null : hqpSourceLink(card)
  return [
    ...decisionsOf(card, look, chat),
    ...(source
      ? [
          {
            id: 'source',
            act: 'open-link' as const,
            value: source.url,
            label: source.label,
            ghost: true
          }
        ]
      : [])
  ]
}
