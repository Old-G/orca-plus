/* eslint-disable max-lines -- Why: custom build (agent-permission) adds the permission buttons; the file was past the limit already, split it when it next grows */
// Custom build (hq-plus-ui): one decision in HQ+'s log — the agent's question, a held message, a
// person's answer, a wait on the owner or a new report. Open while it waits; once decided it folds to
// two lines that say what was chosen, and opens again on a click.
import { hqPlusStamp, slackTsAt } from '../../../../../shared/hq-plus-stamp'
import { useRef, useState } from 'react'
import {
  HQ_PLUS_DONE_HANDED_OFF,
  HQ_PLUS_DONE_IN_CHAT,
  HQ_PLUS_QUESTION_LINE,
  hqPlusChoices,
  type HqPlusCard as Card,
  type HqPlusDone
} from '../../../../../shared/hq-plus-log'
import { HQ_JOB_UNDO } from '../../../../../shared/hq-journal'
import { readPulseBellPaneRef } from '../../../../../shared/pulse-bell'
import {
  HQ_PERMISSION_JOURNAL_SOURCE,
  HQ_PERMISSION_RESEND_SOURCE,
  HQ_PERMISSION_SENDING_SOURCE
} from '../../../../../shared/pulse-permission'
import { translate } from '@/i18n/i18n'
import { OutgoingApprovalDecision } from '../outgoing-approval/OutgoingApprovalCard'
import { runPulseBellAction } from '../pulse-bell/pulse-bell-actions'
import { useHqPlusCardChat } from './use-hq-plus-card-chat'
import { hqPlusChatCardOf } from './hq-plus-chat-card'
import { useHqPlusClickUpReply } from './use-hq-plus-clickup-reply'
import {
  PULSE_BELL_ACTION,
  PULSE_BELL_KIND,
  readHandoffBellOfferId
} from '../../../../../shared/pulse-bell'
import { launchClaudeHandoffOffer } from '@/app-shell/use-claude-handoff-offers'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import {
  closeHqPlusWait,
  hqPlusReportOf,
  markHqPlusDone,
  sendHqPlusAgentDraft,
  answerHqPlusPermission,
  settleHqPlusAgentDraft,
  skipHqPlusOwner,
  replyOnHqPlusCard,
  sendHqPlusOwnerWords,
  tellHqPlusDraftingAgent,
  type HqPlusResult
} from './hq-plus-actions'
import {
  HQ_CARD_SENDING,
  heldHqDrafts,
  hqCardsWatched,
  refuseSecondHqAnswer,
  trackHqCard
} from './hq-card-settling'
import { toast } from 'sonner'
import { HqPlusReportCard } from './HqPlusReportBody'
import type { HqPlusLook } from '../../../../../shared/hq-plus-kinds'
import { readHqSlackRequestRef } from '../../../../../shared/hq-slack-request-bell'
import { HqPlusText } from './HqPlusText'
import { HqPlusBrainLink } from './HqPlusBrainLink'
import { hqPlusSettleKey } from '../../../../../shared/hq-plus-settled'
import { hqPlusSaid } from '../../../../../shared/hq-plus-said'
import { HqPlusComposer } from './HqPlusComposer'
import { HQ_FIX_NOW_DONE_PREFIX } from '../../../../../shared/hq-fix-now'
import { useHqPlusDraftLink } from './use-hq-plus-draft-link'
import { hqPlusSourceLabel } from './hq-plus-source-label'
import type { HqPlusLinkClick } from './hq-plus-link-open'
import type { HqPlusChatRef } from './HqPlusChatName'
import { HqPlusOgeHint } from './HqPlusOgeHint'
import {
  HqPlusCardFold,
  HqPlusCardHead,
  HqPlusCardShell,
  HqPlusCardSource,
  hqPlusSourceButton,
  useHqPlusRun,
  type HqPlusCardButton
} from './HqPlusCardShell'
import {
  HQ_WAITING_REPLY_ACTION,
  readHqWaitingReplyRef
} from '../../../../../shared/hq-waiting-reply-bell'

/** Custom build (hq-plus-instant): the words of an answer on its way, for a card that comes back. */
const replyDrafts = heldHqDrafts<string>()

const DONE_ACTION: Record<string, [string, string]> = {
  open: ['auto.hqPlus.done.open', 'opened'],
  dismiss: ['auto.hqPlus.done.dismiss', 'not now'],
  seen: ['auto.hqPlus.done.seen', 'got it'],
  'fix-now': ['auto.hqPlus.done.fixNow', 'fixing chats opened'],
  'wait-rule': ['auto.hqPlus.done.waitRule', 'left to the evening rule'],
  review: ['auto.hqPlus.done.review', 'handed to an HQ chat'],
  accept: ['auto.hqPlus.done.accept', 'proposals accepted'],
  approve: ['auto.hqPlus.done.approve', 'sent'],
  reject: ['auto.hqPlus.done.reject', 'rejected'],
  edit: ['auto.hqPlus.done.edit', 'edited and sent'],
  // Custom build (hq-plus-cards): a person's answer says what became of it.
  [HQ_WAITING_REPLY_ACTION.deliver]: ['auto.hqPlus.done.replyDeliver', 'sent to the chat'],
  [HQ_WAITING_REPLY_ACTION.skip]: [
    'auto.hqPlus.done.replySkip',
    'skipped, the chat did not get it'
  ],
  [HQ_WAITING_REPLY_ACTION.open]: ['auto.hqPlus.done.replyOpen', 'opened the chat'],
  [HQ_WAITING_REPLY_ACTION.close]: ['auto.hqPlus.done.replyClose', 'waiting closed'],
  gone: ['auto.hqPlus.done.gone', 'closed'],
  done: ['auto.hqPlus.done.done', 'done'],
  sent: ['auto.hqPlus.done.sent', 'sent to the chat'],
  'router-sent': ['auto.hqPlus.done.routerSent', 'the chat took it'],
  skipped: ['auto.hqPlus.done.skipped', 'skipped'],
  [HQ_CARD_SENDING]: ['auto.hqPlus.done.sending', '… sending']
}

