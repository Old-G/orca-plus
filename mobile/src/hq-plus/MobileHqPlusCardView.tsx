// Custom build (hq-plus-views): the Mac's feed card on the phone — a question, a person's answer, a request,
// a wait or a report, in the shared shell. An Approve card has its own (MobileApproveDecision).
// Nothing of React Native here, so the desktop's tests can hold it against the Mac's card.
import type { ReactNode } from 'react'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import { hqPlusLook } from '../../../src/shared/hq-plus-kinds'
import { hqPlusMovedWords } from '../../../src/shared/hq-plus-question'
import { HqPlusMovedDraft } from '../../../src/shared/hq-plus-views/HqPlusMovedDraft'
import { HqPlusApprovePhoneTell } from '../../../src/shared/hq-plus-views/HqPlusApprovePhone'
import {
  HqPlusCardFold,
  HqPlusCardHead,
  HqPlusCardShell
} from '../../../src/shared/hq-plus-views/HqPlusCardShell'
import { HqPlusTextLines } from '../../../src/shared/hq-plus-views/HqPlusTextLines'
import { hqPlusRootClass } from '../../../src/shared/hq-plus-views/hq-plus-look'
import { clock } from './hqp-clock'
import type { HqPlusOffered } from '../../../src/shared/hq-plus-card-offer'
import {
  hqPlusAnswerOf,
  hqPlusCardWords,
  hqPlusNoteOf,
  hqPlusQuestionOf,
  hqPlusReplyBox,
  hqPlusSourceUrl,
  type HqPlusTranslate
} from '../../../src/shared/hq-plus-card-words'
import { HqPlusCardBody } from '../../../src/shared/hq-plus-views/HqPlusCardBody'
import {
  hqpActingCard,
  hqpCanReply,
  hqpCardButtons,
  hqpDoneLabel,
  hqpReportPath
} from './mobile-hq-plus-card-model'

export function MobileHqPlusCardView({
  card,
  t,
  underLine = false,
  dark,
  flash,
  chat,
  onOpenChat,
  onOpenLink,
  onPress,
  onReply,
  moved = false,
  onAdopt,
  text,
  onText,
  locked = false,
  busy,
  chatBusy = false,
  error,
  said = null,
  expanded,
  onExpand,
  proposals,
  projects = null
}: {
  card: HqPlusCard
  t: HqPlusTranslate
  /** Under its own line, which already folds it. */
  underLine?: boolean
  dark: boolean
  flash: boolean
  /** The chat's name, when the phone's list has it. */
  chat: string | null
  onOpenChat: () => void
  onOpenLink: (url: string) => void
  onPress: (button: HqPlusOffered) => void
  onReply: (text: string) => void
  /** The words were begun for another question; `onAdopt` makes them this one's. */
  moved?: boolean
  onAdopt?: () => void
  text: string
  onText: (text: string) => void
  /** The words are on their way, so they cannot be changed. */
  locked?: boolean
  /** The pressed button's id while the Mac answers. */
  busy: string | null
  /** «To chat» is on its way to the Mac; it holds no other button. */
  chatBusy?: boolean
  error: string | null
  /** What became of «To chat» on the Mac. */
  said?: string | null
  expanded: boolean
  onExpand: (open: boolean) => void
  /** The proposals a report waits on, once its file is read. */
  proposals?: readonly number[]
  /** «→ project» of an incoming message: the first answer, above the card's own buttons. */
  projects?: ReactNode
}) {
  const look = hqPlusLook(card)
  const acting = hqpActingCard(card)
  const actingLook = acting === card ? look : hqPlusLook(acting)
  const answer = hqPlusAnswerOf(card)
  const note = hqPlusNoteOf(card, hqpReportPath(card)?.folder ?? null, t)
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
          answer ? (
            <>
              <strong>{answer.author}</strong>
              <span className="hqp-note">
                {t('auto.hqPlus.answered', 'answered')} · {card.project ?? 'HQ'}
              </span>
            </>
          ) : (
            <>
              {note ? <span className="hqp-note">{note}</span> : null}
              <strong>{card.job ?? card.project ?? 'HQ'}</strong>
            </>
          )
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
  const request = card.open && card.type !== 'conversation' && look.kind === 'inbox'
  if (!expanded && (request || !card.open)) {
    return root(
      <HqPlusCardShell
        {...shell}
        folded={
          <HqPlusCardFold
            line={line(
              request || card.type === 'move' || card.type === 'reply'
                ? hqPlusQuestionOf(card)
                : card.title,
              1
            )}
            done={card.done ? hqpDoneLabel(card.done) : null}
            onOpen={() => onExpand(true)}
          />
        }
      />
    )
  }
  const buttons = hqpCardButtons(acting, actingLook, chat !== null, t, proposals)
  // Why: a phone has no tooltip, so what the first answer does stands under the row.
  const hint = buttons.find((button) => button.main && button.act === 'bell')?.hint
  const box =
    hqpCanReply(acting) || (card.open && card.type === 'report' && hqpReportPath(card))
      ? hqPlusReplyBox(acting, t)
      : null
  const source = hqPlusSourceUrl(card)
  const pending = (id: string): boolean => (id === 'to-chat' ? chatBusy : busy === id)
  return root(
    <HqPlusCardShell
      {...shell}
      data-open={card.open ? 'true' : undefined}
      done={card.done ? hqpDoneLabel(card.done) : null}
      buttons={buttons.map((button) => ({
        id: button.id,
        label: pending(button.id) ? 'Working…' : button.label,
        hint: button.hint,
        main: button.main && !projects,
        ghost: button.ghost,
        pending: pending(button.id),
        disabled: button.off || (busy !== null && !SHOWS_ONLY.has(button.act)),
        onClick: () => onPress(button)
      }))}
      composer={
        <>
          {hint ? <p className="hqp-note">{hint}</p> : null}
          {said ? <p className="hqp-note">{said}</p> : null}
          {box && moved && onAdopt ? (
            <HqPlusMovedDraft {...hqPlusMovedWords(acting, t)} onAdopt={onAdopt} />
          ) : null}
          {box ? (
            <HqPlusApprovePhoneTell
              value={text}
              label={box.label}
              sendLabel={box.send}
              placeholder={box.placeholder}
              to={box.to}
              disabled={busy !== null || moved}
              locked={locked}
              onChange={onText}
              onSend={() => onReply(text)}
            />
          ) : null}
        </>
      }
      error={error}
      footer={{
        onCollapse:
          expanded && (!card.open || (request && !underLine)) ? () => onExpand(false) : null
      }}
    >
      {card.type === 'conversation' ? (
        <>
          <p className="hqp-q">{line(card.title)}</p>
          {card.body ? <div className="hqp-text">{line(card.body, 8)}</div> : null}
        </>
      ) : (
        <HqPlusCardBody
          words={hqPlusCardWords(card, t)}
          line={line}
          onFiles={source ? () => onOpenLink(source) : null}
          more={t('auto.hqPlus.said.all', 'Show all')}
          less={t('auto.hqPlus.said.less', 'Show less')}
        />
      )}
      {projects}
    </HqPlusCardShell>
  )
}

/** These decide nothing, so an answer on its way does not hold them. */
const SHOWS_ONLY: ReadonlySet<HqPlusOffered['act']> = new Set([
  'to-chat',
  'open-link',
  'open-report'
])
