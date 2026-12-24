// Custom build (hq-plus-inbox, owner 02.11: variant B; 04.11: one stream): HQ+'s feed as one stream read
// top to bottom, oldest first, newest at the bottom — Approves waiting, chats that ask, the
// people's conversations — each row naming its project and opening to the same card the project cards show. «We wait», «Working» and «Done today» are one line above, opened on a click.
import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import { useEffect, useRef, useState } from 'react'
import type {
  HqPlusProjectFeed as Feed,
  HqPlusProjectFilter
} from '../../../../../shared/hq-plus-project-cards'
import { HQ_PLUS_PROJECT_TODAY_LABEL } from '../../../../../shared/hq-plus-project-today'
import { hqPlusProjectChatLine } from '../../../../../shared/hq-plus-project-lines'
import { HqPlusLogCards } from './HqPlusLog'
import { HqPlusText } from './HqPlusText'
import { hqPlusClock } from './HqPlusChatCard'
import { ChatRow, Line, Person, type HqPlusProjectCardContext } from './HqPlusProjectParts'
import {
  hqPlusInboxInPart,
  hqPlusInboxQueue,
  type HqPlusInboxPart,
  type HqPlusInboxRow
} from '../../../../../shared/hq-plus-inbox'
import { hqPlusMoveWhenPointerAway } from './hq-plus-pointer-hold'
import { hqPlusCenterInside, hqPlusScrollToEnd } from './hq-plus-scroll-inside'

type Drawer = 'wait' | 'working' | 'today' | null

