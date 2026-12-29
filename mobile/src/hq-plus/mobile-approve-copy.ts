// Custom build (hq-plus-views): the phone's words for the shared Approve card, the same as the Mac's.
import type { HqPlusApproveWords } from '../../../src/shared/hq-plus-views/hq-plus-approve-controls'
import { relativeTimeWords } from '../../../src/shared/i18n/relative-time-words'

// Its own type: the desktop's parity test reads this file without the phone's catalogs.
type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

export type MobileApproveWords = {
  card: HqPlusApproveWords
  title: string
  confirm: (label: string) => string
  back: string
  toChat: string
  tell: string
  tellHint: string
  tellTo: string
  macOnly: string
  gone: string
  changed: string
  failed: string
  denied: string
  unconfirmed: string
  goAhead: Record<
    | 'requestTitle'
    | 'requestTitleNew'
    | 'requestHint'
    | 'requestTo'
    | 'requestToNew'
    | 'againTitle'
    | 'again'
    | 'againSaid'
    | 'againApproved'
    | 'againRejected'
    | 'againHint'
    | 'againTo'
    | 'againNote'
    | 'unreadTitle'
    | 'unreadSaid'
    | 'draftTitle'
    | 'sendViaHq'
    | 'drop'
    | 'draftSaid',
    string
  >
}

export function mobileApproveWords(t: Translate, locale: string): MobileApproveWords {
  return {
    card: {
      ago: (at) => relativeTimeWords(at - Date.now(), locale),
      approve: t('approveCard.approve', 'Approve'),
      edit: t('approveCard.edit', 'Edit'),
      reject: t('approveCard.reject', 'Reject'),
      sendEdited: t('approveCard.sendEdited', 'Send edited'),
      cancelEdit: t('approveCard.cancelEdit', 'Cancel'),
      editLabel: t('approveCard.editLabel', 'Text to send'),
      movedUnderPointer: t(
        'approveCard.movedUnderPointer',
        'The card moved under your finger — nothing was sent. Look at the button and press again.'
      ),
      wrongChannel: (names) =>
        t(
          'approveCard.wrongChannel',
          '{{space}} does not use {{channel}} — this goes out from the {{channel}} connected to Orca+.',
          names
        ),
      source: t('approveCard.source', 'What came in'),
      sourceOpen: t('approveCard.sourceOpen', 'Open the message'),
      always: t('approveCard.always', 'Always for this (30 days)'),
      alwaysTo: (name) =>
        t(
          'approveCard.alwaysTo',
          'Always for this (30 days) · {{name}} — Approve sends the next ones without a card',
          { name }
        ),
      work: t('approveCard.work', 'Work:'),
      workChoices: t('approveCard.workChoices', 'The work an answer to this message goes to'),
      workSuggested: t('approveCard.workSuggested', 'suggested'),
      threads: t('approveCard.threads', 'Threads this chat already has here'),
      intoThread: t('approveCard.intoThread', 'Into a thread:'),
      moveToTask: (id) => t('approveCard.moveToTask', 'Ask in {{id}} instead', { id }),
      moveToSlack: t('approveCard.moveToSlack', 'Send in Slack instead')
    },
    title: t('approveCard.title', 'Approve an outgoing action'),
    confirm: (label) => t('approveCard.confirm', 'Confirm: {{label}}', { label }),
    back: t('approveCard.back', 'Back'),
    toChat: t('approveCard.toChat', 'To chat'),
    tell: t('approveCard.tell', 'Tell agent'),
    tellHint: t('approveCard.tellHint', 'Tell agent: make it shorter, add a deadline…'),
    tellTo: t('approveCard.tellTo', 'agent, not sent'),
    macOnly: t('approveCard.macOnly', 'This one is too long to show here. Open it on the Mac.'),
    gone: t('approveCard.gone', 'No longer waiting for a decision.'),
    changed: t('approveCard.changed', 'The card changed. Check it and press again.'),
    failed: t('approveCard.failed', 'Review unavailable. Check your Mac version and connection.'),
    denied: t(
      'approveCard.denied',
      'On the Mac, open Settings → Mobile → Paired devices and allow Feed approvals for this phone.'
    ),
    unconfirmed: t(
      'approveCard.unconfirmed',
      'Decision unconfirmed. Check the Mac before trying again.'
    ),
    goAhead: {
      requestTitle: t('approveCard.requestTitle', 'A chat asks for your go-ahead'),
      requestTitleNew: t('approveCard.requestTitleNew', 'A go-ahead request'),
      requestHint: t('approveCard.requestHint', 'Note for the agent, sent with Approve or Reject…'),
      requestTo: t('approveCard.requestTo', 'asking chat — with Approve / Reject, or alone with →'),
      requestToNew: t(
        'approveCard.requestToNew',
        'a chat that will do it — with Approve / Reject, or alone with →'
      ),
      againTitle: t('approveCard.againTitle', 'The chat has not confirmed your answer'),
      again: t('approveCard.again', 'Send again'),
      againSaid: t('approveCard.againSaid', 'The asking chat gets the answer you already gave'),
      againApproved: t(
        'approveCard.againApproved',
        'The asking chat gets your answer once more: approved'
      ),
      againRejected: t(
        'approveCard.againRejected',
        'The asking chat gets your answer once more: rejected'
      ),
      againHint: t('approveCard.againHint', 'Note for the agent…'),
      againTo: t('approveCard.againTo', 'asking chat'),
      againNote: t(
        'approveCard.againNote',
        'Send again does not carry the note. Send it with → first, or clear it.'
      ),
      unreadTitle: t('approveCard.unreadTitle', 'Waits for your decision'),
      unreadSaid: t('approveCard.unreadSaid', 'Open it on the Mac to decide.'),
      draftTitle: t('approveCard.draftTitle', "An agent's draft"),
      sendViaHq: t('approveCard.sendViaHq', 'Send via HQ'),
      drop: t('approveCard.drop', 'Not needed'),
      draftSaid: t(
        'approveCard.draftSaid',
        'An HQ chat sends it; the message still waits for your Approve'
      )
    }
  }
}
