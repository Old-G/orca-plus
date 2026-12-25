// Custom build (hq-plus-card-offer): what a feed card says — its question, notes, source and reply box —
// read by the Mac and the phone alike.
import { HQ_PLUS_QUESTION_LINE, type HqPlusCard } from './hq-plus-log'
import { hqPlusSaid } from './hq-plus-said'
import { readHqSlackRequestRef } from './hq-slack-request-bell'
import { hqSourceService } from './hq-source-link'
import { readHqWaitingReplyRef, type HqWaitingReplyRef } from './hq-waiting-reply-bell'

/** `translate` on the Mac, the phone's own on the phone. */
export type HqPlusTranslate = (
  key: string,
  fallback: string,
  values?: Record<string, string | number>
) => string

const BELL_LABEL: Readonly<Record<string, string>> = {
  'slack-request': 'Slack request',
  'hq-intake': 'to work, from Slack',
  'claude-chat-limit': 'Claude limit',
  'claude-auth-stop': 'Claude sign-in',
  'claude-connector-gap': 'Claude connectors',
  'keychain-lockout': 'Keychain',
  handoff: 'handoff ready'
}

export function hqPlusAnswerOf(card: HqPlusCard): HqWaitingReplyRef | null {
  return card.type === 'reply' ? readHqWaitingReplyRef(card.inbox?.refId ?? null) : null
}

/** The question a turn ends on, else its title; a person's answer reads as what they said. */
export function hqPlusQuestionOf(card: HqPlusCard): string {
  const answer = hqPlusAnswerOf(card)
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
  return lines.toReversed().find((line) => HQ_PLUS_QUESTION_LINE.test(line)) ?? card.title
}

/** A word beside the badges: which report, what the person wants from the owner. */
export function hqPlusNoteOf(
  card: HqPlusCard,
  reportFolder: string | null,
  t: HqPlusTranslate
): string | null {
  if (card.type === 'report') {
    return reportFolder
  }
  if (card.type !== 'bell') {
    return null
  }
  const ask = readHqSlackRequestRef(card.inbox?.refId ?? null)?.kind
  if (ask === 'answer') {
    return t('auto.hqPlus.ask.answer', 'wants your answer')
  }
  if (ask === 'do') {
    return t('auto.hqPlus.ask.do', 'asks you to do it')
  }
  return BELL_LABEL[card.inbox?.kind ?? ''] ?? null
}

function linkOfRef(refId: string | null): string | null {
  // Why (T20): skips the throw a plain-id ref costs on every render.
  if (!refId?.trimStart().startsWith('{')) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(refId)
    const raw: unknown =
      parsed && typeof parsed === 'object'
        ? (Reflect.get(parsed, 'link') ?? Reflect.get(parsed, 'permalink'))
        : null
    return typeof raw === 'string' ? raw : null
  } catch {
    return null
  }
}

/**
 * Custom build (hq-plus-ui-v5): the Slack thread, ClickUp task or mail a card came from — an inbox
 * item's own link, its scout draft's message, else the first link its journal row keeps.
 */
export function hqPlusSourceUrl(card: HqPlusCard, draftUrl: string | null = null): string | null {
  const raw = linkOfRef(card.inbox?.refId ?? null) ?? draftUrl ?? card.entry?.links[0]?.url ?? null
  return raw?.startsWith('https://') ? raw : null
}

export function hqPlusSourceWords(url: string, t: HqPlusTranslate): string {
  switch (hqSourceService(url)) {
    case 'slack':
      return t('auto.hqPlus.source.slack', 'Open in Slack')
    case 'clickup':
      return t('auto.hqPlus.source.clickup', 'Open in ClickUp')
    case 'gmail':
      return t('auto.hqPlus.source.gmail', 'Open in Gmail')
    case 'gitlab':
      return t('auto.hqPlus.source.gitlab', 'Open in GitLab')
    case null:
      return t('auto.hqPlus.source.other', 'Open external site')
  }
}

