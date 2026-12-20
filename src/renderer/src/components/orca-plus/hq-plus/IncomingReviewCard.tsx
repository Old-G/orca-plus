import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import type { HqPlusLogItem } from '../../../../../shared/hq-plus-log'
import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import { incomingConversation } from '../../../../../shared/hq-plus-incoming'
import { Pencil } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { SecuritySurface } from '@/components/ui/security-surface'
import { IncomingPacket } from './IncomingPacket'
import { useTranslate } from '@/i18n/use-translate'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import {
  IncomingCard,
  canPreview,
  chosenChat,
  incomingDraft,
  type IncomingRequest
} from './incoming-review'
import { IncomingDecision } from './IncomingDecision'
import {
  IncomingEvidence,
  IncomingOriginal,
  IncomingRecipient,
  IncomingSiblings,
  humanText
} from './IncomingContext'
import { IncomingBrief, incomingBrief } from './IncomingBrief'
import {
  INCOMING_DECIDED,
  INCOMING_MODE_CHANGED,
  useIncomingMessages,
  useIncomingReview
} from './use-incoming-review'
import type { HqPlusLogContext } from './HqPlusLog'

export type IncomingContext = {
  incoming?: Map<string, IncomingCard>
  indexIncoming?: (id: string, words: string) => void
}

export function incomingRow(item: HqPlusLogItem, ctx: HqPlusLogContext, bare: boolean) {
  if (item.kind === 'card') {
    const mixed = incomingConversation(item)
    const reviews = (mixed?.reviews ?? [item]).flatMap((part) =>
      part.inbox && isIncomingReview(part.inbox) ? [part.inbox] : []
    )
    if (reviews.length) {
      return (
        <div id={bare ? undefined : `hqp-${item.id}`} className="min-w-0">
          {reviews.map((inbox) => (
            <IncomingReviewCard key={inbox.id} item={inbox} ctx={ctx} />
          ))}
          {mixed && mixed.siblings.length > 0 && <IncomingSiblings parts={mixed.siblings} />}
        </div>
      )
    }
  }
  return null
}

type Props = { item: PulseInboxItem; ctx: HqPlusLogContext }

export function IncomingReviewCard({ item, ctx }: Props) {
  const request = useIncomingReview()
  const t = useTranslate()
  if (!request) {
    return (
      <div className="space-y-2 p-2 text-sm [overflow-wrap:anywhere]">
        <strong>{humanText(item.title)}</strong>
        <blockquote className="select-text whitespace-pre-wrap">{item.body}</blockquote>
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.hqIncoming.local',
            'Read only. Review this message in Board → Approve on the Mac.'
          )}
        </p>
      </div>
    )
  }
  return (
    <LocalCard
      key={JSON.stringify([ctx.hqPath, item.id])}
      item={item}
      ctx={ctx}
      request={request}
    />
  )
}

