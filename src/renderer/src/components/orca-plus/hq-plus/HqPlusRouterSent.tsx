// Custom build (hq-router send first, router v2 T5, owner 28.11): a Router card the router already sent by
// itself (the middle zone) — it closes by itself once the chat is done (router v3 T2). Router v3 T9 (owner
// 04.12): the card says plainly where it went; «Close» only closes it (nothing is sent anywhere) and «Open
// chat» shows the chat. Everything that sends a message — another chat instead, «Other chat…», «Withdraw from
// chat» — waits under a folded «Not right?». Chats that answered «не моё» are named.
import { hqPlusSourceLabel } from './hq-plus-source-label'
import type { HqIntake } from '../../../../../shared/hq-slack-intake'
import { hqRouterStopLine } from '../../../../../shared/hq-router-stop'
import type { HqIntakeSent, HqIntakeTaken } from '../../../../../shared/hq-router-send-first'
import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { HqPlusRouterOpenNote, useHqPlusRouterOpen } from './HqPlusRouterOpen'
import { hqPlusRouterOthers, hqPlusRouterWhyLine, type HqPlusRouterCard } from './hq-plus-router'

/** Closes the card, whatever else it is busy with; a refusal is shown on the card. */
export type HqPlusRouterClose = (
  action: 'ok' | 'skipped',
  resolution: string,
  sessionId: string | null
) => void

type Other = NonNullable<HqIntake['route']>['alternatives'][number]

/** Router v4 T5: the card's one «Why here» line — the anchor chain as proof, else the router's why. */
export function HqPlusRouterWhy({ intake }: { intake: HqIntake }): React.JSX.Element | null {
  const t = useTranslate()
  const why = hqPlusRouterWhyLine(intake)
  const stop = intake.sent || intake.taken || intake.deliveryPending ? null : intake.noChat?.stop
  return (
    <>
      {stop ? <p className="hqr-why">{hqRouterStopLine(stop)}</p> : null}
      {why ? (
        <p className="hqr-why">
          {intake.deliveryPending || (intake.noChat?.wait && !intake.sent && !intake.taken)
            ? why
            : t('auto.hqPlus.router.whyHere', 'Why here: {{why}}', { why })}
        </p>
      ) : null}
    </>
  )
}

export function HqPlusRouterSend({
  intake,
  busy,
  second = false,
  onSend
}: {
  intake: HqIntake
  busy: boolean
  /** The card's main button is a project; this one sends to the chat the card names. */
  second?: boolean
  onSend: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <button
      type="button"
      className="hqp-opt"
      // Why not main while it waits: it goes by itself.
      data-main={second || intake.deliveryPending || intake.noChat?.wait ? undefined : 'true'}
      disabled={busy}
      onClick={onSend}
    >
      {intake.deliveryPending
        ? t('auto.hqIncoming.status', 'Check status')
        : second
          ? t('auto.hqIntake.send', 'Send to chat')
          : t('auto.hqPlus.router.send', 'Send')}
    </button>
  )
}

export function HqPlusRouterNotMine({ intake }: { intake: HqIntake }): React.JSX.Element | null {
  const t = useTranslate()
  const refused = intake.notMine ?? []
  if (refused.length === 0) {
    return null
  }
  return (
    <>
      {intake.sent ? null : (
        <p className="hqr-why">
          {t('auto.hqPlus.router.nobodyTook', 'Nobody took it — pick a chat')}
        </p>
      )}
      {refused.map((no) => (
        <p key={no.chat} className="hqr-why">
          {t('auto.hqPlus.router.notMine', '«{{chat}}» said it is not theirs', {
            chat: (no.title ?? no.chat).slice(0, 60)
          })}
          {no.reason ? `: ${no.reason.slice(0, 160)}` : ''}
        </p>
      ))}
    </>
  )
}