const BELL_LABEL: Record<string, string> = {
  'slack-request': 'Slack request',
  'hq-intake': 'to work, from Slack',
  'claude-chat-limit': 'Claude limit',
  'claude-auth-stop': 'Claude sign-in',
  'claude-connector-gap': 'Claude connectors',
  'keychain-lockout': 'Keychain',
  handoff: 'handoff ready'
}

function clock(at: number | null): string {
  return at ? hqPlusStamp(at) : ''
}

export function hqPlusDoneLabel(done: HqPlusDone): string {
  if (done.by === 'reply') {
    return translate('auto.hqPlus.done.reply', 'you: «{{text}}» · {{at}}', {
      text: done.text.length > 80 ? `${done.text.slice(0, 78)}…` : done.text,
      at: clock(done.at)
    })
  }
  if (done.by === 'status') {
    if (done.status === 'not-now') {
      return translate('auto.hqPlus.done.notNow', 'not now · back tomorrow')
    }
    if (done.status === 'superseded') {
      return translate('auto.hqPlus.done.superseded', 'a newer report came')
    }
    if (done.status === HQ_PLUS_DONE_IN_CHAT) {
      return translate('auto.hqPlus.done.inChat', 'answered in the chat')
    }
    if (done.status === HQ_PLUS_DONE_HANDED_OFF) {
      return translate('auto.hqPlus.done.handedOff', 'a new chat took it over')
    }
    return done.status === 'dropped'
      ? translate('auto.hqPlus.done.dropped', 'dropped')
      : translate('auto.hqPlus.done.closed', 'closed')
  }
  // Custom build (hq-fix-now-all): «Fix now» keeps what it opened and what was already handled.
  if (done.action?.startsWith(HQ_FIX_NOW_DONE_PREFIX)) {
    return done.action.slice(HQ_FIX_NOW_DONE_PREFIX.length)
  }
  const known = done.action ? DONE_ACTION[done.action] : undefined
  const label = known
    ? translate(known[0], known[1])
    : translate('auto.hqPlus.done.decided', 'decided')
  return done.at ? `${label} · ${clock(done.at)}` : label
}

/** Custom build (agent-permission): a decided request says the chat has yet to get the answer. */
export function hqPlusSendingLabel(card: Card): string | null {
  if (!card.done || card.entry?.source !== HQ_PERMISSION_SENDING_SOURCE) {
    return null
  }
  return card.entry.status === 'dropped'
    ? translate(
        'auto.hqPlus.permission.rejectedSending',
        'Rejected, the chat gets it when it is free'
      )
    : translate(
        'auto.hqPlus.permission.approvedSending',
        'Approved, the chat gets it when it is free'
      )
}

export function hqPlusCardDoneLabel(card: Card): string | null {
  return hqPlusSendingLabel(card) ?? (card.done ? hqPlusDoneLabel(card.done) : null)
}

/** The question a turn ends on, else its title. */
function questionOf(card: Card): string {
  // Custom build (hq-plus-cards): a person's answer reads as who answered what.
  const answer = card.type === 'reply' ? readHqWaitingReplyRef(card.inbox?.refId ?? null) : null
  if (answer) {
    return hqPlusSaid(answer.reply, answer.author).text || answer.question
  }
  if (card.report?.ask) {
    return card.report.ask
  }
  if (card.job && card.report?.learned) {
    return card.report.learned
  }
  const lines = (card.body ?? '').split('\n').map((line) => line.replace(/\*\*/g, '').trim())
  const asked = lines.toReversed().find((line) => HQ_PLUS_QUESTION_LINE.test(line))
  return asked ?? card.title
}

// Custom build (hq-plus-ui-v2): a request offers the mockup's set — To work, Reply — and «Not now» below.
const INBOX_ACTION_LABEL: Readonly<Record<string, string>> = {
  'slack-do': 'To work',
  'intake-open': 'To work',
  'slack-answer': 'Reply',
  'slack-review': 'Investigate'
}

function inboxSourceUrl(refId: string | null): string | null {
  // Why (T20): skips the throw a plain-id ref costs on every render.
  if (!refId?.trimStart().startsWith('{')) {
    return null
  }
  let parsed: unknown = null
  try {
    parsed = refId ? JSON.parse(refId) : null
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') {
    return null
  }
  const raw: unknown = Reflect.get(parsed, 'link') ?? Reflect.get(parsed, 'permalink')
  return typeof raw === 'string' ? raw : null
}

/**
 * Custom build (hq-plus-ui-v5): the Slack thread, ClickUp task or mail a card came from — an inbox
 * item's own link, its scout draft's message, else the first link its journal row keeps.
 */
function hqPlusSourceLink(
  card: Card,
  draftUrl: string | null
): { url: string; label: string } | null {
  const raw =
    inboxSourceUrl(card.inbox?.refId ?? null) ?? draftUrl ?? card.entry?.links[0]?.url ?? null
  if (!raw || !raw.startsWith('https://')) {
    return null
  }
  return { url: raw, label: hqPlusSourceLabel(raw) }
}

/** HQ+'s own button on a person's answer: the project and chat picker on the right. */
const REPLY_ROUTE = 'reply-route'

const TO_WORK_ACTIONS: ReadonlySet<string> = new Set(['slack-do', 'intake-open', REPLY_ROUTE])

