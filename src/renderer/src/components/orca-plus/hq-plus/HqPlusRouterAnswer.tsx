// Custom build (hq-router mode): a person's answer to a chat's question on the Router page — the router
// leaves it to the owner, who passes it to the chat that asked, another one or a new one, or skips it.
import {
  HQ_WAITING_REPLY_ACTION,
  type HqWaitingReplyRef
} from '../../../../../shared/hq-waiting-reply-bell'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { formatShortTimeAgo } from '../../../../../shared/time-format/short-time-ago'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { hqProjectChats, hqRepoOfWorktree } from '../pulse-bell/hq-route-targets'
import { runHqWaitingReplyAction } from '../pulse-bell/hq-waiting-reply-actions'
import { replyPrompt, sendHqWaitingReplyTo } from '../pulse-bell/hq-waiting-reply-reservation'
import { dropDoubleClick, hqInboxCardId, settleHqCard, useHqCardSettling } from './hq-card-settling'
import type { HqPlusRouterAnswer } from './hq-plus-router'
import { hqPlusSourceLabel } from './hq-plus-source-label'
import { projectWhere } from './HqPlusRouterNoChat'
import { HqPlusRouterOpenNote, useHqPlusRouterOpen } from './HqPlusRouterOpen'
import { HqPlusOgeHint } from './HqPlusOgeHint'
import './hq-plus-router.css'

/** The title of the chat that asked and the project a new chat would open in, as the app has them now. */
function placeOf(reply: HqWaitingReplyRef): {
  title: string | null
  repo: { id: string; name: string } | null
} {
  const state = useAppStore.getState()
  const repoId = hqRepoOfWorktree(state, reply.worktreeId)
  const repo = state.repos.find((one) => one.id === repoId)
  return {
    title:
      hqProjectChats(state, repoId).find((chat) => chat.sessionId === reply.sessionId)?.title ??
      null,
    repo: repo ? { id: repo.id, name: repo.displayName } : null
  }
}

export function HqPlusRouterAnswerView({
  card,
  now,
  routeOnly = false,
  onTake
}: {
  card: HqPlusRouterAnswer
  routeOnly?: boolean
  now: number
  /** The full picker: another chat, another project, a note. */
  onTake: (item: PulseInboxItem) => void
}): React.JSX.Element {
  const { item, reply } = card
  const cardId = hqInboxCardId(item.id)
  const failure = useHqCardSettling().errors.get(cardId) ?? null
  const { title, repo } = placeOf(reply)
  const chat = useHqPlusRouterOpen(reply.sessionId)
  const settle = (work: (say: (reason: string) => void) => Promise<boolean>): void => {
    let reason = translate(
      'auto.hqIntake.retry',
      'Could not finish this action. Check the request and retry.'
    )
    settleHqCard(cardId, async () => {
      const done = await work((said) => {
        reason = said
      }).catch((error: unknown) => {
        reason = String(error)
        return false
      })
      return done ? { ok: true } : { ok: false, message: reason }
    })
  }
  const press = (action: string): void =>
    settle((say) =>
      runHqWaitingReplyAction(reply, action, {
        say,
        buttons: {
          open: translate('auto.hqPlus.router.openAsker', 'Open chat'),
          other: translate('auto.hqPlus.router.other', 'Other chat…')
        }
      })
    )
  const startNew = (project: { id: string; name: string }): void =>
    settle(async (say) => {
      const where = projectWhere(project.id, `${reply.author}: answer`)
      if (!where) {
        say(translate('auto.hqPlus.router.noWorkspace', 'That workspace is not open in Orca'))
        return false
      }
      const prompt = replyPrompt(reply, reply.reply, { projectName: project.name, note: '' })
      return (await sendHqWaitingReplyTo(reply, { kind: 'new', ...where }, prompt, say)).sent
    })
  const link = reply.replyLink ?? reply.link
  const saidAt = Number(reply.replyTs) * 1000 || item.createdAt
  return (
    <article className="hqr-card" onClickCapture={dropDoubleClick}>
      <div className="hqr-from">
        <span>{translate('auto.hqPlus.router.answer', 'Answer')}</span>
        <span>·</span>
        <span>{reply.author}</span>
        <span>· {formatShortTimeAgo(Math.min(saidAt, now), now)}</span>
        {link ? (
          <button
            type="button"
            className="hqr-link"
            onClick={() => void window.api.shell.openUrl(link)}
          >
            {hqPlusSourceLabel(link)}
          </button>
        ) : null}
      </div>
      <p className="hqr-q">{reply.reply}</p>
      <div className="hqr-to">
        <span className="hqr-arr">→</span>
        <span className="hqr-tt">
          {reply.sessionId
            ? (title ?? translate('auto.hqPlus.router.asker', 'the chat that asked'))
            : translate('auto.hqPlus.router.noAsker', 'no chat asked this')}
        </span>
        {reply.project ? <span className="hqr-proj">{reply.project}</span> : null}
      </div>
      <p className="hqr-why">
        {translate('auto.hqPlus.router.answersQuestion', 'Answers «{{question}}»', {
          question: reply.question
        })}
      </p>
      <HqPlusOgeHint item={item} />
      <div className="hqr-acts">
        {reply.sessionId ? (
          <button
            type="button"
            className="hqp-opt"
            data-main="true"
            onClick={() => press(HQ_WAITING_REPLY_ACTION.deliver)}
          >
            {translate('auto.hqPlus.router.pass', 'Pass to chat')}
          </button>
        ) : null}
        {routeOnly && !reply.sessionId && (
          <p className="hqr-why">
            Нет подтверждённого чата. Проверьте доставку в общем Router HQ+.
          </p>
        )}
        {!routeOnly && (
          <>
            {repo ? (
              <button type="button" className="hqp-opt" onClick={() => startNew(repo)}>
                {translate('auto.hqPlus.router.newIn', 'New chat in {{project}}', {
                  project: repo.name
                })}
              </button>
            ) : null}
            <button
              type="button"
              className="hqp-opt"
              data-main={reply.sessionId ? undefined : 'true'}
              onClick={() => onTake(item)}
            >
              {reply.sessionId
                ? translate('auto.hqPlus.router.other', 'Other chat…')
                : translate('auto.hqPlus.router.pick', 'Pick a chat')}
            </button>
            {reply.sessionId ? (
              <button type="button" className="hqp-opt" disabled={chat.opening} onClick={chat.open}>
                {translate('auto.hqPlus.router.openAsker', 'Open chat')}
              </button>
            ) : null}
            <span className="hqp-spacer" />
            <button
              type="button"
              className="hqp-opt"
              data-ghost="true"
              onClick={() => press(HQ_WAITING_REPLY_ACTION.skip)}
            >
              {translate('auto.hqIntake.skip', 'Skip')}
            </button>
          </>
        )}
      </div>
      <HqPlusRouterOpenNote outcome={chat.outcome} />
      {failure ? <p className="hqp-error">{failure}</p> : null}
    </article>
  )
}
