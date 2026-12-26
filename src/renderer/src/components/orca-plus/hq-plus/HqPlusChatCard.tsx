// Custom build (hq-plus-ui-v3): one chat's card in HQ+'s feed — a click opens its full reply and a reply
// box below. Custom build (hq-plus-ui-v4): it grows and folds smoothly, and the keys can select it.
// Custom build (hq-plus-card-shell): drawn in the cards' one shell.
import { useLayoutEffect, useRef, useState } from 'react'
import { NativeChatMarkdown } from '../../native-chat/markdown/NativeChatMarkdown'
import { useHqPlusLastReply, useHqPlusLeadSummary } from './use-hq-plus-last-reply'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'
import { translate } from '@/i18n/i18n'
import type { HqPlusLogItem } from '../../../../../shared/hq-plus-log'
import type { HqPlusBadge } from '../../../../../shared/hq-plus-kinds'
import { HqPlusBadges } from './HqPlusBadge'
import { HqPlusText } from './HqPlusText'
import { HqPlusBrainLink } from './HqPlusBrainLink'
import { HqPlusThreadComposer } from './HqPlusThreadComposer'
import { openPane } from '../pulse-bell/pulse-bell-actions'
import { hqPlusStamp } from '../../../../../shared/hq-plus-stamp'
import { HqPlusCloseChat } from './HqPlusCloseChat'
import { HqPlusGrow } from './HqPlusGrow'
import { HqPlusCardHead, HqPlusCardShell } from './HqPlusCardShell'
import { hqPlusPinWhileMoving } from './hq-plus-scroll-pin'
import type { HqPlusLogContext } from './HqPlusLog'

/** Custom build (hq-plus-stamp): today's time alone, an earlier day's with its date. */
export function hqPlusClock(at: number): string {
  return hqPlusStamp(at)
}

const clock = hqPlusClock

// Custom build (hq-plus-ui-v3): a chat that has no live status any more has finished its turn.
const DONE: HqPlusBadge = { label: 'DONE', tone: 'done' }
const CARD_OWN_CLICKS =
  "button, a, textarea, input, .hqp-chatc-text[data-open='true'], .hqp-chatc-reply"

/** Custom build (hq-plus-ui-v3): one chat's card — a click opens its full reply and a reply box below. */
export function ChatCard({
  item,
  badges,
  tile,
  flash,
  openChat,
  ctx,
  bare = false,
  onClose
}: {
  item: Extract<HqPlusLogItem, { kind: 'line' }>
  badges: readonly HqPlusBadge[]
  tile: React.ReactNode
  flash: boolean
  openChat: (() => void) | null
  ctx: HqPlusLogContext
  /** Custom build (hq-project-cards): the card alone, opened from a project card's chat list. */
  bare?: boolean
  /** Custom build (hq-project-cards): opened under its chat row — no head of its own (the row is it),
   *  always open, and «Collapse» folds the row. */
  onClose?: () => void
}): React.JSX.Element {
  const inRow = Boolean(onClose)
  const open = inRow || ctx.isExpanded(item.id)
  // Custom build (hq-plus-ui-v5): opened, the card reads the whole latest reply from the chat itself.
  const summary = useHqPlusLeadSummary(item.sessionId)
  const status = ctx.chatStatus(item.sessionId) ?? DONE
  // Why the status: `newer.at` is when the answer began, so its end shows once the turn settles.
  const fullReply = useHqPlusLastReply(
    item.sessionId,
    open,
    summary ? `${item.at}|${summary.newer?.at ?? ''}|${status.label}` : item.at
  )
  // Why: a chat that waits on someone has still finished or not; both show.
  const waitsOn = ctx.chatWaitsOn(item.sessionId)
  const cardKey = item.sessionId ?? item.address
  const closer = ctx.closeChat(item.sessionId, cardKey ? { key: cardKey, at: item.at } : undefined)
  const key = item.address ?? item.sessionId
  const canReply = Boolean(item.address || item.sessionId || item.pane)
  // Custom build (hq-closed-loop): a terminal agent's run opens its pane, as the bell's «Open» does.
  const pane = item.pane ?? null
  // Why: a terminal HQ+ lists opens on the right like a chat, where it can be typed into (26.10).
  const openRun = openChat ?? (pane ? (ctx.openPane(pane.paneKey) ?? (() => openPane(pane))) : null)
  const shell = (
    <HqPlusCardShell
      className="hqp-chatc"
      padded={false}
      data-flash={flash ? 'true' : undefined}
      data-picked={ctx.isOpenChat(item.sessionId) ? 'true' : undefined}
      data-expandable={inRow ? undefined : 'true'}
      aria-expanded={inRow ? undefined : open}
      // Why: the card itself folds open; its buttons, links and the reply box keep their own clicks.
      onClick={(event) => {
        const target = event.target
        if (inRow) {
          return
        }
        if (!(target instanceof Element) || !target.closest(CARD_OWN_CLICKS)) {
          hqPlusPinWhileMoving(event.currentTarget, 8)
          ctx.setExpanded(item.id, !open)
        }
      }}
      head={
        inRow ? null : (
          <HqPlusCardHead
            badges={badges}
            lead={
              <>
                <NewMark item={item} ctx={ctx} />
                {/* Custom build (hq-plus-brain): the project's name opens Brain on it. */}
                {item.project ? (
                  <HqPlusBrainLink entity={item.project} strong>
                    {item.project}
                  </HqPlusBrainLink>
                ) : (
                  <strong>HQ</strong>
                )}
              </>
            }
            chat={ctx.chatOf(item.sessionId)}
            when={clock(item.at)}
            right={
              <>
                <HqPlusBadges badges={waitsOn ? [waitsOn, status] : [status]} />
                {closer ? <HqPlusCloseChat closer={closer} name={item.project ?? 'chat'} /> : null}
              </>
            }
          />
        )
      }
      composer={
        canReply ? (
          <Collapsible open={open}>
            <CollapsibleContent animation="height">
              <div className="hqp-chatc-reply">
                <HqPlusThreadComposer
                  target={{
                    address: item.address,
                    sessionId: item.sessionId,
                    replyTo: null,
                    about: null,
                    pane: item.pane ?? null
                  }}
                  openQuestion={null}
                  question={ctx.questionOf?.(item) ?? null}
                  label={item.address ?? item.project ?? 'chat'}
                  hqPath={ctx.hqPath}
                  showTo={false}
                  onSent={ctx.onChanged}
                />
              </div>
            </CollapsibleContent>
          </Collapsible>
        ) : null
      }
      footer={{
        left:
          key && item.address ? (
            <button type="button" className="hqp-addr" onClick={() => ctx.onScope(key)}>
              {item.address}
            </button>
          ) : null,
        onCollapse: onClose ?? (open ? () => ctx.setExpanded(item.id, false) : null),
        right: openRun ? (
          <button type="button" className="hqp-pill" onClick={openRun}>
            {translate('auto.hqPlus.open', 'Open')}
          </button>
        ) : null
      }}
    >
      <HqPlusGrow>
        {/* Custom build (hq-plus-ui-v4): one text, four lines with a fade when folded, all of it open. */}
        <ChatText
          text={summary?.text ?? (item.body?.trim() || item.title)}
          full={summary ? null : fullReply}
          open={open}
        />
        {summary && item.reported && item.body ? (
          <NewerLine at={item.at} text={item.body} open={open} />
        ) : null}
        {/* Custom build (lead-summary-pin): the lead's newest answer, under the summary it did not replace. */}
        {summary?.newer ? (
          <NewerLine
            at={summary.newer.at}
            text={open ? (fullReply ?? summary.newer.text) : summary.newer.text}
            open={open}
          />
        ) : null}
      </HqPlusGrow>
      {item.earlier && item.earlier.length > 0 ? <ChatEarlier earlier={item.earlier} /> : null}
    </HqPlusCardShell>
  )
  return bare ? (
    shell
  ) : (
    <FeedRow item={item} ctx={ctx} tile={tile}>
      {shell}
    </FeedRow>
  )
}

