// Custom build (hq-router T4, owner 26.11): «👾 Router» — the pinned row on top of the chat tree and its
// screen on the right. Every message (a 👾 mark, a pasted Slack link, pasted text) is one card: where the
// router would send it, why, and how sure. «Send» hands it to that chat; another chat is one click (its
// two runner-ups) or the full picker. One model call per message in main, nothing remembered between
// them. Since T5 (owner 28.11) a 👾 goes to its pick at once and its card offers «Wrong chat».
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { hqRouterPasteParts } from '../../../../../shared/hq-router-paste'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'
import { hqInboxCardId, useHqCardSettling } from './hq-card-settling'
import { hqPlusRouterCards, type HqPlusRouterEntry } from './hq-plus-router'
import './hq-plus-router.css'
import { HqPlusRouterCardView } from './HqPlusRouterCard'
import { HqPlusRouterAnswerView } from './HqPlusRouterAnswer'
import { HqPlusOgeWhy, HqPlusRouterEngine } from './HqPlusRouterEngine'
import { HqPlusRouterMode, useHqRouterSide } from './HqPlusRouterMode'

/** The router's open cards, kept fresh with the bell. */
export function useHqPlusRouterCards(): HqPlusRouterEntry[] {
  const manual = useHqRouterSide() === 'manual'
  const [items, setItems] = useState<PulseInboxItem[]>([])
  useEffect(() => {
    let live = true
    const load = (): void => {
      void window.api.pulseBell
        .list()
        .then((next) => {
          if (live) {
            setItems(next)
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
  // Custom build (hq-plus-instant): a card sent on the click is off the list and its count.
  const { settling } = useHqCardSettling()
  const cards = useMemo(() => hqPlusRouterCards(items, manual), [items, manual])
  return cards.filter((card) => !settling.has(hqInboxCardId(card.item.id)))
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
  const cards = useHqPlusRouterCards()
  const byHand = useHqRouterSide() === 'manual'
  // Why here too: these cards are not in the feed, which is what marks its own as seen.
  const unread = JSON.stringify(
    cards.flatMap(({ item }) => (item.readAt === null ? [[item.id, item.refId]] : []))
  )
  useEffect(() => {
    const seen: [string, string | null][] = JSON.parse(unread)
    if (seen.length > 0 && !isWebClientLocation()) {
      void window.api.pulseBell.markRead(
        seen.map(([id]) => id),
        seen.map(([, refId]) => refId)
      )
    }
  }, [unread])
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
          {byHand
            ? translate(
                'auto.hqPlus.router.summaryManual',
                '{{count}} to check · nothing goes to a chat until you press',
                { count: cards.length }
              )
            : translate(
                'auto.hqPlus.router.summary',
                '{{count}} to check · a 👾 goes to its chat at once; «Not right?» shows other chats',
                { count: cards.length }
              )}
        </span>
        <div className="hqr-modes">
          <HqPlusRouterEngine />
          <HqPlusRouterMode />
        </div>
        <HqPlusOgeWhy />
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
        {cards.map((card) =>
          'reply' in card ? (
            <HqPlusRouterAnswerView key={card.item.id} card={card} now={now} onTake={onTake} />
          ) : (
            <HqPlusRouterCardView key={card.item.id} card={card} now={now} onTake={onTake} />
          )
        )}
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
