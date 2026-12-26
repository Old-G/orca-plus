// Custom build (hq-router T4): one «👾 Router» card — where a message goes, why, and its Send.
import { hqPlusExternalSource, hqPlusSourceLabel } from './hq-plus-source-label'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  hqIntakeHasNoSlackMessage,
  hqIntakeIsNote,
  hqIntakeIsPastedText,
  hqIntakePrompt,
  hqIntakeVenueLabel,
  type HqIntake
} from '../../../../../shared/hq-slack-intake'
import { hqCardFromThread } from '../../../../../shared/hq-card-from-thread'
import { hqThreadMessageIds } from '../../../../../shared/hq-dm-burst-parts'
import { hqIntakeShownWhole } from '../../../../../shared/hq-intake-content'
import { hqCaseAskedAt } from '../../../../../shared/hq-one-case-news'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import type { HqPlusBadge } from '../../../../../shared/hq-plus-kinds'
import { translate } from '@/i18n/i18n'
import { formatShortTimeAgo } from '../../../../../shared/time-format/short-time-ago'
import { useAppStore } from '@/store'
import { hqSentNote } from '../pulse-bell/hq-route-delivery'
import { checkHqRouteDelivery } from '../pulse-bell/hq-route-check'
import { sendHqRoutePromptTo } from '../pulse-bell/hq-route-send'
import { dropDoubleClick, hqInboxCardId, settleHqCard, useHqCardSettling } from './hq-card-settling'
import {
  hqPlusRouterOthers,
  hqPlusRouterSendsTo,
  hqPlusRouterChatWorktree,
  type HqPlusRouterCard
} from './hq-plus-router'
import { noteHqPlusTakeHint } from './hq-plus-take-hint'
import { useHqPlusCardChat } from './use-hq-plus-card-chat'
import { hqPlusChatCardOfItem } from './hq-plus-chat-card'
import { HqPlusBadges } from './HqPlusBadge'
import {
  HqPlusRouterArrow,
  HqPlusRouterNotMine,
  HqPlusRouterSentActions,
  HqPlusRouterTakenActions,
  HqPlusRouterSend,
  HqPlusRouterWhy,
  hqPlusRouterToLine,
  type HqPlusRouterClose
} from './HqPlusRouterSent'
import { HqPlusRouterNoTarget } from './HqPlusRouterNoChat'
import { HqPlusOgeHint } from './HqPlusOgeHint'
import { HqPlusCardParts } from './HqPlusCardParts'
import { sendHqPlusCardToProjects } from './hq-plus-card-parts'
import { useHqPlusCardParts } from './use-hq-plus-card-parts'
import { HqPlusProjectSend } from './HqPlusProjectSend'
import { sendHqPlusCardToProject, type HqPlusProjectPick } from './hq-plus-project-send'
import { useHqPlusProjectOffers } from './use-hq-plus-project-offers'
import './hq-plus-router.css'

function sourceOf(card: HqPlusRouterCard): string {
  const { intake } = card
  if (hqIntakeIsPastedText(intake)) {
    return translate('auto.hqPlus.router.fromText', 'Text')
  }
  if (hqIntakeIsNote(intake)) {
    return translate('auto.hqPlus.router.fromNote', 'Notes')
  }
  const via = intake.pasted ? translate('auto.hqPlus.router.fromLink', 'Link') : '👾 Slack'
  return hqPlusExternalSource(intake) ?? `${via} · ${hqIntakeVenueLabel(intake)}`
}

function sureOf(intake: HqIntake): { label: string; tone: 'sure' | 'mid' | 'low' } | null {
  const route = intake.route
  if (!route) {
    return null
  }
  if (route.how !== 'model' && route.how !== 'fallback' && route.how !== 'none') {
    return { label: translate('auto.hqPlus.router.exact', 'exact'), tone: 'sure' }
  }
  if (route.confidence === null) {
    return route.how === 'none'
      ? { label: translate('auto.hqPlus.router.unsure', 'no pick'), tone: 'low' }
      : null
  }
  const share = route.confidence.toFixed(2)
  return {
    label: `${route.model ?? 'model'} · ${share}`,
    tone: route.confidence >= 0.8 ? 'sure' : route.confidence >= 0.5 ? 'mid' : 'low'
  }
}

/** How long a close waits for a delivery check that is already running. */
const CHECK_WAIT_MS = 10_000

/** Main's own words, without Electron's «Error invoking remote method …» around them. */
function hqPlusIpcReason(error: unknown): string {
  return String(error).replace(
    /^(?:Error: )?(?:Error invoking remote method '[^']*': )?(?:Error: )?/,
    ''
  )
}

async function promptFor(intake: HqIntake, projectName: string | null): Promise<string> {
  // Why (hq-intake-thread): the chat gets the thread whole, as «To work» sends it.
  const thread =
    !intake.conversationId && intake.threadTs && !hqIntakeHasNoSlackMessage(intake)
      ? await window.api.pulseBell
          .intakeThread(intake.channel, intake.threadTs, hqThreadMessageIds(intake))
          .catch(() => null)
      : null
  return hqIntakePrompt(hqCardFromThread(intake, thread), { projectName, note: '' })
}

