import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { IncomingReview, IncomingTarget } from '../../../../../shared/hq-incoming-review'
import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import type { HqPlusLogContext } from './HqPlusLog'
import { incomingLink } from './incoming-review'

type Open = HqPlusLogContext['openLink']

// Board places independent parts in their own queues. A folded log copy cannot act on them.
export function IncomingSiblings({ parts }: { parts: readonly HqPlusCard[] }) {
  const t = useTranslate()
  return (
    <details className="mt-2 text-xs [overflow-wrap:anywhere]">
      <summary className="cursor-pointer text-muted-foreground">
        {t('auto.hqIncoming.related', 'Also in this conversation · Read only')} ({parts.length})
      </summary>
      {parts.map((part) => (
        <div key={part.id} className="mt-2 select-text border-l-2 border-border pl-2">
          <p dir="auto" className="font-medium">
            {part.title}
          </p>
          {part.body && part.body !== part.title && (
            <p dir="auto" className="whitespace-pre-wrap [unicode-bidi:plaintext]">
              {part.body}
            </p>
          )}
        </div>
      ))}
    </details>
  )
}

export function humanText(text?: string | null): string {
  return (text ?? '')
    .replace(/\b(?:[0-9a-f]{24,}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function chatCaption(value?: string | null) {
  const text = humanText(value)
  const clean = text.replace(/^chat\//, '').replace(/\s*·\s*[0-9a-f]{6,12}$/i, '')
  const readable = text.startsWith('chat/') ? clean.replace(/[-_]+/g, ' ') : clean
  return readable.length > 60 ? `${readable.slice(0, 58)}…` : readable
}
export function incomingChatTitle(
  target: Pick<IncomingTarget, 'kind' | 'label'> & { sessionId?: string },
  chatOf: HqPlusLogContext['chatOf']
) {
  const session = target.kind === 'chat' && target.sessionId ? chatOf(target.sessionId) : null
  const item = session?.item?.kind === 'chat' ? session.item : null
  return chatCaption(item?.tab.customLabel || session?.name || item?.tab.label || target.label)
}

export function incomingTitle(review: IncomingReview): string {
  const summary = humanText(review.summary)
  const question = humanText(review.question)
  const work = humanText(review.work)
  const original = humanText(review.original)
  // A generated description can repeat all the metadata and the quote already on this card.
  const repeats =
    (original && summary.includes(original)) ||
    (question && summary.includes(question)) ||
    (review.author && summary.includes(review.author) && summary.length > 96)
  return (
    (!repeats && summary.length <= 110 && summary) ||
    question ||
    (!work.startsWith('chat/') && work) ||
    original.slice(0, 96) ||
    summary
  )
}

function sourceTime(at: number | undefined, locale: string): string | null {
  return at && Number.isFinite(at) && at > 0 && at < 8640000000000000
    ? new Date(at).toLocaleString(locale, {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit'
      })
    : null
}

function Link({
  url,
  open,
  children
}: {
  url: string | null | undefined
  open: Open
  children: React.ReactNode
}) {
  const href = incomingLink(url)
  return href ? (
    <Button
      type="button"
      variant="link-quiet"
      size="inlineText"
      onClick={(event) => open(href, event)}
    >
      {children}
      <ExternalLink className="size-3" aria-hidden />
    </Button>
  ) : null
}

export function IncomingOriginal({ review, open }: { review: IncomingReview; open: Open }) {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const limited = review.original.length > 220 || review.original.split('\n').length > 3
  return (
    <div className="space-y-1">
      <blockquote
        dir="auto"
        className="select-text border-l-2 border-border pl-2 whitespace-pre-wrap [unicode-bidi:plaintext]"
      >
        {!review.original
          ? t('auto.hqIncoming.noOriginal', 'The original message is unavailable.')
          : !limited || expanded
            ? review.original
            : `${review.original.split('\n').slice(0, 3).join('\n').slice(0, 220)}…`}
      </blockquote>
      {limited && (
        <Button
          type="button"
          variant="link-muted"
          size="inlineText"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? t('auto.hqIncoming.less', 'Show less')
            : t('auto.hqIncoming.more', 'Show full message')}
        </Button>
      )}
      <Link url={review.link} open={open}>
        {t('auto.hqIncoming.source', 'Source')}
      </Link>
    </div>
  )
}

export function IncomingEvidence({
  review,
  chat,
  open
}: {
  review: IncomingReview
  chat?: IncomingTarget
  open: Open
}) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const rawWork = humanText(chat && chat.work !== chat.label ? chat.work : review.work)
  const work = [humanText(review.original), incomingTitle(review)].includes(rawWork) ? '' : rawWork
  const project = humanText(chat?.project)
  const question =
    humanText(review.question) === incomingTitle(review) ? '' : humanText(review.question)
  const why = humanText(chat?.why) || humanText(review.reasons[0])
  const doubt =
    humanText(review.doubts?.[0]) ||
    humanText(
      review.evidence.find((item) => item.relation === 'competes' || item.kind === 'conflict')
        ?.title
    )
  return (
    <div className="space-y-1">
      {(work || project) && (
        <p className="font-medium">{[project, work].filter(Boolean).join(' · ')}</p>
      )}
      {question && question !== work && (
        <p>
          <span className="text-muted-foreground">
            {t('auto.hqIncoming.question', 'Question')} ·{' '}
          </span>
          <bdi>{question}</bdi>{' '}
          <Link url={review.questionLink} open={open}>
            {t('auto.hqIncoming.openQuestion', 'View question')}
          </Link>
        </p>
      )}
      {why && <p className="text-xs text-muted-foreground">{why}</p>}
      {doubt && (
        <p className="rounded-md bg-muted px-2 py-1.5">
          <strong>{t('auto.hqIncoming.check', 'Check first')} · </strong>
          {doubt}
        </p>
      )}
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">{t('auto.hqIncoming.details', 'Details')}</summary>
        <div className="mt-1 space-y-1.5 select-text">
          {review.questionLink && (!question || question === work) && (
            <Link url={review.questionLink} open={open}>
              {t('auto.hqIncoming.openQuestion', 'View question')}
            </Link>
          )}
          {Array.from(new Set([...review.reasons, ...(review.doubts ?? [])]))
            .filter((x) => x !== why && x !== doubt)
            .map((reason) => (
              <p key={reason}>{reason}</p>
            ))}
          {review.evidence.map((fact, index) => (
            <p key={fact.id ?? fact.kind + index}>
              {fact.supersedes && <strong>{t('auto.hqIncoming.newVersion', 'Updated')} · </strong>}
              {fact.relation === 'competes' && (
                <strong>{t('auto.hqIncoming.alternative', 'Alternative')} · </strong>
              )}
              {fact.at ? <span>{sourceTime(fact.at, locale)} · </span> : null}
              <bdi>{fact.title}</bdi>{' '}
              <Link url={fact.url} open={open}>
                {t('auto.hqIncoming.source', 'Source')}
              </Link>
            </p>
          ))}
          <p>
            {t('auto.hqIncoming.version', 'Version')} · <code>{review.revision}</code>
          </p>
          {chat && (
            <p>
              {t('auto.hqIncoming.recipient', 'Destination')} · {chat.room} · {chat.label} ·{' '}
              <code>{chat.id}</code>
            </p>
          )}
        </div>
      </details>
    </div>
  )
}

export function IncomingRecipient({
  review,
  chat,
  disabled,
  chatOf,
  onChoose
}: {
  review: IncomingReview
  chat?: IncomingTarget
  disabled: boolean
  chatOf: HqPlusLogContext['chatOf']
  onChoose: (target: string) => void
}) {
  const t = useTranslate()
  const name = (item: IncomingTarget) =>
    [
      item.kind === 'new'
        ? t('auto.hqIncoming.new', 'New chat')
        : t('auto.hqIncoming.chat', 'Chat'),
      incomingChatTitle(item, chatOf)
    ]
      .filter(Boolean)
      .join(' · ')
  if (!review.targets.length) {
    return (
      <p className="font-medium">
        {t(
          'auto.hqIncoming.noChat',
          'No eligible chat. Check the task and the active chat on this Mac, then refresh.'
        )}
      </p>
    )
  }
  if (chat && review.targets.length === 1) {
    return <p className="border-t pt-2 font-medium">{name(chat)}</p>
  }
  return (
    <Select disabled={disabled} value={chat?.id ?? ''} onValueChange={onChoose}>
      <SelectTrigger
        size="sm"
        className="w-full min-w-0 text-xs"
        aria-label={t('auto.hqIncoming.recipient', 'Destination')}
      >
        <SelectValue placeholder={t('auto.hqIncoming.choose', 'Choose a task and chat')}>
          {chat ? name(chat) : undefined}
        </SelectValue>
      </SelectTrigger>
      <SelectContent
        position="popper"
        className="plugin-security-chrome max-w-[var(--radix-select-trigger-width)]"
      >
        {review.targets.map((item) => (
          <SelectItem
            key={item.id}
            value={item.id}
            className="whitespace-normal [overflow-wrap:anywhere]"
          >
            <span className="block text-[13px] font-medium">{name(item)}</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">
              {[humanText(item.project), item.work !== item.label ? humanText(item.work) : null]
                .filter(Boolean)
                .join(' · ')}
            </span>
            {incomingChatTitle(item, chatOf) !== item.label && (
              <bdi className="mt-0.5 block text-xs text-muted-foreground">{item.label}</bdi>
            )}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** The owner's own text, while its delivery is not confirmed yet. */
export function IncomingSentText({ draft }: { draft: { body: string; note: string } }) {
  const t = useTranslate()
  return (
    <details className="text-xs">
      <summary className="cursor-pointer">
        {t('auto.hqIncoming.body', 'Text for the agent')}
      </summary>
      <p className="mt-1 select-text whitespace-pre-wrap">{draft.body}</p>
      {draft.note && <p className="mt-1 select-text whitespace-pre-wrap">{draft.note}</p>}
    </details>
  )
}
