import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  GitPullRequest,
  MessageCircleQuestion
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SlackIcon } from '@/components/icons/SlackIcon'
import { ClickUpIcon } from '@/components/icons/ClickUpIcon'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import type {
  IncomingProvider,
  IncomingReview,
  IncomingTarget
} from '../../../../../shared/hq-incoming-review'
import { HQ_INTAKE_KIND, readHqIntake } from '../../../../../shared/hq-slack-intake'
import {
  HQ_WAITING_REPLY_KIND,
  readHqWaitingReplyRef
} from '../../../../../shared/hq-waiting-reply-bell'
import { hqSourceService } from '../../../../../shared/hq-source-link'
import { humanText, incomingTitle, chatCaption, incomingChatTitle } from './IncomingContext'
import { HqPlusOgeHint } from './HqPlusOgeHint'
import type { HqPlusLogContext } from './HqPlusLog'

const services = { slack: 'Slack', clickup: 'ClickUp', gitlab: 'GitLab' }
const icons = {
  slack: SlackIcon,
  clickup: ClickUpIcon,
  gitlab: GitPullRequest,
  unknown: MessageCircleQuestion
}

// Keep a long queue cheap. Only opening a single row asks the host for evidence and permitted chats.
export function incomingBrief(
  item: PulseInboxItem,
  chatOf: HqPlusLogContext['chatOf'],
  now: number
) {
  const reply = item.kind === HQ_WAITING_REPLY_KIND ? readHqWaitingReplyRef(item.refId) : null
  const intake = item.kind === HQ_INTAKE_KIND ? readHqIntake(item.refId) : null
  const session = reply?.sessionId ? chatOf(reply.sessionId) : null
  const listed = session?.item?.kind === 'chat' ? session.item : null
  const chatName = listed?.tab.customLabel || session?.name || listed?.tab.label
  const route = intake?.route
  const proposed =
    route &&
    !intake?.newMark &&
    route.target !== 'new' &&
    !intake?.waitingReview &&
    !intake?.sent &&
    !intake?.taken &&
    !intake?.notMine?.some((other) => other.chat === route.target)
      ? route.targetTitle
      : null
  const via = hqSourceService(reply?.replyLink ?? reply?.link ?? intake?.permalink ?? '')
  const channel = intake?.channel
  const source: IncomingProvider =
    via === 'gitlab' || via === 'clickup' || via === 'slack'
      ? via
      : channel === 'gitlab' || channel === 'clickup'
        ? channel
        : channel && /^[CDG][A-Z0-9]+$/.test(channel)
          ? 'slack'
          : 'unknown'
  const replyAt = Number(reply?.replyTs) * 1000
  const at =
    intake?.lastAt ||
    intake?.at ||
    (Number.isFinite(replyAt) && replyAt > 1e12 && replyAt < 1e13 ? replyAt : undefined)
  const original = reply?.reply || intake?.text || item.body || ''
  const summary =
    humanText(intake?.summary) ||
    humanText(reply?.question) ||
    humanText(intake?.source) ||
    humanText(item.title)
  return {
    item,
    source,
    at,
    now,
    summary,
    original,
    author: humanText(reply?.author ?? intake?.author),
    work: humanText(intake?.source || intake?.project || reply?.project),
    chatOf,
    label: chatCaption(chatName || proposed),
    pending: !!intake?.deliveryPending
  }
}

