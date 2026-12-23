// Custom build (hq-router T4, owner 26.11): «👾 Router» — the pinned row on top of the chat tree and its
// screen on the right. Every message (a 👾 mark, a pasted Slack link, pasted text) is one card: where the
// router would send it, why, and how sure. «Send» hands it to that chat; another chat is one click (its
// two runner-ups) or the full picker. One model call per message in main, nothing remembered between
// them. Since T5 (owner 28.11) a 👾 goes to its pick at once and its card offers «Wrong chat».
import { hqPlusExternalSource, hqPlusSourceLabel } from './hq-plus-source-label'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  hqIntakeHasNoSlackMessage,
  hqIntakeIsNote,
  hqIntakeIsPastedText,
  hqIntakePrompt,
  hqIntakeVenueLabel,
  type HqIntake
} from '../../../../../shared/hq-slack-intake'
import { hqRouterPasteParts } from '../../../../../shared/hq-router-paste'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import type { HqPlusBadge } from '../../../../../shared/hq-plus-kinds'
import { translate } from '@/i18n/i18n'
import { formatShortTimeAgo } from '../../../../../shared/time-format/short-time-ago'
import { useAppStore } from '@/store'
import { hqSentNote } from '../pulse-bell/hq-route-delivery'
import { checkHqRouteDelivery } from '../pulse-bell/hq-route-check'
import { sendHqRoutePromptTo } from '../pulse-bell/hq-route-send'
import { hqInboxCardId, settleHqCard, useHqCardSettling } from './hq-card-settling'
import {
  hqPlusRouterCards,
  hqPlusRouterOthers,
  hqPlusRouterSendsTo,
  hqPlusRouterChatWorktree,
  type HqPlusRouterCard
} from './hq-plus-router'
import { noteHqPlusTakeHint } from './hq-plus-take-hint'
import { HqPlusBadges } from './HqPlusBadge'
import {
  HqPlusRouterArrow,
  HqPlusRouterNotMine,
  HqPlusRouterSentActions,
  HqPlusRouterTakenActions,
  HqPlusRouterSend,
  HqPlusRouterWhy,
  hqPlusRouterToLine
} from './HqPlusRouterSent'
import { HqPlusRouterNoTarget } from './HqPlusRouterNoChat'
import './hq-plus-router.css'

/** The router's open cards, kept fresh with the bell. */
export function useHqPlusRouterCards(): HqPlusRouterCard[] {
  const [cards, setCards] = useState<HqPlusRouterCard[]>([])
  useEffect(() => {
    let live = true
    const load = (): void => {
      void window.api.pulseBell
        .list()
        .then((items) => {
          if (live) {
            setCards(hqPlusRouterCards(items))
          }
        })
        .catch(() => undefined)
    }
    load()
    const unsubscribe = window.api.pulseBell.onChanged(load)
    return () => {
      live = false
      unsubscribe()
    }
  }, [])
  return cards
}

/** The pinned row: always first in the tree, with how many cards wait for «Send». */
export function HqPlusRouterRow({
  open,
  onOpen
}: {
  open: boolean
  onOpen: () => void
}): React.JSX.Element {
  const count = useHqPlusRouterCards().length
  return (
    <button
      type="button"
      className="hqr-row"
      aria-pressed={open}
      title={translate(
        'auto.hqPlus.router.rowTip',
        'Paste a Slack link or text, or mark a message with 👾 — each becomes a card: where it goes and why'
      )}
      onClick={onOpen}
    >
      <span className="hqr-row-t">👾 {translate('auto.hqPlus.router.title', 'Router')}</span>
      <span className="hqr-row-s">
        {count > 0
          ? translate('auto.hqPlus.router.waiting', '{{count}} to check', { count })
          : translate('auto.hqPlus.router.none', 'nothing to check')}
      </span>
      {count > 0 ? <span className="hqr-count">{count}</span> : null}
    </button>
  )
}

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

