// Custom build (hq-plus-ui): a report's card in HQ+'s log — its first rows read from the file, and the
// moves that start work from it: an HQ chat on it, the proposals accepted, the Codex fixes run now.
// Custom build (hq-plus-card-shell): drawn in the cards' one shell, with the decision card's head.
import { useState } from 'react'
import { HqPlusText } from './HqPlusText'
import { HqPlusComposer } from './HqPlusComposer'
import { HqPlusCardShell, useHqPlusRun, type HqPlusCardButton } from './HqPlusCardShell'
import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import type { HqPlusLook } from '../../../../../shared/hq-plus-kinds'
import {
  hqPlusOffers,
  isHqCodexReview,
  type HqPlusOffered
} from '../../../../../shared/hq-plus-card-offer'
import { hqPlusReplyBox } from '../../../../../shared/hq-plus-card-words'
import { hqPlusSettleKey } from '../../../../../shared/hq-plus-settled'
import { summarizeHqPlusReport } from '../../../../../shared/hq-plus-screen'
import { translate } from '@/i18n/i18n'
import { useHqWikiPage } from '../hq/use-hq-wiki-page'
import {
  hqPlusReportOf,
  markHqPlusDone,
  sendHqPlusReport,
  type HqPlusResult
} from './hq-plus-actions'
import { answerHqCardOnce } from './hq-card-settling'
import { runHqPlusCodexFix } from './hq-plus-codex-fix'

export function HqPlusReportCard({
  card,
  look,
  attributes,
  head,
  done,
  hqPath,
  hqWorktreeId,
  onOpenReport,
  toChat,
  toChatError,
  onCollapse,
  onDone
}: {
  card: HqPlusCard
  look: HqPlusLook
  /** The card's kind as data attributes, the same as every card's. */
  attributes: Record<`data-${string}`, string | undefined>
  head: React.ReactNode
  /** What became of the report, when it is decided. */
  done: string | null
  hqPath: string | null
  hqWorktreeId: string | null
  onOpenReport: (path: string) => void
  toChat: HqPlusCardButton | null
  toChatError: string | null
  onCollapse: (() => void) | null
  onDone: () => void
}): React.JSX.Element {
  const [text, setText] = useState('')
  const { busy, pending, error, run } = useHqPlusRun(() => {
    setText('')
    onDone()
  })
  const answer = (action: () => Promise<HqPlusResult>, key?: string): void =>
    run(() => answerHqCardOnce(hqPlusSettleKey(card), action), key)
  const report = hqPlusReportOf(card)
  const page = useHqWikiPage(report?.path ?? null)
  const summary =
    page?.status === 'ready' && report ? summarizeHqPlusReport(page.markdown, report.path) : null
  const open = card.open
  const proposals = summary?.proposals ?? []
  const accept: HqPlusCardButton[] =
    open && report && !isHqCodexReview(report.path) && proposals.length > 0
      ? [
          {
            id: 'accept',
            label: translate('auto.hqPlus.report.accept', 'Accept {{numbers}}', {
              numbers: proposals.join(', ')
            }),
            disabled: busy || !hqWorktreeId,
            onClick: () =>
              answer(() =>
                sendHqPlusReport(
                  card,
                  proposals.map((number) => `${number} да`).join(', '),
                  hqWorktreeId,
                  'accept'
                )
              )
          }
        ]
      : []
  const press = ({ id, act, value }: HqPlusOffered): void => {
    if (act === 'open-report') {
      onOpenReport(value)
    } else if (act === 'codex-fix') {
      answer(() => runHqPlusCodexFix(card, hqPath), id)
    } else {
      answer(() => markHqPlusDone(card, value))
    }
  }
  const offered = hqPlusOffers(card, look, {
    canReply: false,
    reportPath: report?.path ?? null,
    t: translate
  }).map((button): HqPlusCardButton & Pick<HqPlusOffered, 'act'> => ({
    id: button.id,
    act: button.act,
    label:
      pending === 'fix-now' && button.id === 'fix-now'
        ? translate('auto.hqPlus.report.fixing', 'Opening fixing chats…')
        : button.label,
    hint: button.hint,
    main: button.main,
    ghost: button.ghost,
    pending: pending === button.id,
    disabled: busy && button.act !== 'open-report',
    onClick: () => press(button)
  }))
  const box = hqPlusReplyBox(card, translate)

  return (
    <HqPlusCardShell
      {...attributes}
      head={head}
      done={done}
      buttons={[
        ...offered.filter(({ act }) => act !== 'open-report'),
        ...accept,
        ...offered.filter(({ act }) => act === 'open-report'),
        ...(toChat ? [toChat] : [])
      ]}
      composer={
        open && report ? (
          <HqPlusComposer
            id={`hqp-rr-${card.id}`}
            label={box.label}
            value={text}
            busy={busy}
            canSend={Boolean(hqWorktreeId)}
            placeholder={box.placeholder}
            to={box.to}
            sendLabel={box.send}
            onChange={setText}
            onSubmit={() =>
              answer(() => sendHqPlusReport(card, text.trim(), hqWorktreeId, 'review'))
            }
          />
        ) : null
      }
      error={error ?? toChatError}
      footer={{ onCollapse }}
    >
      <p className="hqp-q">
        <HqPlusText text={summary?.title ?? card.title} maxLines={2} />
      </p>
      {summary?.codex ? (
        <dl className="hqp-rep">
          <dt>P0/P1</dt>
          <dd>
            {translate('auto.hqPlus.report.codex', '{{serious}} serious · {{minor}} minor', {
              serious: summary.codex.serious,
              minor: summary.codex.minor
            })}
          </dd>
        </dl>
      ) : null}
      {summary && summary.rows.length > 0 ? (
        <ul className="hqp-text hqp-rows">
          {summary.rows.map((row) => (
            <li key={row}>{row}</li>
          ))}
        </ul>
      ) : null}
      {page?.status === 'error' ? <p className="hqp-error">{page.message}</p> : null}
    </HqPlusCardShell>
  )
}
