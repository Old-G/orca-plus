// Custom build (hq-router send first, router v2 T5, owner 28.11): a Router card the router already sent by
// itself (the middle zone) — it closes by itself once the chat is done (router v3 T2); «OK» closes it now and
// tells the router it went right, «Open chat» shows where it went (router v3 T8, owner 03.12); a runner-up or
// «Other chat…» is «Wrong chat»: the message goes there and the chat that had it is told to ignore it. Chats that answered «не моё» are named.
import type { HqIntake } from '../../../../../shared/hq-slack-intake'
import type { HqIntakeSent, HqIntakeTaken } from '../../../../../shared/hq-router-send-first'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { openHqChatOrLeadLive } from '../hq/hq-open-chat-or-lead-live'
import {
  hqPlusRouterChatWorktree,
  hqPlusRouterOthers,
  type HqPlusRouterCard
} from './hq-plus-router'

type Other = NonNullable<HqIntake['route']>['alternatives'][number]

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
  run,
  onOther,
  onPick
}: {
  card: HqPlusRouterCard
  sent: HqIntakeSent
  busy: boolean
  run: (work: () => Promise<void>) => void
  onOther: (other: Other) => Promise<void>
  onPick: () => void
}): React.JSX.Element {
  const title = sent.title ?? sent.chat
  // Router v3 T8: «OK» is the owner's word that it went right — the log gets `ok` and the thread stays there.
  const onOk = (): void =>
    run(() =>
      window.api.pulseBell.closeIntake(card.item.id, 'sent', `Sent to «${title}»`, sent.chat)
    )
  // Router v3 T8: only shows the chat; the card stays until «OK» or the chat is done.
  const onOpen = (): void =>
    run(async () => {
      const worktreeId = hqPlusRouterChatWorktree(
        useAppStore.getState().unifiedTabsByWorktree,
        sent.chat,
        null
      )
      await openHqChatOrLeadLive({ worktreeId: worktreeId || null, sessionId: sent.chat }, null)
    })
  // X1: not «OK» and not «Wrong chat» — the router's log gets `cancelled`, so it learns nothing from it.
  const onCancel = (): void =>
    run(() => window.api.pulseBell.closeIntake(card.item.id, 'cancelled', `Cancelled · «${title}»`))
  return (
    <div className="hqr-acts">
      <button
        type="button"
        className="hqp-opt"
        data-main="true"
        disabled={busy}
        title={translate('auto.hqPlus.router.sentOkTip', 'It went to the right chat: {{chat}}', {
          chat: title
        })}
        onClick={onOk}
      >
        {translate('auto.hqPlus.router.sentOk', 'OK')}
      </button>
      <button type="button" className="hqp-opt" disabled={busy} onClick={onOpen}>
        {translate('auto.hqPlus.router.openChat', 'Open chat')}
      </button>
      <span className="hqr-why">{translate('auto.hqPlus.router.wrongChat', 'Wrong chat:')}</span>
      {hqPlusRouterOthers(card.intake).map((other) => (
        <button
          key={other.sessionId}
          type="button"
          className="hqp-opt"
          disabled={busy}
          title={translate(
            'auto.hqPlus.router.wrongChatTip',
            'Send it here; the chat that has it is told to ignore it'
          )}
          onClick={() => run(() => onOther(other))}
        >
          {other.title.slice(0, 40)}
        </button>
      ))}
      <button type="button" className="hqp-opt" disabled={busy} onClick={onPick}>
        {translate('auto.hqPlus.router.other', 'Other chat…')}
      </button>
      <button
        type="button"
        className="hqp-opt"
        disabled={busy}
        title={translate(
          'auto.hqPlus.router.cancelTip',
          'Withdraw it: the chat that has it is told not to do it, or to stop if it began'
        )}
        onClick={onCancel}
      >
        {translate('auto.hqPlus.router.cancel', 'Cancel')}
      </button>
    </div>
  )
}

/** Router v3 T2 (owner 03.12): a 👾 on a message a chat already has — where it is, the chat's last report,
 *  and «Send to another chat anyway» through the picker; nothing goes anywhere by itself. */
export function HqPlusRouterTakenActions({
  card,
  taken,
  busy,
  run,
  onPick
}: {
  card: HqPlusRouterCard
  taken: HqIntakeTaken
  busy: boolean
  run: (work: () => Promise<void>) => void
  onPick: () => void
}): React.JSX.Element {
  const title = taken.title ?? taken.chat
  const at = new Date(taken.at).toTimeString().slice(0, 5)
  const onOpen = (): void =>
    run(async () => {
      const worktreeId = hqPlusRouterChatWorktree(
        useAppStore.getState().unifiedTabsByWorktree,
        taken.chat,
        null
      )
      await openHqChatOrLeadLive({ worktreeId: worktreeId || null, sessionId: taken.chat }, null)
      // Why: the owner saw where it is; the card has done its job (no router_log row, nothing learned).
      await window.api.pulseBell.closeIntake(
        card.item.id,
        'skipped',
        `Already in work · «${title}»`
      )
    })
  const permalink = card.intake.permalink
  return (
    <>
      <p className="hqr-why">
        {translate('auto.hqPlus.router.takenAt', 'Taken at {{at}} → {{chat}}', {
          at,
          chat: title.slice(0, 60)
        })}
      </p>
      {taken.report ? <p className="hqr-why">{taken.report.slice(0, 200)}</p> : null}
      <div className="hqr-acts">
        <button type="button" className="hqp-opt" data-main="true" disabled={busy} onClick={onOpen}>
          {translate('auto.hqPlus.router.openChat', 'Open chat')}
        </button>
        {permalink ? (
          <button
            type="button"
            className="hqp-opt"
            disabled={busy}
            onClick={() => void window.api.shell.openUrl(permalink)}
          >
            {translate('auto.hqPlus.router.openSlack', 'Open in Slack')}
          </button>
        ) : null}
        <button type="button" className="hqp-opt" disabled={busy} onClick={onPick}>
          {translate('auto.hqPlus.router.sendAnyway', 'Send to another chat anyway')}
        </button>
      </div>
    </>
  )
}

/** The card's «→» line: already in work, sent by itself (router v3 T2: «working» until it closes), or the pick. */
export function hqPlusRouterToLine(intake: HqIntake, target: string | null): string {
  const { taken, sent, route } = intake
  if (taken) {
    return translate('auto.hqPlus.router.alreadyInWork', 'already in work: {{chat}}', {
      chat: taken.title ?? taken.chat
    })
  }
  if (sent) {
    return translate('auto.hqPlus.router.wentBySelf', 'went by itself → {{chat}} · working', {
      chat: sent.title ?? sent.chat
    })
  }
  if (!route) {
    return translate('auto.hqPlus.router.noRoute', 'no pick — choose a chat')
  }
  return target
    ? (route.targetTitle ?? target)
    : translate('auto.hqPlus.router.newChat', 'a new chat')
}