async function promptFor(intake: HqIntake, projectName: string | null): Promise<string> {
  // Why (hq-intake-thread): the chat gets the thread whole, as «To work» sends it.
  const thread =
    !intake.conversationId && intake.threadTs && !hqIntakeHasNoSlackMessage(intake)
      ? await window.api.pulseBell.intakeThread(intake.channel, intake.threadTs).catch(() => null)
      : null
  const whole = thread && thread.lines.length > 0 ? thread : null
  return hqIntakePrompt(
    whole
      ? {
          ...intake,
          text: whole.lines.join('\n'),
          wholeThread: true,
          links: [...new Set([...intake.links, ...whole.links])]
        }
      : intake,
    { projectName, note: '' }
  )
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
  const cardId = hqInboxCardId(item.id)
  const { errors } = useHqCardSettling()
  const failure = errors.get(cardId) ?? null
  const target = hqPlusRouterSendsTo(intake)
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
      const sent = await sendTo(sessionId, title, known, (said) => {
        reason = said
      }).catch((error: unknown) => {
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
  const skip = () => close(item.id, 'skipped', 'Skipped in the router', null, item.refId)
  const check = (): void =>
    run(async () => {
      const result = await checkHqRouteDelivery({ id: item.id, refId: item.refId })
      if (result.sent) {
        await close(item.id, 'sent', hqSentNote(result, ''), result.sessionId, item.refId)
      }
    })
  const when = intake.at ? formatShortTimeAgo(intake.at, now) : null
  // Router v2 T5: the router already sent it (the middle zone) — the card is its «Wrong chat».
  const sent = intake.sent ?? null
  const taken = intake.taken ?? null // router v3 T2: «Already in work», no Send
  return (
    <article className="hqr-card" aria-busy={busy}>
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
      <p className="hqr-q">{intake.text}</p>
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
      <HqPlusRouterNotMine intake={intake} />
      {taken ? (
        <HqPlusRouterTakenActions card={card} taken={taken} busy={busy} run={run} onPick={pick} />
      ) : sent ? (
        <HqPlusRouterSentActions
          card={card}
          sent={sent}
          busy={busy}
          run={run}
          onOther={async (other) => {
            await sendTo(other.sessionId, other.title, other.worktreeId)
          }}
          onPick={pick}
        />
      ) : (
        <div className="hqr-acts">
          {target || pending ? (
            <HqPlusRouterSend intake={intake} busy={busy} onSend={pending ? check : send} />
          ) : (
            <HqPlusRouterNoTarget
              card={card}
              busy={busy}
              run={run}
              onPick={pick}
              prompt={promptFor}
            />
          )}
          {(pending ? [] : hqPlusRouterOthers(intake)).map((other) => (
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
          {target && !pending ? (
            <button type="button" className="hqp-opt" disabled={busy} onClick={pick}>
              {translate('auto.hqPlus.router.other', 'Other chat…')}
            </button>
          ) : null}
          <span className="hqp-spacer" />
          <button
            type="button"
            className="hqp-opt"
            data-ghost="true"
            disabled={busy}
            onClick={() => run(skip)}
          >
            {translate('auto.hqIntake.skip', 'Skip')}
          </button>
        </div>
      )}
      {failure ? <p className="hqp-error">{failure}</p> : null}
    </article>
  )
}

/** What the owner pasted, routed: each Slack link one card, the text left around them one more. */
async function routePaste(input: string): Promise<number> {
  const parts = hqRouterPasteParts(input)
  const asks = [
    ...parts.links.map((link) => window.api.pulseBell.routeLink(link)),
    ...(parts.text ? [window.api.pulseBell.routeText(parts.text)] : [])
  ]
  const results = await Promise.all(
    asks.map((ask) => ask.catch((error: unknown) => ({ ok: false as const, error: String(error) })))
  )
  let made = 0
  for (const result of results) {
    if (!result.ok) {
      toast.error(result.error)
    } else if ('existing' in result && result.existing) {
      toast.info(
        translate('auto.hqPlus.router.existing', 'Already marked with 👾 — its card is here')
      )
    } else {
      made += 1
    }
  }
  return made
}

export function HqPlusRouter({
  now,
  onTake
}: {
  now: number
  /** The full picker («To work» on the right) for a card. */
  onTake: (item: PulseInboxItem) => void
}): React.JSX.Element {
  const { settling } = useHqCardSettling()
  const cards = useHqPlusRouterCards().filter((card) => !settling.has(hqInboxCardId(card.item.id)))
  const [text, setText] = useState('')
  const [pending, setPending] = useState(0)
  const submit = (): void => {
    const value = text.trim()
    if (!value) {
      return
    }
    const parts = hqRouterPasteParts(value)
    const count = parts.links.length + (parts.text ? 1 : 0)
    if (count === 0) {
      return
    }
    setText('')
    setPending((n) => n + count)
    void routePaste(value).finally(() => setPending((n) => Math.max(0, n - count)))
  }
  return (
    <section className="hqr" aria-label={translate('auto.hqPlus.router.title', 'Router')}>
      <header className="hqr-h">
        <strong>👾 {translate('auto.hqPlus.router.title', 'Router')}</strong>
        <span className="hqr-h-s">
          {translate(
            'auto.hqPlus.router.summary',
            '{{count}} to check · a 👾 goes to its chat at once; «Not right?» shows other chats',
            {
              count: cards.length
            }
          )}
        </span>
      </header>
      <div className="hqr-list">
        {pending > 0 ? (
          <p className="hqr-pending">
            {translate('auto.hqPlus.router.routing', 'Routing {{count}}…', { count: pending })}
          </p>
        ) : null}
        {cards.length === 0 && pending === 0 ? (
          <p className="hqp-empty hqp-quiet">
            {translate(
              'auto.hqPlus.router.empty',
              'Nothing to check. Mark a Slack message with 👾, or paste its link or text below.'
            )}
          </p>
        ) : null}
        {cards.map((card) => (
          <HqPlusRouterCardView key={card.item.id} card={card} now={now} onTake={onTake} />
        ))}
      </div>
      <form
        className="hqr-compose"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <textarea
          value={text}
          rows={3}
          placeholder={translate(
            'auto.hqPlus.router.placeholder',
            'Paste Slack links (one card each) or a message’s text · ⏎ to route, ⇧⏎ new line'
          )}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              submit()
            }
          }}
        />
        <button type="submit" className="hqp-opt" data-main="true" disabled={!text.trim()}>
          {translate('auto.hqPlus.router.route', 'Route')}
        </button>
      </form>
    </section>
  )
}
