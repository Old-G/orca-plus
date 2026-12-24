// Custom build (hq-plus-card-offer): the buttons of a feed card — one list for the Mac and the
// phone, so the owner gets the same ones in both; its words are in hq-plus-card-words. Each side only decides
// how a press is carried out. A held message (Approve) has a card of its own.
import { HQ_JOB_UNDO } from './hq-journal'
import { hqPlusAnswerOf, type HqPlusTranslate } from './hq-plus-card-words'
import type { HqPlusLook } from './hq-plus-kinds'
import { hqPlusChoices, type HqPlusCard } from './hq-plus-log'
import { HQ_WAITING_REPLY_ACTION } from './hq-waiting-reply-bell'
import { PULSE_BELL_ACTION, PULSE_BELL_KIND } from './pulse-bell'

/** One button of a card; `act` says what a press does, `value` what it says, closes with or opens. */
export type HqPlusOffered = {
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
    /** The project and chat picker beside the Mac's feed. */
    | 'route'
    /** Starts the fixing chats in the Mac's window. */
    | 'codex-fix'
  value: string
  label: string
  hint?: string
  main?: boolean
  ghost?: boolean
  /** Nothing here can carry it out. */
  off?: boolean
}

/** HQ+'s own choice on a handoff: the new session starts and the old chat stays. */
export const HQ_PLUS_HANDOFF_KEEP = 'handoff-keep'

/** «To chat» pressed on the phone for a chat it does not list: the Mac's window opens it, nothing is decided. */
export const HQ_PLUS_TO_CHAT = 'to-chat'

/** Buttons that open the card's chat and decide nothing. */
export const HQ_PLUS_OPEN_CHAT_ACTIONS: ReadonlySet<string> = new Set([
  HQ_WAITING_REPLY_ACTION.open,
  PULSE_BELL_ACTION.open
])

const INBOX_ACTION_LABEL: Readonly<Record<string, string>> = {
  'slack-do': 'To work',
  'intake-open': 'To work',
  'slack-answer': 'Reply',
  'slack-review': 'Investigate'
}

type Action = { id: string; label: string; hint?: string }

/** Custom build (hq-plus-links): a person's answer says what each button does with it. */
function replyActions(
  card: HqPlusCard,
  actions: readonly Action[],
  t: HqPlusTranslate
): HqPlusOffered[] {
  const author = hqPlusAnswerOf(card)?.author ?? ''
  const bell = (id: string, label: string, hint?: string): HqPlusOffered => ({
    id,
    act: 'bell',
    value: id,
    label,
    hint
  })
  // Custom build (hq-plus-cards): HQ+ alone offers these two, before Skip; the classic bell keeps its set.
  const own: HqPlusOffered[] = [
    {
      ...bell('reply-route', t('auto.hqPlus.reply.route', 'Send to…')),
      act: 'route'
    },
    bell(
      HQ_WAITING_REPLY_ACTION.close,
      t('auto.hqPlus.reply.close', 'Close waiting'),
      t(
        'auto.hqPlus.reply.closeHint',
        'The answer is enough: the waiting closes and the chat is not told'
      )
    )
  ]
  const offered = actions.flatMap((action): HqPlusOffered[] => {
    switch (action.id) {
      case HQ_WAITING_REPLY_ACTION.deliver:
        return [
          bell(
            action.id,
            t('auto.hqPlus.reply.deliver', 'Send answer to chat'),
            t(
              'auto.hqPlus.reply.deliverHint',
              'Sends {{author}}’s answer to the chat that asked, and the chat carries on with it',
              { author }
            )
          )
        ]
      // Custom build (hq-card-to-chat): «To chat» opens the asking chat, so no «Open» stands beside it.
      case HQ_WAITING_REPLY_ACTION.open:
        return []
      case HQ_WAITING_REPLY_ACTION.skip:
        return [
          ...own,
          bell(
            action.id,
            action.label,
            t('auto.hqPlus.reply.skipHint', 'Closes the answer; the chat never gets it')
          )
        ]
      default:
        return [bell(action.id, action.label, action.hint)]
    }
  })
  return actions.some((action) => action.id === HQ_WAITING_REPLY_ACTION.skip)
    ? offered
    : [...offered, ...own]
}

function handoffActions(actions: readonly Action[], t: HqPlusTranslate): Action[] {
  return actions.flatMap((action) =>
    action.id === PULSE_BELL_ACTION.launch
      ? [
          {
            id: action.id,
            label: t('auto.hqPlus.handoff.closeOld', 'New session, close this chat'),
            hint: t(
              'auto.hqPlus.handoff.closeOldHint',
              'Starts the new session and closes the old chat, as its × does; History keeps it'
            )
          },
          {
            id: HQ_PLUS_HANDOFF_KEEP,
            label: t('auto.hqPlus.handoff.keepOld', 'New session, keep this chat')
          }
        ]
      : [action]
  )
}