export function IncomingBrief({
  brief,
  review,
  chat,
  expanded,
  onToggle,
  pending
}: {
  brief: ReturnType<typeof incomingBrief>
  review?: IncomingReview
  chat?: IncomingTarget
  expanded: boolean
  onToggle: () => void
  pending: boolean
}) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const source = review?.source ?? brief.source
  const Icon = icons[source] ?? MessageCircleQuestion
  const at = review ? review.evidence.find((entry) => entry.kind === 'source')?.at : brief.at
  const author = review ? humanText(review.author) : brief.author
  const title = review ? incomingTitle(review) : brief.summary
  const text = review?.original ?? brief.original
  const scope = review ? humanText(chat?.work || review.work) || brief.work : brief.work
  const work = scope.length > 72 ? `${scope.slice(0, 70)}…` : scope
  const label = review ? (chat ? incomingChatTitle(chat, brief.chatOf) : '') : brief.label
  const doubt = humanText(review?.doubts?.[0])
  const unassigned = !label || !!review?.blockers.length
  const uncertain = pending || (!review && brief.pending)
  const date = at && Number.isFinite(at) && at > 0 && at < 8640000000000000 ? new Date(at) : null
  const action = uncertain
    ? t('auto.hqIncoming.status', 'Check status')
    : !review && source === 'unknown'
      ? t('auto.hqIncoming.verify', 'Check source')
      : unassigned
        ? t('auto.hqIncoming.pick', 'Choose chat')
        : t('auto.hqIncoming.review', 'Review')
  return (
    <div className="space-y-1.5">
      <Button
        type="button"
        size="inlineInherit"
        variant="ghost-inset"
        aria-expanded={expanded}
        className="flex w-full flex-col items-stretch gap-1.5 text-left font-normal whitespace-normal"
        onClick={onToggle}
      >
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <bdi className="max-w-full truncate text-[13px] font-semibold text-foreground">
            {author && !/^(someone|unknown|неизвестно)$/i.test(author)
              ? author
              : t('auto.hqIncoming.noAuthor', 'Unknown author')}
          </bdi>
          <span className="inline-flex items-center gap-1">
            <Icon className="size-3.5" aria-hidden />
            {source === 'unknown'
              ? t('auto.hqIncoming.noSource', 'Unknown source')
              : services[source]}
          </span>
          <span className="ml-auto tabular-nums">
            {date
              ? date.toLocaleString(locale, {
                  ...(date.toDateString() === new Date(brief.now).toDateString()
                    ? {}
                    : { day: 'numeric', month: 'short' }),
                  hour: '2-digit',
                  minute: '2-digit'
                })
              : t('auto.hqIncoming.noTime', 'Time unknown')}
          </span>
          {expanded && <ChevronDown className="size-4" aria-hidden />}
        </span>
        {(!expanded || title !== humanText(text)) && (
          <span className="line-clamp-2 text-sm font-semibold leading-snug">
            {title || t('auto.hqIncoming.incoming', 'Incoming message')}
          </span>
        )}
      </Button>
      {!expanded && (
        <>
          {text && humanText(text) !== title && (
            <p
              dir="auto"
              className="line-clamp-2 select-text leading-snug text-foreground [unicode-bidi:plaintext]"
            >
              {text}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-0.5">
            <div className="min-w-0 flex-1 basis-40 text-xs leading-relaxed text-muted-foreground">
              {uncertain
                ? t('auto.hqIncoming.await', 'Awaiting receipt from the chat')
                : doubt ||
                  (unassigned ? (
                    <span className="inline-flex items-center gap-1 font-medium text-status-warning-foreground">
                      <MessageCircleQuestion className="size-3.5 shrink-0" aria-hidden />
                      {t('auto.hqIncoming.where', 'Which agent should get this?')}
                    </span>
                  ) : (
                    <span>
                      {work && scope !== title && scope !== humanText(text) && (
                        <>
                          <bdi>{work}</bdi>{' '}
                          <ArrowRight className="inline size-3" aria-hidden />{' '}
                        </>
                      )}
                      {t('auto.hqIncoming.proposed', 'Suggested chat')}{' '}
                      <bdi className="font-medium text-foreground">«{label}»</bdi>?
                    </span>
                  ))}
            </div>
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="ml-auto h-7"
              onClick={onToggle}
            >
              {action}
              <ChevronRight className="size-3.5" aria-hidden />
            </Button>
          </div>
        </>
      )}
      <HqPlusOgeHint item={brief.item} />
    </div>
  )
}