/** The words of the reply box under a card's buttons. */
export function hqPlusReplyBox(
  card: HqPlusCard,
  t: HqPlusTranslate
): { label: string; placeholder: string; to: string | null; send: string } {
  const send = t('auto.hqPlus.send', 'Send')
  if (card.type === 'report') {
    return {
      label: t('auto.hqPlus.report.replyLabel', 'Decisions on this report'),
      placeholder: t(
        'auto.hqPlus.report.replyHintChat',
        'Decide or ask — «1 да, 2 нет» or a question…'
      ),
      to: t('auto.hqPlus.report.toNewChat', 'new HQ chat'),
      send
    }
  }
  return {
    label: card.job
      ? t('auto.hqPlus.job.replyLabel', 'Answer this job')
      : t('auto.hqPlus.replyLabel', 'Answer this chat'),
    placeholder: t('auto.hqPlus.replyHint', 'Answer, or add to a button…'),
    to: card.job
      ? t('auto.hqPlus.job.replyTo', 'a chat that will do it')
      : (card.address ?? card.project),
    send
  }
}

/** Custom build (hq-plus-instant): the owner's words as a chat with no thread reads them. */
export function hqPlusAnswerPrompt(about: string | null, words: string): string {
  return [
    about
      ? `Orca+ · the owner answered your last turn from HQ+ («${about}»):`
      : 'Orca+ · the owner wrote to this chat from HQ+:',
    '"""',
    words,
    '"""'
  ].join('\n')
}

export type HqPlusCardWords = {
  /** The question, or what the person said; null when the card draws its own (a held message). */
  question: string | null
  /** A person's answer reads as text, with its paragraphs and lists. */
  said: boolean
  rows: { name: string; words: string }[]
  /** What a person's answer answers: the owner's own words when the reader found them, else the waiting. */
  context: {
    who: string
    asked: string
    /** The routing rule's note, when it left the answer for the owner. */
    why: string | null
    files: { count: number; label: string } | null
  } | null
  body: string | null
}

export function hqPlusCardWords(card: HqPlusCard, t: HqPlusTranslate): HqPlusCardWords {
  const { report } = card
  const words = {
    question: card.type === 'approve' ? null : hqPlusQuestionOf(card),
    said: card.type === 'reply',
    rows: [],
    context: null,
    body: null
  }
  if (report?.done || report?.next || report?.found) {
    const rows: [string, string | null | undefined][] = [
      [t('auto.hqPlus.found', 'found'), report.found],
      [card.job ? t('auto.hqPlus.did', 'did') : t('auto.hqPlus.done', 'done'), report.done],
      [t('auto.hqPlus.next', 'next'), report.next],
      [t('auto.hqPlus.learned', 'learned'), report.ask ? report.learned : null]
    ]
    return { ...words, rows: rows.flatMap(([name, said]) => (said ? [{ name, words: said }] : [])) }
  }
  const answer = hqPlusAnswerOf(card)
  if (answer) {
    const asked = answer.asked ? hqPlusSaid(answer.asked).text : ''
    const { files } = hqPlusSaid(answer.reply, answer.author)
    return {
      ...words,
      context: {
        who: asked
          ? t('auto.hqPlus.convo.youAsked', 'You asked')
          : t('auto.hqPlus.convo.waiting', 'Waiting'),
        asked: asked || answer.question,
        why: (card.body ?? '').split('\n')[2]?.trim() || null,
        files:
          files > 0
            ? {
                count: files,
                label: t('auto.hqPlus.files', '{{count}} file(s) ↗', { count: files })
              }
            : null
      }
    }
  }
  // A report's bell often says its title again; the Mac draws a report from its file.
  const again = card.type === 'report' && card.body?.trim() === words.question?.trim()
  return { ...words, body: card.type === 'approve' || again ? null : card.body }
}