export function HqPlusRouterSentActions({
  card,
  sent,
  busy,
  closing,
  closeRefused,
  run,
  close,
  onOther,
  onPick
}: {
  card: HqPlusRouterCard
  sent: HqIntakeSent
  busy: boolean
  closing: boolean
  closeRefused: boolean
  run: (work: () => Promise<void>) => void
  close: HqPlusRouterClose
  onOther: (other: Other) => Promise<void>
  onPick: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [more, setMore] = useState(false)
  const title = sent.title ?? sent.chat
  // Router v3 T8/T9: «Close» is the old «OK» — the log gets `ok`, the thread stays there, nothing is sent.
  // `ok`, not `sent`: main takes the chat that has it now, so a card drawn before a move never reroutes.
  // Why: a Close main refused was told to him on the card; the next one closes it whatever its chats say.
  const onClose = (): void =>
    closeRefused
      ? close('skipped', 'Closed · no chat has it', null)
      : close('ok', `Sent to «${title}»`, sent.chat)
  // Router v3 T8: only shows the chat; the card stays until «Close» or the chat is done.
  const chat = useHqPlusRouterOpen(sent.chat)
  // X1: not «Close» and not another chat — the router's log gets `cancelled`, so it learns nothing from it.
  const onWithdraw = (): void =>
    run(() => window.api.pulseBell.closeIntake(card.item.id, 'cancelled', `Cancelled · «${title}»`))
  return (
    <>
      <div className="hqr-acts">
        <button
          type="button"
          className="hqp-opt"
          data-main="true"
          disabled={closing}
          title={t('auto.hqPlus.router.sentCloseTip', 'Close the card. Nothing is sent.')}
          onClick={onClose}
        >
          {t('auto.hqPlus.router.sentClose', 'Close')}
        </button>
        <button type="button" className="hqp-opt" disabled={chat.opening} onClick={chat.open}>
          {t('auto.hqPlus.router.openChat', 'Open chat')}
        </button>
        <span className="hqp-spacer" />
        <button
          type="button"
          className="hqp-opt"
          data-ghost="true"
          aria-expanded={more}
          disabled={busy}
          onClick={() => setMore((open) => !open)}
        >
          {t('auto.hqPlus.router.notRight', 'Not right?')}
        </button>
      </div>
      {more ? (
        <div className="hqr-acts">
          {hqPlusRouterOthers(card.intake).map((other) => (
            <button
              key={other.sessionId}
              type="button"
              className="hqp-opt"
              disabled={busy}
              title={t(
                'auto.hqPlus.router.wrongChatTip',
                'Send it here; the chat that has it is told to ignore it'
              )}
              onClick={() => run(() => onOther(other))}
            >
              {t('auto.hqPlus.router.sendInstead', 'Send to «{{chat}}» instead', {
                chat: other.title.slice(0, 40)
              })}
            </button>
          ))}
          <button type="button" className="hqp-opt" disabled={busy} onClick={onPick}>
            {t('auto.hqPlus.router.other', 'Other chat…')}
          </button>
          <button
            type="button"
            className="hqp-opt"
            disabled={busy}
            title={t('auto.hqPlus.router.withdrawTip', 'The chat is told not to do it, or to stop')}
            onClick={onWithdraw}
          >
            {t('auto.hqPlus.router.withdraw', 'Withdraw from chat')}
          </button>
        </div>
      ) : null}
      <HqPlusRouterOpenNote outcome={chat.outcome} />
    </>
  )
}

/** Router v3 T2 (owner 03.12): a 👾 on a message a chat already has — where it is, the chat's last report,
 *  and «Send to another chat anyway» through the picker; nothing goes anywhere by itself. T8 (owner 24.12):
 *  «Close» closes it whatever became of that chat. */
export function HqPlusRouterTakenActions({
  card,
  taken,
  busy,
  closing,
  close,
  onPick
}: {
  card: HqPlusRouterCard
  taken: HqIntakeTaken
  busy: boolean
  closing: boolean
  close: HqPlusRouterClose
  onPick: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const title = taken.title ?? taken.chat
  const at = new Date(taken.at).toTimeString().slice(0, 5)
  // Why `skipped`: no router_log choice, nothing learned; the chat is told nothing.
  const onClose = (): void => close('skipped', `Already in work · «${title}»`, null)
  // The owner saw where it is, so the card has done its job; a guessed Lead proves nothing, so it stays.
  const chat = useHqPlusRouterOpen(taken.chat, onClose)
  const permalink = card.intake.permalink
  return (
    <>
      <p className="hqr-why">
        {t('auto.hqPlus.router.takenAt', 'Taken at {{at}} → {{chat}}', {
          at,
          chat: title.slice(0, 60)
        })}
      </p>
      {taken.report ? <p className="hqr-why">{taken.report.slice(0, 200)}</p> : null}
      <div className="hqr-acts">
        <button
          type="button"
          className="hqp-opt"
          data-main="true"
          disabled={chat.opening}
          onClick={chat.open}
        >
          {t('auto.hqPlus.router.openChat', 'Open chat')}
        </button>
        <button
          type="button"
          className="hqp-opt"
          disabled={closing}
          title={t('auto.hqPlus.router.sentCloseTip', 'Close the card. Nothing is sent.')}
          onClick={onClose}
        >
          {t('auto.hqPlus.router.sentClose', 'Close')}
        </button>
        {permalink ? (
          <button
            type="button"
            className="hqp-opt"
            disabled={busy}
            onClick={() => void window.api.shell.openUrl(permalink)}
          >
            {hqPlusSourceLabel(permalink)}
          </button>
        ) : null}
        <button type="button" className="hqp-opt" disabled={busy} onClick={onPick}>
          {t('auto.hqPlus.router.sendAnyway', 'Send to another chat anyway')}
        </button>
      </div>
      <HqPlusRouterOpenNote outcome={chat.outcome} />
    </>
  )
}

/** Router v3 T9: a card the router already delivered reads «✓ Delivered to …», not «→». Router T1b: a chat
 *  that answered in the thread itself was sent nothing. */
export function HqPlusRouterArrow({ intake }: { intake: HqIntake }): React.JSX.Element {
  const delivered = Boolean(intake.sent && !intake.taken && intake.aiVia !== 'reply')
  return (
    <span className="hqr-arr" aria-hidden="true" data-sent={delivered ? 'true' : undefined}>
      {delivered ? '✓' : '→'}
    </span>
  )
}

/** The card's «→» line: already in work, sent by itself (router v3 T9: «Delivered to «X» · HH:MM · working»,
 *  «done» once the chat finished its turn — T2), or the pick. */
export function hqPlusRouterToLine(intake: HqIntake, target: string | null): string {
  const { taken, sent, route } = intake
  if (taken) {
    return translate('auto.hqPlus.router.alreadyInWork', 'already in work: {{chat}}', {
      chat: taken.title ?? taken.chat
    })
  }
  if (sent) {
    const state = sent.done
      ? translate('auto.hqPlus.router.sentDone', 'done')
      : translate('auto.hqPlus.router.sentWorking', 'working')
    const values = {
      chat: sent.title ?? sent.chat,
      at: new Date(sent.at).toTimeString().slice(0, 5),
      state
    }
    return intake.aiVia === 'reply'
      ? translate(
          'auto.hqPlus.router.answeredBy',
          'Answered by «{{chat}}» · {{at}} · {{state}}',
          values
        )
      : translate(
          'auto.hqPlus.router.delivered',
          'Delivered to «{{chat}}» · {{at}} · {{state}}',
          values
        )
  }
  const limit = intake.noChat?.limit
  if (limit) {
    return limit.free === null
      ? translate('auto.hqPlus.router.limitUnknown', 'HQ chat not opened: Claude limit unreadable')
      : translate(
          'auto.hqPlus.router.limitRefused',
          'HQ chat not opened: {{free}}% free < {{min}}%',
          {
            free: limit.free,
            min: limit.min
          }
        )
  }
  if (!route) {
    return translate('auto.hqPlus.router.noRoute', 'no pick — choose a chat')
  }
  if (!target) {
    return translate('auto.hqPlus.router.newChat', 'a new chat')
  }
  const chat = route.targetTitle ?? target
  return route.reopen && target === route.target
    ? translate('auto.hqPlus.router.reopen', '{{chat}} · closed, Send reopens it', { chat })
    : chat
}