/** One Router card: «→ chat» and why before anything is sent; the feed shows the same card with its badges. */
export function HqPlusRouterCardView({
  card,
  now,
  onTake,
  badges
}: {
  card: HqPlusRouterCard
  now: number
  onTake: (item: PulseInboxItem) => void
  badges?: readonly HqPlusBadge[]
}): React.JSX.Element {
  const close = window.api.pulseBell.closeIntake
  const { item, intake } = card
  const route = intake.route ?? null
  const [busy, setBusy] = useState(false)
  const [closing, setClosing] = useState(false)
  const checking = useRef<Promise<boolean> | null>(null)
  const [closeError, setCloseError] = useState<{ refId: string | null; why: string } | null>(null)
  const cardId = hqInboxCardId(item.id)
  const { errors } = useHqCardSettling()
  const cardChat = useHqPlusCardChat(() => hqPlusChatCardOfItem(item))
  // Of this very card: one redrawn since is asked anew.
  const closeRefused = closeError?.refId === item.refId ? closeError.why : null
  const failure = closeRefused ?? errors.get(cardId) ?? cardChat.error
  const target = hqPlusRouterSendsTo(intake)
  const offers = useHqPlusProjectOffers(item, intake)
  const cardParts = useHqPlusCardParts(item, intake)
  const sendToProjects = (projects: HqPlusProjectPick[], lead?: string): void =>
    void settleHqCard(cardId, () =>
      sendHqPlusCardToProjects(projects, { id: item.id, refId: item.refId, lead })
    )
  const toProject = offers.projects.length > 0
  const sure = sureOf(intake)
  const sendTo = async (
    sessionId: string,
    title: string,
    known: string | null | undefined,
    say?: (reason: string) => void
  ): Promise<boolean> => {
    // Why (owner 26.11): a done or closed chat is reopened to take it — by its tab, else its worktree.
    const worktreeId = hqPlusRouterChatWorktree(
      useAppStore.getState().unifiedTabsByWorktree,
      sessionId,
      known
    )
    const prompt = await promptFor(intake, route?.project ?? intake.project)
    const result = await sendHqRoutePromptTo(
      { kind: 'chat', chat: { sessionId, worktreeId, title } },
      prompt,
      { id: item.id, refId: item.refId },
      undefined,
      say
    )
    if (result.sent) {
      // Why with the chat: the owner's choice binds the thread and goes into the router's log.
      await close(item.id, 'sent', hqSentNote(result, `«${title}»`), result.sessionId, item.refId)
    }
    return result.sent
  }
  // Custom build (hq-plus-instant): Send takes the card off at once; a refusal brings it back.
  const sendBehind = (sessionId: string, title: string, known: string | null | undefined): void => {
    let reason = translate(
      'auto.hqIntake.retry',
      'Could not finish this action. Check the request and retry.'
    )
    settleHqCard(cardId, async () => {
      const hear = (said: string): void => {
        reason = said
      }
      const sent = await sendTo(sessionId, title, known, hear).catch((error: unknown) => {
        reason = String(error)
        toast.error(reason)
        return false
      })
      return sent ? { ok: true } : { ok: false, message: reason }
    })
  }
  const run = (work: () => Promise<void>): void => {
    setBusy(true)
    void work()
      .catch((error: unknown) => toast.error(String(error)))
      .finally(() => setBusy(false))
  }
  const pick = (): void => {
    // Why: the full picker opens on the router's pick, so a near miss is one change away.
    noteHqPlusTakeHint(item.id, {
      project: route?.project ?? intake.project,
      sessionId: target
    })
    onTake(item)
  }
  // While a chat has yet to take it, the button only looks at that delivery.
  const pending = !!intake.deliveryPending
  const send = (): void =>
    target ? sendBehind(target, route?.targetTitle ?? target, route?.worktreeId) : pick()
  // T8: apart from `busy`, so nothing the card waits for — a chat, a delivery check — locks its close.
  // Why the wait: a check that finds the message delivered closes the card as sent, which a Skip would hide.
  const closeCard: HqPlusRouterClose = (action, resolution, sessionId) => {
    const work = async (): Promise<void> => {
      const found =
        checking.current &&
        (await Promise.race([
          checking.current,
          new Promise<false>((done) => setTimeout(done, CHECK_WAIT_MS, false))
        ]))
      if (!found) {
        await close(item.id, action, resolution, sessionId, item.refId)
      }
    }
    setClosing(true)
    setCloseError(null)
    void work()
      .catch((error: unknown) => setCloseError({ refId: item.refId, why: hqPlusIpcReason(error) }))
      .finally(() => setClosing(false))
  }
  const check = (): void =>
    run(async () => {
      const work = checkHqRouteDelivery({ id: item.id, refId: item.refId }).then(async (result) => {
        if (result.sent) {
          await close(item.id, 'sent', hqSentNote(result, ''), result.sessionId, item.refId)
        }
        return result.sent
      })
      checking.current = work.catch(() => false)
      await work.finally(() => (checking.current = null))
    })
  const saidAt = hqCaseAskedAt(intake) ?? intake.at
  const when = saidAt ? formatShortTimeAgo(saidAt, now) : null
  // Router v2 T5: the router already sent it (the middle zone) — the card is its «Wrong chat».
  const sent = intake.sent ?? null
  const taken = intake.taken ?? null // router v3 T2: «Already in work», no Send
  return (
    <article className="hqr-card" aria-busy={busy} onClickCapture={dropDoubleClick}>
      <div className="hqr-from">
        {badges ? <HqPlusBadges badges={badges} /> : null}
        <span>{sourceOf(card)}</span>
        <span>·</span>
        <span>{intake.author}</span>
        {when ? <span>· {when}</span> : null}
        {intake.permalink ? (
          <button
            type="button"
            className="hqr-link"
            onClick={() => void window.api.shell.openUrl(intake.permalink ?? '')}
          >
            {hqPlusSourceLabel(intake.permalink)}
          </button>
        ) : null}
      </div>
      {intake.ownerTasks?.length ? (
        <p className="hqr-q" data-pile>
          {intake.summary}
        </p>
      ) : null}
      <p className="hqr-q" data-pile={hqIntakeShownWhole(item) || undefined}>
        {intake.text}
      </p>
      <div className="hqr-to">
        <HqPlusRouterArrow intake={intake} />
        <span className="hqr-tt">{hqPlusRouterToLine(intake, target)}</span>
        {route?.level === 'lead' && !intake.notMine ? <span className="hqr-lvl">LEAD</span> : null}
        {route?.project ? <span className="hqr-proj">{route.project}</span> : null}
        {sure ? (
          <span className="hqr-sure" data-tone={sure.tone}>
            {sure.label}
          </span>
        ) : null}
      </div>
      <HqPlusRouterWhy intake={intake} />
      <HqPlusOgeHint item={item} />
      <HqPlusRouterNotMine intake={intake} />
      <HqPlusCardParts
        state={cardParts}
        busy={busy || closing}
        onSend={(project, lead) => sendToProjects([project], lead)}
      />
      <HqPlusProjectSend
        onProjects={sendToProjects}
        item={item}
        offers={offers}
        busy={busy || closing}
        onProject={(project, lead) =>
          settleHqCard(cardId, () =>
            sendHqPlusCardToProject(project, { id: item.id, refId: item.refId, lead })
          )
        }
      />
      {taken ? (
        <HqPlusRouterTakenActions
          card={card}
          taken={taken}
          busy={busy || closing}
          closing={closing}
          close={closeCard}
          onPick={pick}
        />
      ) : sent ? (
        <HqPlusRouterSentActions
          card={card}
          sent={sent}
          busy={busy || closing}
          closing={closing}
          closeRefused={closeRefused !== null}
          run={run}
          close={closeCard}
          onOther={async (other) => {
            await sendTo(other.sessionId, other.title, other.worktreeId)
          }}
          onPick={pick}
        />
      ) : (
        <div className="hqr-acts">
          {cardParts.parts ? null : target || pending ? (
            <HqPlusRouterSend
              intake={intake}
              busy={busy}
              second={toProject}
              onSend={pending ? check : send}
            />
          ) : toProject ? null : (
            <HqPlusRouterNoTarget
              card={card}
              busy={busy}
              run={run}
              onPick={pick}
              prompt={promptFor}
            />
          )}
          {(pending || toProject ? [] : hqPlusRouterOthers(intake)).map((other) => (
            <button
              key={other.sessionId}
              type="button"
              className="hqp-opt"
              disabled={busy}
              title={translate('auto.hqRouter.other', 'Pick this chat instead')}
              onClick={() => sendBehind(other.sessionId, other.title, other.worktreeId)}
            >
              {other.title.slice(0, 40)}
            </button>
          ))}
          {target && !pending && !toProject ? (
            <HqPlusRouterNoTarget
              card={card}
              busy={busy}
              run={run}
              onPick={pick}
              prompt={promptFor}
              beside
            />
          ) : null}
          {(target || toProject) && !pending ? (
            <button type="button" className="hqp-opt" disabled={busy} onClick={pick}>
              {translate('auto.hqPlus.router.other', 'Other chat…')}
            </button>
          ) : null}
          <span className="hqp-spacer" />
          <button
            type="button"
            className="hqp-opt"
            data-ghost="true"
            disabled={closing}
            onClick={() => closeCard('skipped', 'Skipped in the router', null)}
          >
            {translate('auto.hqIntake.skip', 'Skip')}
          </button>
          <button
            type="button"
            className="hqp-opt"
            data-ghost="true"
            disabled={cardChat.pending}
            aria-busy={cardChat.pending}
            title={translate(
              'auto.hqPlus.cardChat.hint',
              'Opens this card’s chat, or starts one about it; decides nothing'
            )}
            onClick={cardChat.open}
          >
            {translate('auto.hqPlus.toChat', 'To chat')}
          </button>
        </div>
      )}
      {failure ? <p className="hqp-error">{failure}</p> : null}
    </article>
  )
}