type CardAction = { id: string; label: string; hint?: string }

/**
 * Custom build (hq-plus-cards): what a person wrote, as reading text — its paragraphs, lists and bold
 * kept, in the body size; a long message folds to a few lines with «Show all».
 */
function HqPlusSaidText({ text }: { text: string }): React.JSX.Element {
  const [all, setAll] = useState(false)
  const paragraphs = text.split(/\n\s*\n/).filter((part) => part.trim())
  const long = text.length > 600 || text.split('\n').length > 9
  return (
    <>
      <div className="hqp-said" data-folded={long && !all ? 'true' : undefined}>
        {paragraphs.map((part, index) => (
          <p key={index}>
            <HqPlusText text={part} />
          </p>
        ))}
      </div>
      {long ? (
        <button type="button" className="hqp-said-more" onClick={() => setAll(!all)}>
          {all
            ? translate('auto.hqPlus.said.less', 'Show less')
            : translate('auto.hqPlus.said.all', 'Show all')}
        </button>
      ) : null}
    </>
  )
}

/** Custom build (hq-plus-links): a person's answer says what each button does with it. */
function replyActions(card: Card, actions: readonly CardAction[]): CardAction[] {
  const author = readHqWaitingReplyRef(card.inbox?.refId ?? null)?.author ?? ''
  // Custom build (hq-plus-cards): HQ+ alone offers «Close waiting», before Skip; the classic bell keeps its set.
  const skip = actions.findIndex((action) => action.id === HQ_WAITING_REPLY_ACTION.skip)
  // Custom build (hq-plus-cards): «Send to…» picks the project and chat, as «To work» does.
  const route = { id: REPLY_ROUTE, label: translate('auto.hqPlus.reply.route', 'Send to…') }
  const close = {
    id: HQ_WAITING_REPLY_ACTION.close,
    label: translate('auto.hqPlus.reply.close', 'Close waiting')
  }
  // Custom build (hq-card-to-chat): «To chat» opens the asking chat, so HQ+ shows no «Open» beside it.
  const withClose =
    skip === -1
      ? [...actions, route, close]
      : [...actions.slice(0, skip), route, close, ...actions.slice(skip)]
  return withClose.flatMap((action) => {
    switch (action.id) {
      case HQ_WAITING_REPLY_ACTION.deliver:
        return {
          id: action.id,
          label: translate('auto.hqPlus.reply.deliver', 'Send answer to chat'),
          hint: translate(
            'auto.hqPlus.reply.deliverHint',
            'Sends {{author}}’s answer to the chat that asked, and the chat carries on with it',
            { author }
          )
        }
      case HQ_WAITING_REPLY_ACTION.open:
        return []
      case HQ_WAITING_REPLY_ACTION.close:
        return {
          ...action,
          hint: translate(
            'auto.hqPlus.reply.closeHint',
            'The answer is enough: the waiting closes and the chat is not told'
          )
        }
      case HQ_WAITING_REPLY_ACTION.skip:
        return {
          ...action,
          hint: translate('auto.hqPlus.reply.skipHint', 'Closes the answer; the chat never gets it')
        }
      default:
        return action
    }
  })
}

/** Buttons that only show something: the card stays open where it was. */
const OPEN_CHAT_ACTIONS: ReadonlySet<string> = new Set([
  HQ_WAITING_REPLY_ACTION.open,
  PULSE_BELL_ACTION.open
])

/** Custom build (hq-plus-instant): bell answers that only close the card — Dismiss, Skip, Close, Pass
 *  to chat (its delivery may take a while: a closed chat is reopened first). A start, an account
 *  switch or a handoff still waits for its result. */
const INSTANT_BELL_ACTIONS: ReadonlySet<string> = new Set([
  PULSE_BELL_ACTION.dismiss,
  HQ_WAITING_REPLY_ACTION.skip,
  HQ_WAITING_REPLY_ACTION.close,
  HQ_WAITING_REPLY_ACTION.deliver
])

/** Custom build (claude-handoff-launch): HQ+'s own choice on a handoff — the old chat closes or stays. */
const HANDOFF_KEEP = 'handoff-keep'

function handoffActions(actions: readonly CardAction[]): CardAction[] {
  return actions.flatMap((action) =>
    action.id === PULSE_BELL_ACTION.launch
      ? [
          {
            id: action.id,
            label: translate('auto.hqPlus.handoff.closeOld', 'New session, close this chat'),
            hint: translate(
              'auto.hqPlus.handoff.closeOldHint',
              'Starts the new session and closes the old chat, as its × does; History keeps it'
            )
          },
          {
            id: HANDOFF_KEEP,
            label: translate('auto.hqPlus.handoff.keepOld', 'New session, keep this chat')
          }
        ]
      : [action]
  )
}

function inboxActions(card: Card, look: HqPlusLook): CardAction[] {
  const actions = card.inbox?.actions ?? []
  if (card.type === 'reply') {
    return replyActions(card, actions)
  }
  if (card.inbox?.kind === PULSE_BELL_KIND.handoff) {
    return handoffActions(actions)
  }
  if (look.kind !== 'inbox') {
    return actions
  }
  const picked = actions.flatMap((action) => {
    const label = INBOX_ACTION_LABEL[action.id]
    return label
      ? [{ id: action.id, label: translate(`auto.hqPlus.inbox.${action.id}`, label) }]
      : []
  })
  return picked.length > 0 ? picked : actions
}