export function HqPlusInbox({
  feed,
  filter,
  emptyText,
  ctx,
  part = 'all',
  ref
}: {
  feed: Feed
  /** The chip above the feed; «We wait» lists the people in the queue itself. */
  filter: HqPlusProjectFilter
  emptyText: string
  ctx: HqPlusProjectCardContext
  /** Board: `window` is the feed without what waits for the owner, `dock` is only that, oldest first;
   *  `approve`, `asks` and `notes` are the folding blocks of the Board's column (hq-board-fold). */
  part?: HqPlusInboxPart
  /** The scroller, for the feed to mark the rows the owner has seen. */
  ref?: React.Ref<HTMLDivElement>
}): React.JSX.Element {
  const [drawer, setDrawer] = useState<Drawer>(null)
  const [chatKey, setChatKey] = useState<string | null>(null)
  const full = hqPlusInboxQueue(feed)
  const queue =
    part === 'all'
      ? full
      : { ...full, stream: full.stream.filter((row) => hqPlusInboxInPart(row, part)) }
  const listOnly = part !== 'all' && part !== 'window'
  const bottomRef = useRef<HTMLDivElement>(null)
  const approveIds = queue.stream.flatMap((row) => (row.type === 'approve' ? [row.line.id] : []))
  const approveKey = approveIds.join('\n')
  const seenApproves = useRef<Set<string> | null>(null)
  // Custom build (hq-approve-steady): the wait for the pointer to leave before scrolling to a new
  // Approve. Kept across renders: another Approve coming or going must not drop it.
  const stopFollowWait = useRef<(() => void) | null>(null)
  useEffect(() => () => stopFollowWait.current?.(), [])
  // Why (owner 05.11): the feed opens at its newest row; after that it moves only for a new Approve —
  // scrolled to it so it is on screen at once. Any other new card leaves the scroll where he put it.
  useEffect(() => {
    const ids = approveKey ? approveKey.split('\n') : []
    if (seenApproves.current === null) {
      seenApproves.current = new Set(ids)
      // Why: the dock lists oldest first and opens on top; the feed opens on its newest row.
      // Why (P1b): only the list scrolls; scrollIntoView would also lift the Board's clipped column.
      const list = bottomRef.current?.closest<HTMLElement>('.hqp-log')
      if (!listOnly && list) {
        hqPlusScrollToEnd(list)
      }
      return
    }
    const fresh = ids.filter((id) => !seenApproves.current?.has(id))
    seenApproves.current = new Set(ids)
    const target = fresh.at(-1)
    const row = target ? document.getElementById(`hqp-${target}`) : null
    if (!target || !row) {
      return
    }
    // Why: the newest Approve is the one to show; an older one still waiting gives way to it.
    stopFollowWait.current?.()
    stopFollowWait.current = null
    const scroller = row.closest<HTMLElement>('.hqp-log')
    if (!scroller) {
      return
    }
    const follow = (): void => {
      stopFollowWait.current = null
      // Why by id: a row decided while the pointer stayed is gone, and there is nothing to show.
      const now = document.getElementById(`hqp-${target}`)
      // Why (P1b): centred inside its own list only — the column around it stays where it is.
      if (now && scroller.contains(now)) {
        hqPlusCenterInside(scroller, now)
      }
    }
    // Custom build (hq-approve-steady): not under a pointer over the feed — it may be aiming at a
    // button; the scroll comes once the pointer leaves.
    stopFollowWait.current = hqPlusMoveWhenPointerAway(scroller, follow)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [approveKey])
  const project = (slug: string, unsorted: boolean): { name: string; color: string | null } =>
    unsorted
      ? { name: 'No project', color: null }
      : { name: slug, color: ctx.log.projectColor(slug) }
  const toggle = (next: Drawer): void => setDrawer(drawer === next ? null : next)
  const openChat = (key: string, lineId: string | null): void => {
    const opening = chatKey !== key
    setChatKey(opening ? key : null)
    // Why: opened, the chat shows its whole last reply and the reply box at once.
    if (opening && lineId) {
      ctx.log.setExpanded(lineId, true)
    }
  }
  const waitsInQueue = filter === 'wait'
  const empty = queue.stream.length === 0 && !(waitsInQueue && queue.persons.length > 0)
  const persons = queue.persons.map(({ slug, unsorted, person }) => (
    <ul key={`${slug}:${person.name}`} className="hqpc-lines">
      <Person person={person} ctx={ctx} project={project(slug, unsorted)} />
    </ul>
  ))
  const chatRow = ({
    slug,
    unsorted,
    chat
  }: ReturnType<typeof hqPlusInboxQueue>['asks'][number]): React.JSX.Element => (
    <ChatRow
      key={chat.key}
      chat={chat}
      open={chatKey === chat.key}
      onToggle={() => openChat(chat.key, hqPlusProjectChatLine(chat)?.id ?? null)}
      ctx={ctx}
      project={project(slug, unsorted)}
    />
  )
  const streamRow = (row: HqPlusInboxRow): React.JSX.Element => {
    if (row.type === 'approve') {
      return (
        <div key={row.line.id} className="hqpc-ap hqpi-ap" id={`hqp-${row.line.id}`}>
          {!isIncomingReview(row.line.card?.inbox) && (
            <span className="hqpi-of">{project(row.slug, row.unsorted).name}</span>
          )}
          <HqPlusLogCards items={[row.line.card]} ctx={ctx.log} bare />
        </div>
      )
    }
    if (row.type === 'ask') {
      return (
        <ul key={row.chat.key} className="hqpc-lines hqpc-chats">
          {chatRow(row)}
        </ul>
      )
    }
    return (
      <ul key={row.line.id} className="hqpc-lines">
        <Line
          line={row.line}
          unsorted={row.unsorted}
          ctx={ctx}
          project={project(row.slug, row.unsorted)}
        />
      </ul>
    )
  }
  if (listOnly) {
    return (
      <div className="hqp-log hqpi hqb-dock-list scrollbar-sleek" ref={ref}>
        {queue.stream.map((row) => streamRow(row))}
        {empty ? <p className="hqp-empty">{emptyText}</p> : null}
      </div>
    )
  }
  return (
    <div className="hqp-log hqpi scrollbar-sleek" ref={ref}>
      <div className="hqpi-strip" role="group" aria-label="Around the queue">
        <button type="button" aria-expanded={drawer === 'wait'} onClick={() => toggle('wait')}>
          We wait <b>{queue.waits}</b>
        </button>
        <button
          type="button"
          aria-expanded={drawer === 'working'}
          onClick={() => toggle('working')}
        >
          Working <b>{queue.working.length}</b>
        </button>
        <button type="button" aria-expanded={drawer === 'today'} onClick={() => toggle('today')}>
          Done today <b>{queue.today.length}</b>
        </button>
      </div>
      {drawer === 'wait' && !waitsInQueue ? (
        <section className="hqpi-drawer">
          {persons}
          {queue.persons.length === 0 ? (
            <p className="hqp-empty">Nobody owes you anything.</p>
          ) : null}
        </section>
      ) : null}
      {drawer === 'working' ? (
        <section className="hqpi-drawer">
          <ul className="hqpc-lines hqpc-chats">{queue.working.map(chatRow)}</ul>
          {queue.working.length === 0 ? <p className="hqp-empty">No chat works now.</p> : null}
        </section>
      ) : null}
      {drawer === 'today' ? (
        <section className="hqpi-drawer">
          <ul className="hqpc-today">
            {queue.today.map(({ slug, row }) => (
              <li key={row.id}>
                <span className="hqpc-tt">{hqPlusClock(row.at)}</span>
                <span>
                  <b>{slug}</b> · <b>{HQ_PLUS_PROJECT_TODAY_LABEL[row.kind]}</b>
                  {row.to ? <span className="hqpc-to"> → {row.to}</span> : null}
                  <span className="hqpc-said">
                    <HqPlusText text={row.text} maxLines={2} />
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {waitsInQueue && queue.persons.length > 0 ? (
        <section className="hqpi-group">
          <h4 className="hqpi-h">
            We wait · {queue.waits} <span>oldest first</span>
          </h4>
          {persons}
        </section>
      ) : null}
      {queue.stream.length > 0 ? (
        <section className="hqpi-group hqpi-stream">
          {queue.stream.map((row) => streamRow(row))}
        </section>
      ) : null}
      {empty ? <p className="hqp-empty">{emptyText}</p> : null}
      <div ref={bottomRef} aria-hidden="true" />
    </div>
  )
}
