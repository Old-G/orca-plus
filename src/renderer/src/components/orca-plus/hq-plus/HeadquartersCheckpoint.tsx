// Custom build (headquarters)
import { translate } from '@/i18n/i18n'
import { sourceLabel, type HeadquartersCard } from '../../../../../shared/hq-headquarters'
import {
  decisionTitle,
  nextLabel,
  stoppedLabel
} from '../../../../../shared/hq-plus-views/headquarters-copy'
import { headquartersWords, updateTime } from './headquarters-overview-copy'

function sourceName(source: string) {
  switch (source) {
    case 'lead':
      return translate('auto.headquartersOverview.lead', 'Lead')
    case 'owner':
      return translate('auto.headquartersOverview.owner', 'Owner')
    case 'Plan':
      return translate('auto.headquartersOverview.plan', 'Plan')
    case 'Chat':
      return translate('auto.headquartersOverview.chat', 'Chat')
    default:
      return source
  }
}

export function WorkCheckpoint({
  card,
  children
}: {
  card: HeadquartersCard
  children?: React.ReactNode
}) {
  const words = headquartersWords()
  return (
    <div className="space-y-3 p-4 text-sm wrap-anywhere">
      <p className="text-xs text-muted-foreground">
        {card.plan || sourceName(card.origin)} · {updateTime(card.at)}{' '}
        {card.revision > 0 && ` · v${card.revision}`}
      </p>
      <h3 className="font-semibold">{card.title}</h3>
      {card.stopped && (
        <p className="whitespace-pre-wrap">
          <strong>
            {stoppedLabel(card.stopped, words)} · {updateTime(card.stopped.at)}
          </strong>
          <br />
          {card.stopped.text}
        </p>
      )}
      {!!card.total && (
        <div className="text-xs text-muted-foreground">
          {translate(
            'auto.headquartersOverview.planProgress',
            'Plan · {{finished}}/{{total}} steps closed',
            { finished: card.finished, total: card.total }
          )}
          {card.measuredAt && (
            <>
              {' '}
              · {translate('auto.headquartersOverview.changed', 'Changed')}{' '}
              {updateTime(card.measuredAt)}
            </>
          )}
          {card.previous && (
            <p>
              {translate('auto.headquartersOverview.previous', 'Previous')} ·{' '}
              {card.previous.finished}/{card.previous.total} · {updateTime(card.previous.at)}
            </p>
          )}
        </div>
      )}
      {card.goal && card.goal !== card.title && (
        <p>
          <strong>
            {translate('auto.headquartersOverview.goal', 'Goal')} · {sourceName(card.origin)}
          </strong>
          <br />
          {card.goal}
        </p>
      )}
      {card.next && (
        <p>
          <strong>{translate('auto.headquartersOverview.nextStep', 'Next step')}</strong>
          <br />
          {nextLabel(card, words)}
        </p>
      )}
      {card.decision && (
        <p>
          <strong>{translate('auto.headquartersOverview.lastDecision', 'Last decision')}</strong>
          <br />
          {card.decision}
        </p>
      )}
      {sourceLabel(card) && (
        <p>
          {translate('auto.headquartersOverview.linkedChat', 'Linked chat')} · {sourceLabel(card)}
        </p>
      )}
      {card.address && (
        <p>
          {card.plan
            ? translate('auto.headquartersOverview.leadChat', 'Lead chat')
            : translate('auto.headquartersOverview.linkedChat', 'Linked chat')}{' '}
          · {card.address}
        </p>
      )}
      {card.review && (
        <p>
          {translate(
            'auto.headquartersOverview.noLead',
            'No confirmed lead. Check the assignment before passing work.'
          )}
        </p>
      )}
      {card.decisions.map((d) => (
        <p key={d.id}>
          <strong>{sourceName(d.source)}</strong> · {decisionTitle(card, d, words)}
        </p>
      ))}
      {card.questions.map((q) => (
        <div key={q.id} className="space-y-2 border-t pt-3">
          <p className="text-xs text-muted-foreground">
            {q.source}
            {q.waitingOn && ` · ${q.waitingOn}`}{' '}
            {q.observedAt ? (
              <>
                {' '}
                · {translate('auto.headquartersOverview.threadActivity', 'Thread activity')}{' '}
                {updateTime(q.observedAt)}
              </>
            ) : (
              ''
            )}{' '}
            ·{' '}
            {q.pending
              ? translate('auto.headquartersOverview.askAnswer', 'Unread answer')
              : q.open
                ? translate('auto.headquartersOverview.awaiting', 'Waiting')
                : translate('auto.headquartersOverview.closed', 'Closed')}
          </p>
          {q.reading && (
            <p className="text-xs text-muted-foreground">
              {[
                q.reading.scope,
                q.reading.reason,
                q.reading.reason && q.reading.attemptedAt
                  ? translate('auto.headquartersOverview.attempted', 'Attempted {{time}}', {
                      time: updateTime(q.reading.attemptedAt)
                    })
                  : null,
                q.reading.checkedAt
                  ? translate('auto.headquartersOverview.lastRead', 'Last read {{time}}', {
                      time: updateTime(q.reading.checkedAt)
                    })
                  : translate('auto.headquartersOverview.notRead', 'No confirmed read')
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}
          <p className="font-medium">{q.title}</p>
          {q.answers.map((answer) => (
            <blockquote key={answer.id} className="border-l-2 pl-3">
              <div className="text-xs text-muted-foreground">
                {answer.correction
                  ? translate('auto.headquartersOverview.correction', 'Correction')
                  : translate('auto.headquartersOverview.answer', 'Answer')}{' '}
                · {updateTime(answer.at)}
              </div>
              {answer.text}
            </blockquote>
          ))}
        </div>
      ))}
      {children}
    </div>
  )
}