function bellButtons(card: HqPlusCard, look: HqPlusLook, t: HqPlusTranslate): HqPlusOffered[] {
  const actions = card.inbox?.actions ?? []
  if (card.type === 'reply') {
    return replyActions(card, actions, t)
  }
  const picked =
    look.kind === 'inbox'
      ? actions.flatMap((action) => {
          const label = INBOX_ACTION_LABEL[action.id]
          return label ? [{ id: action.id, label: t(`auto.hqPlus.inbox.${action.id}`, label) }] : []
        })
      : []
  const shown =
    card.inbox?.kind === PULSE_BELL_KIND.handoff
      ? handoffActions(actions, t)
      : picked.length > 0
        ? picked
        : actions
  return shown.map((action) => ({ ...action, act: 'bell', value: action.id }))
}

/** Custom build (hq-report-codex): the evening's Codex review is fixed now, or left to the 19:00 rule. */
export const isHqCodexReview = (path: string): boolean =>
  /(^|\/)updates\/codex-review-[^/]+\.md$/.test(path)

function reportButtons(
  card: HqPlusCard,
  reportPath: string | null,
  t: HqPlusTranslate
): HqPlusOffered[] {
  const decide: HqPlusOffered[] = !card.open
    ? []
    : reportPath && isHqCodexReview(reportPath)
      ? [
          {
            id: 'fix-now',
            act: 'codex-fix',
            value: reportPath,
            label: t('auto.hqPlus.report.fixNow', 'Fix now'),
            main: true
          },
          {
            id: 'wait-rule',
            act: 'done',
            value: 'wait-rule',
            label: t('auto.hqPlus.report.waitRule', 'Wait for 19:00')
          }
        ]
      : [
          {
            id: 'seen',
            act: 'done',
            value: 'seen',
            label: t('auto.hqPlus.report.done', 'Done'),
            hint: t('auto.hqPlus.report.doneHint', 'Read it, nothing to do'),
            main: true
          }
        ]
  return reportPath
    ? [
        ...decide,
        {
          id: 'open-report',
          act: 'open-report',
          value: reportPath,
          label: t('auto.hqPlus.report.open', 'Open report'),
          ghost: true
        }
      ]
    : decide
}

/** What decides the card, in the order it is drawn. «To chat», the source and «Not now» stand after these. */
export function hqPlusOffers(
  card: HqPlusCard,
  look: HqPlusLook,
  {
    canReply,
    reportPath,
    t
  }: {
    /** This side can carry an answer to the card's chat. */
    canReply: boolean
    reportPath: string | null
    t: HqPlusTranslate
  }
): HqPlusOffered[] {
  const { open } = card
  if (card.type === 'report') {
    return reportButtons(card, reportPath, t)
  }
  if (!open) {
    return !card.done && card.job && card.report?.learned
      ? [
          {
            id: 'undo',
            act: 'reply',
            value: HQ_JOB_UNDO,
            label: t('auto.hqPlus.job.undo', 'Undo'),
            hint: t(
              'auto.hqPlus.job.undoHint',
              'The job reads this on its next run and takes the rule back'
            ),
            ghost: true
          }
        ]
      : []
  }
  if (card.type === 'move') {
    const choices = card.report?.options.length ? card.report.options : hqPlusChoices(card.body)
    return [
      ...choices.map((choice, index): HqPlusOffered => ({
        id: `choice-${index}`,
        act: 'reply',
        value: choice,
        label: choice,
        main: index === 0,
        off: !canReply
      })),
      ...(card.inbox
        ? [
            {
              id: 'got-it',
              act: 'done' as const,
              value: 'seen',
              label: t('auto.hqPlus.gotIt', 'Got it'),
              ghost: true
            }
          ]
        : card.entry?.status === 'open'
          ? [
              {
                id: 'skip',
                act: 'skip' as const,
                value: '',
                label: t('auto.hqPlus.skip', 'Skip'),
                ghost: true
              }
            ]
          : [])
    ]
  }
  if (card.type === 'wait') {
    return [
      {
        id: 'wait-done',
        act: 'wait',
        value: 'resolved',
        label: t('auto.hqPlus.waitDone', 'Done'),
        main: true
      },
      {
        id: 'wait-drop',
        act: 'wait',
        value: 'cancelled',
        label: t('auto.hqPlus.waitDrop', 'Not needed')
      }
    ]
  }
  if ((card.type !== 'reply' && card.type !== 'bell') || !card.inbox) {
    return []
  }
  return [
    ...bellButtons(card, look, t).map((button, index) => ({ ...button, main: index === 0 })),
    // Custom build (hq-plus-side-blocks): handled outside HQ+ already — Done closes the request.
    ...(look.kind === 'inbox'
      ? [
          {
            id: 'queue-done',
            act: 'done' as const,
            value: 'done',
            label: t('auto.hqPlus.queue.done', 'Done')
          }
        ]
      : [])
  ]
}
