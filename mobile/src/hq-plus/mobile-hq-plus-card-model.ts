// Custom build (hq-plus-phone): what a decision card says and offers on the phone — the desktop
// card's question, its buttons' names and hints, where it came from and how it was settled.
import type { HqPlusCard, HqPlusDone } from '../../../src/shared/hq-plus-log'
import { HQ_PLUS_DONE_HANDED_OFF, HQ_PLUS_DONE_IN_CHAT } from '../../../src/shared/hq-plus-log'
import {
  HQ_PLUS_OPEN_CHAT_ACTIONS,
  hqPlusOffers,
  type HqPlusOffered
} from '../../../src/shared/hq-plus-card-offer'
import {
  hqPlusSourceUrl,
  hqPlusSourceWords,
  type HqPlusTranslate
} from '../../../src/shared/hq-plus-card-words'
import type { HqPlusLook } from '../../../src/shared/hq-plus-kinds'
import { hqSourceService, type HqSourceService } from '../../../src/shared/hq-source-link'
import { HQ_FIX_NOW_DONE_PREFIX } from '../../../src/shared/hq-fix-now'
import { HQ_REPORT_FOLDERS } from '../../../src/shared/hq-reports'
import { hqPlusLedgerOnly } from '../../../src/shared/hq-plus-ledger-cards'
import { clock } from './hqp-clock'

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

const SOURCE_LABEL: Readonly<Record<HqSourceService, string>> = {
  slack: 'Slack',
  clickup: 'ClickUp',
  gmail: 'Gmail',
  gitlab: 'GitLab'
}

/** The Slack thread, ClickUp task or mail a card came from. */
export function hqpSourceLink(card: HqPlusCard): { url: string; label: string } | null {
  const raw = hqPlusSourceUrl(card)
  if (!raw) {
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

/** What only the Mac's window can do: its chat picker and the chats that fix a Codex review. */
const MAC_ONLY: ReadonlySet<HqPlusOffered['act']> = new Set(['route', 'codex-fix'])

/** The card the owner answers: in a conversation, the part that most wants them. */
export function hqpActingCard(card: HqPlusCard): HqPlusCard {
  const parts = card.conversation?.parts ?? []
  return (
    (card.inbox ? parts.find((part) => part.inbox?.id === card.inbox?.id) : undefined) ??
    parts.at(-1) ??
    card
  )
}

/** Why no pane: only the Mac can write into a terminal. */
export const hqpCanReply = (card: HqPlusCard): boolean =>
  card.open && card.type === 'move' && Boolean(card.job || card.address || card.sessionId)

/** The chat opens here when the phone lists it, else in the Mac's window when its bell item can. */
function toChatOf(card: HqPlusCard, chat: boolean, t: HqPlusTranslate): HqPlusOffered[] {
  const onMac = card.inbox?.actions.some((action) => HQ_PLUS_OPEN_CHAT_ACTIONS.has(action.id))
  const button = { id: 'to-chat', label: t('auto.hqPlus.toChat', 'To chat'), ghost: true }
  return chat || onMac
    ? [
        {
          ...button,
          act: 'to-chat',
          value: '',
          hint: chat ? undefined : 'Opens the chat on the Mac'
        }
      ]
    : []
}

/** Custom build (phone-report-accept): every proposal accepted, in the words the Mac's button sends. */
function acceptOf(proposals: readonly number[], t: HqPlusTranslate): HqPlusOffered[] {
  return proposals.length > 0
    ? [
        {
          id: 'accept',
          act: 'reply',
          value: proposals.map((number) => `${number} да`).join(', '),
          label: t('auto.hqPlus.report.accept', 'Accept {{numbers}}', {
            numbers: proposals.join(', ')
          })
        }
      ]
    : []
}

/** The buttons a card shows on the phone: the Mac's, then where it came from and its chat. */
export function hqpCardButtons(
  card: HqPlusCard,
  look: HqPlusLook,
  chat: boolean,
  t: HqPlusTranslate,
  /** A report's, read from its file. */
  proposals: readonly number[] = []
): HqPlusOffered[] {
  // Custom build (hq-ledger-sources): an MR or a mail thread no other card stands for.
  if (hqPlusLedgerOnly(card)) {
    if (!card.open) {
      return []
    }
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
      ...toChatOf(card, chat, t),
      { id: 'done', act: 'conversation-done', value: '', label: 'Done', ghost: true }
    ]
  }
  const source = hqPlusSourceUrl(card)
  const offered = hqPlusOffers(card, look, {
    canReply: hqpCanReply(card),
    reportPath: hqpReportPath(card)?.path ?? null,
    t
  }).flatMap((button): HqPlusOffered[] =>
    MAC_ONLY.has(button.act)
      ? []
      : [
          chat && button.act === 'bell' && HQ_PLUS_OPEN_CHAT_ACTIONS.has(button.value)
            ? { ...button, act: 'to-chat' }
            : button
        ]
  )
  const accept = card.open && card.type === 'report' ? acceptOf(proposals, t) : []
  return [
    ...offered.filter(({ act }) => act !== 'open-report'),
    ...accept,
    ...offered.filter(({ act }) => act === 'open-report'),
    ...(source
      ? [
          {
            id: 'source',
            act: 'open-link' as const,
            value: source,
            label: `${hqPlusSourceWords(source, t)} ↗`,
            ghost: true
          }
        ]
      : []),
    ...(card.open ? toChatOf(card, chat, t) : [])
  ]
}
