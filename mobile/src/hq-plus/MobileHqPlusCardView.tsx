// Custom build (hq-plus-views): the Mac's feed card on the phone — a question, a person's answer, a request,
// a wait or a report, in the shared shell. An Approve card has its own (MobileApproveDecision).
// Nothing of React Native here, so the desktop's tests can hold it against the Mac's card.
import type { ReactNode } from 'react'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import { hqPlusLook } from '../../../src/shared/hq-plus-kinds'
import { HqPlusApprovePhoneTell } from '../../../src/shared/hq-plus-views/HqPlusApprovePhone'
import {
  HqPlusCardFold,
  HqPlusCardHead,
  HqPlusCardShell
} from '../../../src/shared/hq-plus-views/HqPlusCardShell'
import { HqPlusTextLines } from '../../../src/shared/hq-plus-views/HqPlusTextLines'
import { hqPlusRootClass } from '../../../src/shared/hq-plus-views/hq-plus-look'
import { clock } from './hqp-clock'
import {
  hqpCardButtons,
  hqpDoneLabel,
  hqpNoteOf,
  hqpQuestionOf,
  hqpReportPath,
  type HqpOffered
} from './mobile-hq-plus-card-model'

export function MobileHqPlusCardView({
  card,
  dark,
  flash,
  chat,
  onOpenChat,
  onOpenLink,
  onPress,
  onReply,
  text,
  onText,
  busy,
  error,
  expanded,
  onExpand
}: {
  card: HqPlusCard
  dark: boolean
  flash: boolean
  /** The chat's name, when the phone's list has it. */
  chat: string | null
  onOpenChat: () => void
  onOpenLink: (url: string) => void
  onPress: (button: HqpOffered) => void
  onReply: (text: string) => void
  text: string
  onText: (text: string) => void
  /** The pressed button's id while the Mac answers. */
  busy: string | null
  error: string | null
  expanded: boolean
  onExpand: (open: boolean) => void
}) {
  const look = hqPlusLook(card)
  const note = hqpNoteOf(card, hqpReportPath(card)?.folder ?? null)
  const question = hqpQuestionOf(card)
  const line = (said: string, max?: number) => (
    <HqPlusTextLines
      text={said}
      maxLines={max}
      numbers
      words={(words) => words}
      link={(href, words) => (
        <a
          href={href}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            onOpenLink(href)
          }}
        >
          {words}
        </a>
      )}
    />
  )
  const shell = {
    'data-type': card.type,
    'data-look': look.kind,
    'data-source': look.source ?? undefined,
    'data-flash': flash ? 'true' : undefined,
    collapse: 'Collapse',
    head: (
      <HqPlusCardHead
        badges={look.badges}
        lead={
          <>
            {note ? <span className="hqp-note">{note}</span> : null}
            <strong>{card.job ?? card.project ?? 'HQ'}</strong>
          </>
        }
        chat={
          chat ? (
            <button
              type="button"
              className="hqp-chat-name"
              data-opens="true"
              title={chat}
              onClick={onOpenChat}
            >
              {chat}
            </button>
          ) : null
        }
        when={clock(card.at)}
      />
    )
  }
  const root = (children: ReactNode) => (
    <div className={hqPlusRootClass(dark, 'hqp-phone-rows hqp-phone-card')}>{children}</div>
  )
  if (!card.open && !expanded) {
    return root(
      <HqPlusCardShell
        {...shell}
        folded={
          <HqPlusCardFold
            line={line(card.type === 'move' ? question : card.title, 1)}
            done={card.done ? hqpDoneLabel(card.done) : null}
            onOpen={() => onExpand(true)}
          />
        }
      />
    )
  }
  const buttons = hqpCardButtons(card, look, chat !== null)
  const hint = buttons.find((button) => button.hint)?.hint
  const { report } = card
  const said: [string, string | null | undefined][] = report
    ? [
        ['found', report.found],
        [card.job ? 'did' : 'done', report.done],
        ['next', report.next],
        ['learned', report.ask ? report.learned : null]
      ]
    : []
  return root(
    <HqPlusCardShell
      {...shell}
      data-open={card.open ? 'true' : undefined}
      done={card.done ? hqpDoneLabel(card.done) : null}
      buttons={buttons.map((button) => ({
        id: button.id,
        label: busy === button.id ? 'Working…' : button.label,
        hint: button.hint,
        main: button.main,
        ghost: button.ghost,
        pending: busy === button.id,
        disabled: button.off || (busy !== null && !SHOWS_ONLY.has(button.act)),
        onClick: () => onPress(button)
      }))}
      composer={
        card.open && card.type === 'move' && card.address ? (
          <HqPlusApprovePhoneTell
            value={text}
            label={card.job ? 'Answer this job' : 'Answer this chat'}
            sendLabel="Send"
            placeholder={card.job ? 'Tell a chat what to do…' : 'Answer this chat…'}
            to={card.job ? null : card.address}
            disabled={busy !== null}
            onChange={onText}
            onSend={() => onReply(text)}
          />
        ) : hint ? (
          <p className="hqp-note">{hint}</p>
        ) : null
      }
      error={error}
      footer={{ onCollapse: expanded ? () => onExpand(false) : null }}
    >
      <p className="hqp-q">
        {line(card.type === 'report' ? (card.body ?? card.title) : question, 8)}
      </p>
      {said.some(([, words]) => words) ? (
        <dl className="hqp-rep">
          {said.map(([name, words]) =>
            words ? (
              <div key={name} style={{ display: 'contents' }}>
                <dt>{name}</dt>
                <dd>{words}</dd>
              </div>
            ) : null
          )}
        </dl>
      ) : null}
      {!report && card.type !== 'report' && card.body && card.body !== question ? (
        <div className={card.type === 'reply' ? 'hqp-said' : 'hqp-text'}>
          {line(card.body, (card.inbox?.engine?.members.length ?? 0) > 1 ? undefined : 8)}
        </div>
      ) : null}
    </HqPlusCardShell>
  )
}

/** These decide nothing, so an answer on its way does not hold them. */
const SHOWS_ONLY: ReadonlySet<HqpOffered['act']> = new Set(['to-chat', 'open-link', 'open-report'])