/** Custom build (lead-summary-pin): one line under a lead's summary, whole once the card is open. */
function NewerLine({ at, text, open }: { at: number; text: string; open: boolean }) {
  return (
    <div className="hqp-newer">
      <span className="hqp-tm">{clock(at)}</span>
      {open ? (
        <NativeChatMarkdown className="hqp-md" content={text} />
      ) : (
        <span className="hqp-newer-t">{text.replace(/\*\*|`/g, '')}</span>
      )}
    </div>
  )
}

/** Folded: four lines, fading out only when there is more below. */
function ChatText({
  text,
  full,
  open
}: {
  text: string
  full: string | null
  open: boolean
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const [more, setMore] = useState(false)
  useLayoutEffect(() => {
    const element = box.current
    if (!element) {
      return
    }
    const measure = (): void => setMore(element.scrollHeight > element.clientHeight + 1)
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    return () => observer.disconnect()
  }, [open, text])
  return (
    <div
      ref={box}
      className="hqp-chatc-text"
      data-open={open ? 'true' : undefined}
      data-more={more && !open ? 'true' : undefined}
    >
      {open ? (
        <NativeChatMarkdown className="hqp-md" content={full ?? text} />
      ) : (
        <HqPlusText text={text} />
      )}
    </div>
  )
}

/** Custom build (hq-plus-ui-v4): a feed row the keys can select; the click that lands in it selects it. */
export function FeedRow({
  item,
  ctx,
  tile,
  children
}: {
  item: HqPlusLogItem
  ctx: HqPlusLogContext
  tile: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className="hqp-m"
      id={`hqp-${item.id}`}
      data-selected={ctx.selectedId === item.id ? 'true' : undefined}
      data-new={ctx.isNew(item.id) ? 'true' : undefined}
      onClickCapture={() => ctx.onSelect(item.id)}
    >
      {tile}
      {children}
    </div>
  )
}

export function NewMark({
  item,
  ctx,
  pinned = false
}: {
  item: HqPlusLogItem
  ctx: HqPlusLogContext
  /** P1b: over a block card the mark sits on its top edge in a zero-height slot, so dropping it once seen
   *  does not shift the rows the owner is reading. */
  pinned?: boolean
}): React.JSX.Element | null {
  if (!ctx.isNew(item.id)) {
    return null
  }
  const mark = <span className="hqp-new">{translate('auto.hqPlus.new', 'NEW')}</span>
  return pinned ? <span className="hqp-new-slot">{mark}</span> : mark
}

/** Custom build (hq-plus-ui-v3): a chat's earlier turns, folded under its newest row. */
function ChatEarlier({
  earlier
}: {
  earlier: readonly { id: string; at: number; title: string }[]
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <div className="hqp-earlier">
      <button
        type="button"
        className="hqp-link"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {earlier.length === 1
          ? translate('auto.hqPlus.updateOne', '1 earlier update')
          : translate('auto.hqPlus.updates', '{{count}} earlier updates', {
              count: earlier.length
            })}
      </button>
      <Collapsible open={open}>
        <CollapsibleContent animation="height">
          <ul>
            {earlier.map((turn) => (
              <li key={turn.id}>
                <span className="hqp-tm">{clock(turn.at)}</span> <HqPlusText text={turn.title} />
              </li>
            ))}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
