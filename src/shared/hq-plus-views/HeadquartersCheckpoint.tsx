// Custom build (hq-plus-views): what a Headquarters work says when it is open, once for the Mac and the phone page.
import type { JSX, ReactNode } from 'react'
import { sourceLabel, type HeadquartersCard } from '../hq-headquarters'
import {
  decisionTitle,
  headquartersTime,
  nextLabel,
  stoppedLabel,
  type HeadquartersWords
} from './headquarters-copy'

export type HeadquartersWorkWords = HeadquartersWords & {
  /** Who a line comes from; one with no words here shows as it is. */
  origins: Record<'lead' | 'owner' | 'Plan' | 'Chat', string>
  planProgress: (steps: { finished: number; total: number }) => string
  measured: string
  previous: string
  goal: string
  nextStep: string
  lastDecision: string
  linkedChat: string
  leadChat: string
  noLead: string
  threadActivity: string
  awaiting: string
  closed: string
  attempted: (time: string) => string
  lastRead: (time: string) => string
  notRead: string
  correction: string
  answer: string
  close: string
}

/** The open work's name over its page, with the screen's own buttons after it. */
export function HeadquartersWorkBar({
  title,
  children
}: {
  title: string
  children: ReactNode
}): JSX.Element {
  return (
    <div className="flex items-center gap-1 border-b px-2 py-1">
      <h2 className="min-w-0 flex-1 truncate px-1 text-sm font-semibold">{title}</h2>
      {children}
    </div>
  )
}

// Its own text node: the Mac's letters keep their places to the pixel.
const DOT = '· '

export function HeadquartersCheckpoint({
  card,
  words,
  children
}: {
  card: HeadquartersCard
  words: HeadquartersWorkWords
  children?: ReactNode
}): JSX.Element {
  const updateTime = (at: number) => headquartersTime(at, words.locale)
  const sourceName = (source: string) =>
    (words.origins as Partial<Record<string, string>>)[source] ?? source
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
          {words.planProgress({ finished: card.finished, total: card.total })}
          {card.measuredAt && (
            <>
              {' '}
              · {words.measured} {updateTime(card.measuredAt)}
            </>
          )}
          {card.previous && (
            <p>
              {words.previous} · {card.previous.finished}/{card.previous.total} ·{' '}
              {updateTime(card.previous.at)}
            </p>
          )}
        </div>
      )}
      {card.goal && card.goal !== card.title && (
        <p>
          <strong>
            {words.goal} · {sourceName(card.origin)}
          </strong>
          <br />
          {card.goal}
        </p>
      )}
      {card.next && (
        <p>
          <strong>{words.nextStep}</strong>
          <br />
          {nextLabel(card, words)}
        </p>
      )}
      {card.decision && (
        <p>
          <strong>{words.lastDecision}</strong>
          <br />
          {card.decision}
        </p>
      )}
      {sourceLabel(card) && (
        <p>
          {words.linkedChat} · {sourceLabel(card)}
        </p>
      )}
      {card.address && (
        <p>
          {card.plan ? words.leadChat : words.linkedChat} {DOT}
          {card.address}
        </p>
      )}
      {card.review && <p>{words.noLead}</p>}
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
                · {words.threadActivity} {updateTime(q.observedAt)}
              </>
            ) : (
              ''
            )}{' '}
            {DOT.trim()} {q.pending ? words.reasons.answer : q.open ? words.awaiting : words.closed}
          </p>
          {q.reading && (
            <p className="text-xs text-muted-foreground">
              {[
                q.reading.scope,
                q.reading.reason,
                q.reading.reason && q.reading.attemptedAt
                  ? words.attempted(updateTime(q.reading.attemptedAt))
                  : null,
                q.reading.checkedAt
                  ? words.lastRead(updateTime(q.reading.checkedAt))
                  : words.notRead
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}
          <p className="font-medium">{q.title}</p>
          {q.answers.map((answer) => (
            <blockquote key={answer.id} className="border-l-2 pl-3">
              <div className="text-xs text-muted-foreground">
                {answer.correction ? words.correction : words.answer} {DOT}
                {updateTime(answer.at)}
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