/** A word beside the badges: which report, what the person wants from the owner. */
function noteOf(card: Card): string | null {
  if (card.type === 'report') {
    return hqPlusReportOf(card)?.folder ?? null
  }
  if (card.type !== 'bell') {
    return null
  }
  const ask = readHqSlackRequestRef(card.inbox?.refId ?? null)?.kind
  if (ask === 'answer') {
    return translate('auto.hqPlus.ask.answer', 'wants your answer')
  }
  if (ask === 'do') {
    return translate('auto.hqPlus.ask.do', 'asks you to do it')
  }
  return BELL_LABEL[card.inbox?.kind ?? ''] ?? null
}

/**
 * Custom build (hq-plus-cards): what a person's answer answers — the owner's own words when the reader
 * found them, else the waiting — under the answer itself, so the card reads without opening Slack.
 */
function HqPlusReplyContext({
  card,
  answer,
  files,
  onFiles
}: {
  card: Card
  answer: NonNullable<ReturnType<typeof readHqWaitingReplyRef>>
  files: number
  onFiles: (() => void) | null
}): React.JSX.Element {
  // Why: the routing rule's note, when it left the answer for the owner, is the body's third line.
  const why = (card.body ?? '').split('\n')[2]?.trim() || null
  const asked = answer.asked ? hqPlusSaid(answer.asked).text : ''
  return (
    <>
      {files > 0 && onFiles ? (
        <button type="button" className="hqp-files" onClick={onFiles}>
          {translate('auto.hqPlus.files', '{{count}} file(s) ↗', { count: files })}
        </button>
      ) : null}
      <p className="hqp-said-ctx">
        <span className="who">
          {asked
            ? translate('auto.hqPlus.convo.youAsked', 'You asked')
            : translate('auto.hqPlus.convo.waiting', 'Waiting')}
        </span>
        <HqPlusText text={asked || answer.question} maxLines={2} />
      </p>
      {why ? <p className="hqp-convo-why">{why}</p> : null}
    </>
  )
}