function LocalCard({ item, ctx, request }: Props & { request: IncomingRequest }) {
  const t = useTranslate()
  const [card] = useState(() => ctx.incoming?.get(item.id) ?? new IncomingCard(item.id))
  const view = useSyncExternalStore(card.subscribe, card.current, card.current)
  const { review, preview, busy, problem, outcome, compare } = view
  const draft = incomingDraft(view)
  const chat = chosenChat(view)
  const [collapsed, setCollapsed] = useState(true)
  const [edit, setEdit] = useState(
    () => view.edits.body !== undefined || view.edits.note !== undefined
  )
  const [skip, setSkip] = useState(false)
  const pending = outcome === 'queued' || outcome === 'unknown'
  const blocked = !!review?.blockers.length || !review?.targets.length
  const failed = !!problem && problem !== 'expired'
  const canEdit = !!review && !outcome && !busy && !compare && !failed
  const brief = incomingBrief(item, ctx.chatOf, ctx.now)
  const { indexIncoming } = ctx
  const labels = useIncomingMessages()
  const run = (action: Parameters<IncomingCard['run']>[0]) => {
    setSkip(false)
    void card.run(action, request, view).then((status) => {
      if (status) {
        if (status === 'accepted' || status === 'skipped') {
          toast.success(labels[status])
        }
        window.dispatchEvent(new Event(INCOMING_DECIDED))
        ctx.onChanged()
      }
    })
  }
  useLayoutEffect(() => {
    ctx.incoming?.set(item.id, card)
    setSkip(false)
    if (collapsed) {
      return
    }
    if (!card.current().outcome) {
      void card.run('inspect', request)
    }
    const changed = () => {
      if (card.current().preview || card.current().busy === 'preview') {
        card.invalidate()
      }
      setSkip(false)
    }
    window.addEventListener(INCOMING_MODE_CHANGED, changed)
    return () => {
      window.removeEventListener(INCOMING_MODE_CHANGED, changed)
      card.invalidate()
    }
  }, [card, collapsed, item.id, item.refId, item.title, item.body, ctx.incoming, request])
  useEffect(() => {
    if (!preview) {
      return
    }
    const expire = () => card.expire(preview)
    const timer = window.setTimeout(expire, Math.max(0, preview.expires - Date.now() + 1))
    window.addEventListener('focus', expire)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', expire)
    }
  }, [preview, card])
  const sourceWords = [brief.summary, brief.author, brief.label, brief.work]
  const reviewWords = [review?.summary, review?.work, review?.author, chat?.label, chat?.work]
  const searchable = [...sourceWords, ...reviewWords].join(' ')
  useEffect(() => {
    indexIncoming?.(item.id, searchable)
  }, [indexIncoming, item.id, searchable])
  const status = outcome ?? problem
  const editable =
    !preview && !outcome && (edit || compare || (failed && !!Object.keys(view.edits).length))
  return (
    <SecuritySurface>
      <article
        data-incoming=""
        className="min-w-0 space-y-2 rounded-md border border-border bg-card p-3 text-[13px] leading-snug text-card-foreground [overflow-wrap:anywhere]"
        aria-busy={!!busy}
      >
        <IncomingBrief
          brief={brief}
          review={collapsed && !pending && review?.original !== brief.original ? undefined : review}
          chat={chat}
          pending={pending}
          expanded={!collapsed}
          onToggle={() => {
            setCollapsed(!collapsed)
            setSkip(false)
          }}
        />
        {!collapsed &&
          (review ? (
            <>
              {!preview && (
                <IncomingOriginal key={review.revision} review={review} open={ctx.openLink} />
              )}
              {!preview && <IncomingEvidence review={review} chat={chat} open={ctx.openLink} />}
              {!!review.blockers.length && (
                <p className="rounded-md bg-muted p-2 text-xs">
                  {review.blockers.map(humanText).join(' ')}
                </p>
              )}
              {!preview && !outcome && (
                <IncomingRecipient
                  review={review}
                  chat={chat}
                  chatOf={ctx.chatOf}
                  disabled={!canEdit}
                  onChoose={(target) => {
                    card.change({ target })
                    setSkip(false)
                  }}
                />
              )}
              {pending && !!Object.keys(view.edits).length && (
                <details className="text-xs">
                  <summary className="cursor-pointer">
                    {t('auto.hqIncoming.body', 'Text for the agent')}
                  </summary>
                  <p className="mt-1 select-text whitespace-pre-wrap">{draft.body}</p>
                  {draft.note && (
                    <p className="mt-1 select-text whitespace-pre-wrap">{draft.note}</p>
                  )}
                </details>
              )}
              {!preview && !editable && !outcome && !blocked && draft.note && (
                <p>
                  <span className="text-muted-foreground">
                    {t('auto.hqIncoming.next', 'Next step')} ·{' '}
                  </span>
                  {draft.note}
                </p>
              )}
              {editable && (
                <div className="space-y-2">
                  <label className="block space-y-1 text-xs">
                    <span>{t('auto.hqIncoming.body', 'Text for the agent')}</span>
                    <Textarea
                      rows={4}
                      maxLength={12000}
                      value={draft.body}
                      disabled={!canEdit}
                      aria-invalid={!draft.body.trim() || draft.body.length > 12000}
                      className="text-[13px] md:text-[13px]"
                      onChange={(event) => card.change({ body: event.currentTarget.value })}
                    />
                  </label>
                  <label className="block space-y-1 text-xs">
                    <span>{t('auto.hqIncoming.next', 'Next step')}</span>
                    <Textarea
                      rows={2}
                      maxLength={2000}
                      value={draft.note}
                      disabled={!canEdit}
                      aria-invalid={draft.note.length > 2000}
                      className="min-h-12 text-[13px] md:text-[13px]"
                      onChange={(event) => card.change({ note: event.currentTarget.value })}
                    />
                  </label>
                </div>
              )}
              {preview && (
                <IncomingPacket
                  key={preview.token}
                  preview={preview}
                  chatOf={ctx.chatOf}
                  onEdit={() => {
                    card.invalidate()
                    setEdit(true)
                  }}
                  onConfirm={() => run('confirm')}
                />
              )}
            </>
          ) : (
            <blockquote className="select-text whitespace-pre-wrap">{item.body}</blockquote>
          ))}
        {status && (!collapsed || outcome === 'accepted' || outcome === 'skipped') && (
          <div role="status" className="space-y-1 text-xs">
            <p className="font-medium">{humanText(view.reason) || labels[status]}</p>
          </div>
        )}
        {!collapsed && !preview && (
          <>
            {busy && (
              <p role="status" className="text-xs text-muted-foreground">
                {busy === 'confirm'
                  ? t('auto.hqIncoming.confirming', 'Waiting for a receipt…')
                  : t('auto.hqIncoming.loading', 'Checking…')}
              </p>
            )}
            {compare && !failed && !outcome && (
              <p role="status">
                {t(
                  'auto.hqIncoming.compare',
                  'The message, task or chat changed. Compare the latest version with your draft.'
                )}
              </p>
            )}
            {skip && (
              <p>
                {t(
                  'auto.hqIncoming.skipWarning',
                  'Close this card without passing the message to a chat?'
                )}
              </p>
            )}
            {!outcome && !failed && !blocked && review && (
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.hqIncoming.internal',
                  'For the agent only. Replying to a person is a separate action.'
                )}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-end gap-1">
              {pending || (failed && !outcome) ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!!busy}
                  onClick={() => run(pending ? 'status' : 'inspect')}
                >
                  {pending
                    ? t('auto.hqIncoming.status', 'Check status')
                    : t('auto.hqIncoming.refresh', 'Refresh')}
                </Button>
              ) : !!outcome || !review || busy ? null : compare ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => card.reconcile(false)}
                  >
                    {t('auto.hqIncoming.useLatest', 'Use updated text')}
                  </Button>
                  {Object.keys(view.edits).length > 0 && (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => {
                        card.reconcile(true)
                        setEdit(true)
                      }}
                    >
                      {t('auto.hqIncoming.keep', 'Keep my edits')}
                    </Button>
                  )}
                </>
              ) : skip ? (
                <>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setSkip(false)}>
                    {t('auto.hqIncoming.cancel', 'Cancel')}
                  </Button>
                  <IncomingDecision key="skip" onDecide={() => run('skip')}>
                    {t('auto.hqIncoming.skip', 'Do not pass on')}
                  </IncomingDecision>
                </>
              ) : (
                <>
                  {review.canSkip && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost-muted"
                      className="mr-auto"
                      onClick={() => setSkip(true)}
                    >
                      {t('auto.hqIncoming.skip', 'Do not pass on')}
                    </Button>
                  )}
                  {blocked ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => run('inspect')}
                    >
                      {t('auto.hqIncoming.refresh', 'Refresh')}
                    </Button>
                  ) : (
                    <>
                      {!edit && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setEdit(true)}
                        >
                          <Pencil aria-hidden className="size-3.5" />
                          {t('auto.hqIncoming.edit', 'Edit')}
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        disabled={!canPreview(view)}
                        onClick={() => run('preview')}
                      >
                        {t('auto.hqIncoming.preview', 'Review text')}
                      </Button>
                    </>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </article>
    </SecuritySurface>
  )
}
