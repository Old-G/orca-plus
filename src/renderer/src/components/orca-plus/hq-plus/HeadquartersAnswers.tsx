// Custom build (headquarters): only actions offered by the current Pulse item, on its exact answer.
import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import { translate } from '@/i18n/i18n'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { isHqFeed } from '../../../../../shared/hq-plus-rpc-readers'
import { readHeadquarters, type HeadquartersCard } from '../../../../../shared/hq-headquarters'
import {
  HQ_WAITING_REPLY_ACTION,
  HQ_WAITING_REPLY_KIND,
  readHqWaitingReplyRef
} from '../../../../../shared/hq-waiting-reply-bell'
import { withHqWaitingReplyReserved } from '../pulse-bell/hq-waiting-reply-reservation'
import { runPulseBellAction } from '../pulse-bell/pulse-bell-actions'

type Question = HeadquartersCard['questions'][number]

function AnswerActions({
  card,
  question,
  reload
}: {
  card: HeadquartersCard
  question: Question
  reload: () => void
}) {
  const answer = question.answers.find((a) => a.id === question.pendingId)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const run = async (action: string) => {
    if (!question.pendingTs) {
      return
    }
    setBusy(true)
    try {
      const reserved = await withHqWaitingReplyReserved(
        { waitingId: question.id, replyTs: question.pendingTs },
        false,
        async () => {
          const inbox = await window.api.pulseBell.list()
          if (
            inbox.some(
              (item) =>
                isIncomingReview(item) &&
                readHqWaitingReplyRef(item.refId)?.waitingId === question.id
            )
          ) {
            setNotice(translate('auto.hqIncoming.open', 'Review in Board → Approve'))
            return true
          }
          const exact = inbox.filter((item) => {
            if (item.kind !== HQ_WAITING_REPLY_KIND || !item.actions.some((a) => a.id === action)) {
              return false
            }
            const ref = readHqWaitingReplyRef(item.refId)
            return (
              !!ref &&
              ref.waitingId === question.id &&
              ref.replyTs === question.pendingTs &&
              ref.sessionId === question.asker &&
              ref.reply === answer?.text
            )
          })
          const response = await window.api.runtime.call({
            method: 'hq.feed',
            params: { headquarters: { room: card.room } }
          })
          const snapshot =
            response.ok && isHqFeed(response.result)
              ? readHeadquarters(response.result.headquarters)
              : null
          const fresh = snapshot?.cards.find(
            (c) =>
              c.workId === card.workId && c.room === card.room && c.lead === card.lead && !c.review
          )
          const same = fresh?.questions.some(
            (q) =>
              q.id === question.id &&
              q.pending &&
              q.asker === card.lead &&
              q.pendingId === question.pendingId &&
              q.pendingTs === question.pendingTs
          )
          if (exact.length === 1 && same) {
            if (action === HQ_WAITING_REPLY_ACTION.deliver && card.lead) {
              const result = await window.api.pulseBell.passWaitingReply(
                question.id,
                question.pendingTs,
                card.lead
              )
              if (result.ok) {
                await window.api.pulseBell.markRead([exact[0].id])
              } else {
                setNotice(
                  result.reason === 'chat-closed'
                    ? 'Restore the asking chat before passing this answer.'
                    : result.alreadyRoutedElsewhere
                      ? 'This answer already went to another chat. Refresh the work before retrying.'
                      : 'The chat or answer changed. Refresh the work before retrying.'
                )
              }
            } else if (action === HQ_WAITING_REPLY_ACTION.skip) {
              await runPulseBellAction(exact[0], action)
            }
          } else {
            setNotice(
              'The current answer or its available actions changed. Refresh the work before retrying.'
            )
          }
          return true
        }
      )
      if (!reserved) {
        setNotice('This answer is already being sent.')
      }
      reload()
    } catch {
      setNotice('Could not confirm the action. Refresh the work before retrying.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <SecuritySurface>
      <div className="space-y-2 border-t pt-3 text-xs">
        <p>Pending · {question.title}</p>
        <p className="whitespace-pre-wrap">{answer?.text}</p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void run(HQ_WAITING_REPLY_ACTION.deliver)}
          >
            Pass to asking chat
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void run(HQ_WAITING_REPLY_ACTION.skip)}
          >
            Skip answer
          </Button>
        </div>
        {notice && <p role="status">{notice}</p>}
      </div>
    </SecuritySurface>
  )
}

export function HeadquartersAnswers({
  card,
  reload
}: {
  card: HeadquartersCard
  reload: () => void
}) {
  if (card.review || card.connectors?.length || !card.lead || isWebClientLocation()) {
    return null
  }
  return (
    <>
      {card.questions.map((q) =>
        q.pending && q.pendingTs && q.asker === card.lead && q.pendingId ? (
          <AnswerActions
            card={card}
            key={JSON.stringify([q.id, q.pendingTs])}
            question={q}
            reload={reload}
          />
        ) : null
      )}
    </>
  )
}