export function HqPlusCardView({
  card,
  look,
  flash,
  hqPath,
  hqWorktreeId,
  when,
  threadLabel,
  onThread,
  chat,
  onOpenChat,
  onOpenLink,
  onOpenReport,
  onNotNow,
  onChanged,
  expanded,
  onExpand,
  onToWork,
  onSettling = null,
  settleError = null,
  bare = false
}: {
  card: Card
  look: HqPlusLook
  flash: boolean
  hqPath: string | null
  hqWorktreeId: string | null
  when: string
  threadLabel: string | null
  onThread: (() => void) | null
  /** Custom build (hq-plus-links): the card's chat, named as in the Chats list. */
  chat: HqPlusChatRef | null
  onOpenChat: (() => void) | null
  /** Custom build (hq-plus-round6): opens a link in HQ+'s Browser tab. */
  onOpenLink: (url: string, event?: HqPlusLinkClick) => void
  onOpenReport: (path: string) => void
  onNotNow: (() => void) | null
  onChanged: () => void
  /** Custom build (hq-plus-ui-v4): a decided card unfolded; kept by the feed so keys can fold it too. */
  expanded: boolean
  onExpand: (open: boolean) => void
  /** Custom build (hq-plus-ui-v5): «To work» opens the project and chat picker on the right. */
  onToWork: ((item: PulseInboxItem) => void) | null
  /** Custom build (hq-ledger-feed): only the buttons — a card folded into a conversation's card. */
  bare?: boolean
  /** Custom build (hq-plus-instant, owner 13.11): shows the card settled at once; null takes it back,
   *  with the failure that brought it back. */
  onSettling?: ((done: HqPlusDone | null, failure?: string) => void) | null
  /** Custom build (hq-plus-instant, Codex 15.11): the failure that brought this card back, held by the
   *  screen — the card the click took off is mounted anew, without its old run's error. */
  settleError?: string | null
}): React.JSX.Element {
  const setExpanded = onExpand
  const settleKey = hqPlusSettleKey(card)
  const [text, setTyped] = useState(() => replyDrafts.read(settleKey) ?? '')
  // Why on every change: whichever button is refused, the card comes back with his last words.
  const setText = (next: string): void => {
    setTyped(next)
    if (next) {
      replyDrafts.keep(settleKey, next)
    } else {
      replyDrafts.drop(settleKey)
    }
  }
  const resend = card.entry?.source === HQ_PERMISSION_RESEND_SOURCE
  const permission =
    card.type === 'approve' &&
    !card.inbox &&
    (resend || card.entry?.source === HQ_PERMISSION_JOURNAL_SOURCE)
  // Custom build (hq-plus-approve-to-chat): a script's request has no chat that asked, so none hears the answer.
  const asker = card.entry?.sessionId ?? card.sessionId
  const cardChat = useHqPlusCardChat(() => hqPlusChatCardOf(card))
  // Custom build (hq-plus-links): the pressed button, so a slow action (a new session) shows it works.
  const hidden = useRef(false)
  const { busy, pending, error, run } = useHqPlusRun(
    (key) => {
      // Why not after a settle: its mark holds the card off until the read, a retry's as well.
      if (settleError && !hidden.current) {
        onSettling?.(null)
      }
      hidden.current = false
      setText('')
      // Why: opening the chat on the right decides nothing, so the card stays open where it was
      // (owner 09.11: the card folded and the feed jumped on «Open chat»).
      if (!key || !OPEN_CHAT_ACTIONS.has(key)) {
        setExpanded(false)
      }
      onChanged()
    },
    (_key, message) => {
      // Why (Codex 14.11, 15.11): a card the click took off the list is drawn anew when it comes
      // back, without this hook's error — the screen holds it, so the card says why it is back.
      if (hidden.current) {
        hidden.current = false
        onSettling?.(null, message)
        // Why: with HQ+ closed meanwhile, nobody sees the card come back.
        if (!hqCardsWatched()) {
          toast.error(message, { id: message })
        }
      }
    }
  )
  // Custom build (hq-plus-instant, owner 13.11: «нажимаешь — и не ждёшь»): an answer that closes the
  // card closes it on the click; the write goes on behind, and a failure brings the card back with it.
  const settle = (action: () => Promise<HqPlusResult>, key: string, done: string): void => {
    if (busy || refuseSecondHqAnswer(settleKey)) {
      return
    }
    hidden.current = Boolean(onSettling)
    onSettling?.({ by: 'action', action: done, at: Date.now() })
    run(() => trackHqCard(settleKey, action), key)
  }
  // Custom build (hq-plus-clickup-reply): Reply on a ClickUp comment opens its reply box here.
  const clickUpReply = useHqPlusClickUpReply(() => run(async () => ({ ok: true })))
  const open = card.open
  const reportPath = card.type === 'report' ? (hqPlusReportOf(card)?.path ?? null) : null
  const note = noteOf(card)
  const draftUrl = useHqPlusDraftLink(card.inbox?.refId ?? null)
  const sourceLink = hqPlusSourceLink(card, draftUrl)
  const actions =
    open && (card.type === 'reply' || card.type === 'bell') && card.inbox
      ? inboxActions(card, look)
      : []
  const foldedRequest = open && look.kind === 'inbox' && !expanded && !bare
  // Custom build (hq-card-to-chat): every open card has «To chat» in its row.
  const rowOpensChat = open && !foldedRequest
  const sourceInActions =
    open &&
    (card.type === 'wait' || ((card.type === 'reply' || card.type === 'bell') && !!card.inbox))
  // Why: a folded card's conversation names its source once, in its own head.
  const sourceButton = sourceLink && !bare ? [hqPlusSourceButton(sourceLink.url, onOpenLink)] : []
  const answerOf = card.type === 'reply' ? readHqWaitingReplyRef(card.inbox?.refId ?? null) : null
  // Custom build (hq-plus-cards): the chat's name opens it, so no separate «Open» stands beside it.
  const chatOpens = Boolean(onOpenChat && chat && (chat.item || chat.name))
  const head = (
    <HqPlusCardHead
      badges={look.badges}
      lead={
        // Custom build (hq-plus-cards): one head for every card — who, then where it belongs.
        answerOf ? (
          <>
            <HqPlusBrainLink entity={answerOf.author} strong>
              {answerOf.author}
            </HqPlusBrainLink>
            <span className="hqp-note">
              {translate('auto.hqPlus.answered', 'answered')}
              {slackTsAt(answerOf.replyTs)
                ? ` ${hqPlusStamp(slackTsAt(answerOf.replyTs) ?? 0)}`
                : ''}{' '}
              · {card.project ?? 'HQ'}
            </span>
          </>
        ) : (
          <>
            {note ? <span className="hqp-note">{note}</span> : null}
            {/* Custom build (hq-plus-brain): a project's name opens Brain on it. */}
            {!card.job && card.project ? (
              <HqPlusBrainLink entity={card.project} strong>
                {card.project}
              </HqPlusBrainLink>
            ) : (
              <strong>{card.job ?? card.project ?? 'HQ'}</strong>
            )}
          </>
        )
      }
      chat={chat}
      onOpenChat={chatOpens ? onOpenChat : null}
      when={when}
      extra={
        // Custom build (hq-plus-cards): the thread's address only on a card still open and nameless.
        threadLabel && onThread && open && !(chat?.item || chat?.name) ? (
          <button type="button" className="hqp-addr" onClick={onThread}>
            {threadLabel}
          </button>
        ) : null
      }
      right={
        <>
          {/* Custom build (hq-plus-side-blocks): where the card came from — beside Done when the card
              has that row, else top-right on the head's line. */}
          {sourceLink && !sourceInActions ? (
            <HqPlusCardSource url={sourceLink.url} onOpen={onOpenLink} />
          ) : null}
          {onOpenChat && !rowOpensChat && !chatOpens ? (
            <button type="button" className="hqp-pill" onClick={onOpenChat}>
              {translate('auto.hqPlus.open', 'Open')}
            </button>
          ) : null}
        </>
      }
    />
  )
  const kind = {
    'data-type': card.type,
    'data-look': look.kind,
    'data-source': look.source ?? undefined,
    'data-flash': flash ? 'true' : undefined
  }

  // Custom build (hq-plus-ui-v5): a request waits folded — who and one line; a click unfolds it.
  if (foldedRequest) {
    return (
      <HqPlusCardShell
        {...kind}
        head={head}
        folded={
          <>
            <HqPlusCardFold line={questionOf(card)} done={null} onOpen={() => setExpanded(true)} />
            <HqPlusOgeHint item={card.inbox} />
          </>
        }
      />
    )
  }

  if (!open && !expanded && card.done) {
    return (
      <HqPlusCardShell
        {...kind}
        head={head}
        folded={
          <>
            <HqPlusCardFold
              line={card.type === 'move' || card.type === 'reply' ? questionOf(card) : card.title}
              done={hqPlusCardDoneLabel(card)}
              onOpen={() => setExpanded(true)}
            />
            {reportPath ? (
              <button
                type="button"
                className="hqp-cc-open"
                onClick={() => onOpenReport(reportPath)}
              >
                {translate('auto.hqPlus.report.openShort', 'open')}
              </button>
            ) : null}
          </>
        }
      />
    )
  }

  const collapse =
    expanded && !bare && (!open || look.kind === 'inbox') ? () => setExpanded(false) : null

  // Custom build (hq-card-to-chat, owner 24.12): one rule for every open card — its chat opens; with none,
  // a new one about the card starts. Neither decides the card.
  const knownChat = Boolean(onOpenChat ?? asker ?? readPulseBellPaneRef(card.inbox?.refId ?? null))
  const toChat: HqPlusCardButton = {
    id: 'to-chat',
    label: cardChat.pending
      ? translate('auto.hqPlus.starting', 'Starting…')
      : translate('auto.hqPlus.toChat', 'To chat'),
    hint: knownChat
      ? translate('auto.hqPlus.permission.toChatHint', 'Opens the chat that asked; decides nothing')
      : translate(
          'auto.hqPlus.permission.newChatHint',
          'Opens a chat about this card in its project; decides nothing'
        ),
    ghost: true,
    pending: cardChat.pending,
    disabled: cardChat.pending,
    onClick: onOpenChat ?? cardChat.open
  }

  if (card.type === 'report' && !bare) {
    return (
      <HqPlusReportCard
        card={card}
        attributes={{ ...kind, 'data-open': open ? 'true' : undefined }}
        head={head}
        done={card.done ? hqPlusDoneLabel(card.done) : null}
        hqPath={hqPath}
        hqWorktreeId={hqWorktreeId}
        onOpenReport={onOpenReport}
        toChat={open ? toChat : null}
        toChatError={cardChat.error}
        onCollapse={collapse}
        onDone={() => {
          setExpanded(false)
          onChanged()
        }}
      />
    )
  }

  const replyRef = card.type === 'reply' ? readHqWaitingReplyRef(card.inbox?.refId ?? null) : null
  const choices = card.report?.options.length ? card.report.options : hqPlusChoices(card.body)
  const sendWords = (write: () => Promise<HqPlusResult>, key: string): void => {
    settle(
      async () => {
        const sent = await write()
        if (sent.ok) {
          replyDrafts.drop(settleKey)
        }
        return sent
      },
      key,
      HQ_CARD_SENDING
    )
  }
  const reply = (value: string): void => {
    const write = (): Promise<HqPlusResult> =>
      card.job ? sendHqPlusOwnerWords(card, value) : replyOnHqPlusCard(card, value, hqPath)
    if (open && value.trim()) {
      sendWords(write, 'reply')
    } else {
      run(write)
    }
  }
  const canReply =
    card.type === 'move' &&
    Boolean(
      card.job ||
      card.address ||
      card.sessionId ||
      (card.inbox && readPulseBellPaneRef(card.inbox.refId))
    )

  const decisions = ((): HqPlusCardButton[] => {
    if (open && card.type === 'move') {
      const item = card.inbox
      return [
        ...choices.map((choice, index) => ({
          id: choice,
          label: (
            <>
              {choice} <kbd>{index + 1}</kbd>
            </>
          ),
          main: index === 0,
          disabled: busy || !canReply,
          onClick: () => reply(choice)
        })),
        ...(item
          ? [
              {
                id: 'got-it',
                label: translate('auto.hqPlus.gotIt', 'Got it'),
                ghost: true,
                disabled: busy,
                onClick: () => settle(() => markHqPlusDone(card, 'seen'), 'got-it', 'seen')
              }
            ]
          : card.entry?.status === 'open'
            ? [
                {
                  id: 'skip',
                  label: translate('auto.hqPlus.skip', 'Skip'),
                  ghost: true,
                  disabled: busy,
                  onClick: () => settle(() => skipHqPlusOwner(card), 'skip', 'skipped')
                }
              ]
            : [])
      ]
    }
    if (!open && !card.done && card.job && card.report?.learned) {
      return [
        {
          id: 'undo',
          label: translate('auto.hqPlus.job.undo', 'Undo'),
          hint: translate(
            'auto.hqPlus.job.undoHint',
            'The job reads this on its next run and takes the rule back'
          ),
          ghost: true,
          disabled: busy,
          onClick: () => reply(HQ_JOB_UNDO)
        }
      ]
    }
    if (open && card.type === 'wait') {
      return [
        {
          id: 'wait-done',
          label: translate('auto.hqPlus.waitDone', 'Done'),
          main: true,
          disabled: busy,
          onClick: () => settle(() => closeHqPlusWait(card, 'resolved'), 'wait-done', 'done')
        },
        {
          id: 'wait-drop',
          label: translate('auto.hqPlus.waitDrop', 'Not needed'),
          disabled: busy,
          onClick: () => settle(() => closeHqPlusWait(card, 'cancelled'), 'wait-drop', 'skipped')
        },
        ...sourceButton
      ]
    }
    if (open && (card.type === 'reply' || card.type === 'bell') && card.inbox) {
      const item = card.inbox
      return [
        ...actions.map((action, index) => ({
          id: action.id,
          label:
            pending === action.id &&
            (action.id === PULSE_BELL_ACTION.launch || action.id === HANDOFF_KEEP)
              ? translate('auto.hqPlus.starting', 'Starting…')
              : action.label,
          hint: action.hint,
          main: index === 0,
          pending: pending === action.id,
          disabled: busy,
          onClick: () => {
            const offerId =
              action.id === HANDOFF_KEEP ? readHandoffBellOfferId(item.refId ?? null) : null
            if (onToWork && TO_WORK_ACTIONS.has(action.id)) {
              onToWork(item)
            } else if (clickUpReply.start(item, action.id)) {
              // The reply box opened in the card; Send there decides it.
            } else if (offerId) {
              run(async () => {
                await launchClaudeHandoffOffer(offerId, true)
                return { ok: true }
              }, action.id)
            } else if (INSTANT_BELL_ACTIONS.has(action.id)) {
              settle(
                async () => {
                  let message = translate(
                    'auto.hqPlus.notThrough',
                    'It did not go through — the card is back.'
                  )
                  // Why (Codex 14.11): a Pass that could not deliver brings the card back.
                  const went = await runPulseBellAction(item, action.id, {
                    say: (reason) => {
                      message = reason
                    },
                    buttons: {
                      open: translate('auto.hqPlus.toChat', 'To chat'),
                      other: translate('auto.hqPlus.reply.route', 'Send to…')
                    }
                  })
                  return went ? { ok: true } : { ok: false, message }
                },
                action.id,
                action.id === HQ_WAITING_REPLY_ACTION.deliver ? HQ_CARD_SENDING : action.id
              )
            } else {
              run(async () => {
                await runPulseBellAction(item, action.id)
                return { ok: true }
              }, action.id)
            }
          }
        })),
        // Custom build (hq-plus-side-blocks): handled outside HQ+ already — Done closes the request.
        ...(look.kind === 'inbox'
          ? [
              {
                id: 'queue-done',
                label: translate('auto.hqPlus.queue.done', 'Done'),
                disabled: busy,
                onClick: () => settle(() => markHqPlusDone(card, 'done'), 'queue-done', 'done')
              }
            ]
          : []),
        ...(look.kind === 'inbox' && onNotNow
          ? [
              {
                id: 'not-now',
                label: translate('auto.hqPlus.notNow', 'Not now'),
                ghost: true,
                onClick: onNotNow
              }
            ]
          : []),
        ...sourceButton
      ]
    }
    if (open && resend) {
      return [
        {
          id: 'permission-again',
          label: translate('auto.hqPlus.permission.again', 'Send again'),
          hint: translate(
            'auto.hqPlus.permission.againHint',
            'The asking chat gets the answer you already gave'
          ),
          main: true,
          disabled: busy,
          onClick: () =>
            settle(
              () => answerHqPlusPermission(card, 'again', text, hqPath),
              'permission-again',
              HQ_CARD_SENDING
            )
        }
      ]
    }
    // Custom build (agent-permission): an agent's go-ahead request is answered in its own chat.
    if (open && permission) {
      return [
        {
          id: 'permission-approve',
          label: translate('auto.hqPlus.permission.approve', 'Approve'),
          hint: asker
            ? translate(
                'auto.hqPlus.permission.approveHint',
                'The asking chat gets «Approved by owner» and the note, if any'
              )
            : translate(
                'auto.hqPlus.permission.savedHint',
                'Saves your decision; with a note, a chat carries the note out'
              ),
          main: true,
          disabled: busy,
          onClick: () =>
            sendWords(
              () => answerHqPlusPermission(card, 'approved', text, hqPath),
              'permission-approve'
            )
        },
        {
          id: 'permission-reject',
          label: translate('auto.hqPlus.permission.reject', 'Reject'),
          hint: asker
            ? translate(
                'auto.hqPlus.permission.rejectHint',
                'The asking chat gets «Rejected by owner» and the note, if any'
              )
            : translate(
                'auto.hqPlus.permission.savedHint',
                'Saves your decision; with a note, a chat carries the note out'
              ),
          disabled: busy,
          onClick: () =>
            sendWords(
              () => answerHqPlusPermission(card, 'rejected', text, hqPath),
              'permission-reject'
            )
        }
      ]
    }
    if (open && card.type === 'approve' && !card.inbox) {
      return [
        {
          id: 'agent-send',
          label: translate('auto.hqPlus.agentDraft.send', 'Send via HQ'),
          hint: translate(
            'auto.hqPlus.agentDraft.sendHint',
            'An HQ chat sends it; the message still waits for your Approve'
          ),
          main: true,
          disabled: busy || !hqWorktreeId,
          onClick: () => {
            if (!refuseSecondHqAnswer(settleKey)) {
              run(() => sendHqPlusAgentDraft(card, hqWorktreeId))
            }
          }
        },
        {
          id: 'agent-drop',
          label: translate('auto.hqPlus.waitDrop', 'Not needed'),
          disabled: busy,
          onClick: () =>
            settle(() => settleHqPlusAgentDraft(card, 'rejected'), 'agent-drop', 'skipped')
        }
      ]
    }
    return []
  })()
  // Why: a held call's own decision block says why it is back, and has «To chat» beside its buttons.
  const heldCall = open && !bare && card.type === 'approve' && Boolean(card.inbox)
  const buttons = open && !heldCall ? [...decisions, toChat] : decisions

  const composer =
    open && permission ? (
      <HqPlusComposer
        id={`hqp-p-${card.id}`}
        label={translate('auto.hqPlus.tellAgent', 'Tell agent')}
        value={text}
        busy={busy}
        placeholder={
          resend
            ? translate('auto.hqPlus.permission.noteAfterHint', 'Note for the agent…')
            : translate(
                'auto.hqPlus.permission.noteHint',
                'Note for the agent, sent with Approve or Reject…'
              )
        }
        to={
          resend
            ? translate('auto.hqPlus.permission.noteAfterTo', 'asking chat')
            : asker
              ? translate(
                  'auto.hqPlus.permission.noteTo',
                  'asking chat — with Approve / Reject, or alone with →'
                )
              : translate(
                  'auto.hqPlus.permission.noteToNew',
                  'a chat that will do it — with Approve / Reject, or alone with →'
                )
        }
        sendLabel={translate('auto.hqPlus.tellAgent', 'Tell agent')}
        onChange={setText}
        onSubmit={() => {
          // Why: an answer still on its way carries this very note.
          if (!refuseSecondHqAnswer(settleKey)) {
            run(() => answerHqPlusPermission(card, 'note', text, hqPath))
          }
        }}
      />
    ) : open && card.type === 'approve' && card.inbox ? (
      <HqPlusComposer
        id={`hqp-t-${card.id}`}
        label={translate('auto.hqPlus.tellAgent', 'Tell agent')}
        value={text}
        busy={busy}
        placeholder={translate(
          'auto.hqPlus.tellAgentHint',
          'Tell agent: make it shorter, add a deadline…'
        )}
        to={translate('auto.hqPlus.tellAgentTo', 'agent, not sent')}
        sendLabel={translate('auto.hqPlus.tellAgent', 'Tell agent')}
        onChange={setText}
        onSubmit={() => sendWords(() => tellHqPlusDraftingAgent(card, text), 'tell-agent')}
      />
    ) : open && canReply ? (
      <HqPlusComposer
        id={`hqp-r-${card.id}`}
        label={
          card.job
            ? translate('auto.hqPlus.job.replyLabel', 'Answer this job')
            : translate('auto.hqPlus.replyLabel', 'Answer this chat')
        }
        value={text}
        busy={busy}
        placeholder={translate('auto.hqPlus.replyHint', 'Answer, or add to a button…')}
        to={
          card.job
            ? translate('auto.hqPlus.job.replyTo', 'a chat that will do it')
            : (card.address ?? card.project)
        }
        sendLabel={translate('auto.hqPlus.send', 'Send')}
        onChange={setText}
        onSubmit={() => reply(text)}
      />
    ) : null

  // Custom build (hq-owner-words): the reason outlives the window that sent them.
  const undelivered = card.undelivered
    ? translate('auto.hqPlus.words.undelivered', 'Not delivered: {{why}}', {
        why: card.undelivered
      })
    : null
  const shownError = error ?? cardChat.error ?? (heldCall ? null : settleError) ?? undelivered

  // Custom build (hq-closed-loop): an item with its own «Not now» (a handoff) shows it once.
  const trailing: HqPlusCardButton[] =
    open &&
    onNotNow &&
    look.kind !== 'inbox' &&
    !card.inbox?.actions.some((action) => action.id === PULSE_BELL_ACTION.dismiss) &&
    (card.type === 'approve' || card.type === 'bell')
      ? [
          {
            id: 'not-now',
            label: translate('auto.hqPlus.notNow', 'Not now'),
            ghost: true,
            onClick: onNotNow
          }
        ]
      : []

  return (
    <HqPlusCardShell
      className={bare ? 'hqp-part-acts' : 'hqp-card'}
      {...kind}
      data-open={open ? 'true' : undefined}
      head={bare ? null : head}
      done={hqPlusCardDoneLabel(card)}
      buttons={buttons}
      composer={clickUpReply.composer ?? composer}
      trailing={trailing}
      error={shownError}
      footer={{ onCollapse: collapse }}
    >
      {bare || (open && permission) ? (
        // Why (Codex 19.12, P1): an inbox row may hide the head; a go-ahead must show what it allows.
        open && permission ? (
          <>
            <p className="hqp-q">
              <HqPlusText text={card.title} />
            </p>
            {card.body ? <HqPlusSaidText text={card.body} /> : null}
            {resend ? (
              <p className="hqp-note">
                {translate(
                  'auto.hqPlus.permission.notTaken',
                  'You have decided this; the chat has not confirmed the answer.'
                )}
              </p>
            ) : null}
          </>
        ) : null
      ) : (
        <>
          {card.type === 'approve' ? null : card.type === 'reply' ? (
            <HqPlusSaidText text={questionOf(card)} />
          ) : (
            <p className="hqp-q">
              <HqPlusText text={questionOf(card)} />
            </p>
          )}
          {card.report?.done || card.report?.next || card.report?.found ? (
            <dl className="hqp-rep">
              {card.report.found ? (
                <>
                  <dt>{translate('auto.hqPlus.found', 'found')}</dt>
                  <dd>{card.report.found}</dd>
                </>
              ) : null}
              {card.report.done ? (
                <>
                  <dt>
                    {card.job
                      ? translate('auto.hqPlus.did', 'did')
                      : translate('auto.hqPlus.done', 'done')}
                  </dt>
                  <dd>{card.report.done}</dd>
                </>
              ) : null}
              {card.report.next ? (
                <>
                  <dt>{translate('auto.hqPlus.next', 'next')}</dt>
                  <dd>{card.report.next}</dd>
                </>
              ) : null}
              {card.report.learned && card.report.ask ? (
                <>
                  <dt>{translate('auto.hqPlus.learned', 'learned')}</dt>
                  <dd>{card.report.learned}</dd>
                </>
              ) : null}
            </dl>
          ) : card.type === 'reply' && replyRef ? (
            <HqPlusReplyContext
              card={card}
              answer={replyRef}
              files={hqPlusSaid(replyRef.reply, replyRef.author).files}
              onFiles={sourceLink ? () => onOpenLink(sourceLink.url) : null}
            />
          ) : card.body && card.type !== 'approve' ? (
            <p className="hqp-text">
              <HqPlusText text={card.body} />
            </p>
          ) : null}
          {card.type === 'approve' && open && card.inbox ? (
            <div className="hqp-approve-host">
              {/* Custom build (hq-plus-approve-to-chat): the head is hidden in «waiting on you», so
                  the way to the asking chat sits with the decision's buttons. */}
              <OutgoingApprovalDecision item={card.inbox} onOpenChat={onOpenChat} />
            </div>
          ) : null}
          {card.type === 'approve' && card.body && !(open && card.inbox) ? (
            <p className="hqp-text">
              <HqPlusText text={card.body} />
            </p>
          ) : null}
        </>
      )}
      <HqPlusOgeHint item={card.inbox} />
    </HqPlusCardShell>
  )
}
