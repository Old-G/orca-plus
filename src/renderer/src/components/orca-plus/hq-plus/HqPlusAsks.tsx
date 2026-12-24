// Custom build (owner-asks, F1, owner 25.12): «Your questions» — the chats he wrote in, in the order he
// wrote, with what became of each. A click opens the chat on his message and reads nothing for him.
import { useRef, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { formatOptionalPrimaryShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import type { HqOwnerAskSeen } from '../../../../../shared/hq-owner-asks'
import {
  hqAskReadTarget,
  hqAskRowReady,
  hqNextAnswer,
  type HqAskRow,
  type HqAskRowState
} from '../../../../../shared/hq-owner-ask-strip'
import { hqPlusShortAge } from '../../../../../shared/hq-plus-short-age'
import { hqPlusWorkTopic } from '../../../../../shared/hq-work-topic'
import {
  HQ_PLUS_ASKS_FIRST,
  HqPlusAskFold,
  HqPlusAskRow,
  HqPlusAskStripView
} from '../../../../../shared/hq-plus-views/HqPlusAskStrip'
import type { HqPlusRowChip } from '../../../../../shared/hq-plus-views/HqPlusBoardRow'
import type { HqChatItem } from '../hq/hq-chat-list'
import { useHqChatTitle } from '../hq/HqChatAvatar'
import type { HqPlusWorkActions } from './HqPlusWork'
import { setHqAskRing, useHqAskRing } from './hq-ask-ring'
import { noteHqAsksSeen } from './hq-owner-asks-store'
import { hqPlusRowName } from './hq-plus-row-text'
import { useHqAskStrip, useHqNextAnswerKey } from './use-hq-ask-strip'

export type HqPlusAskActions = {
  /** The chat as the tree knows it; a closed one only by its name and project. */
  chatOf: (sessionId: string) => {
    item: HqChatItem | null
    name: string | null
    project: string | null
  }
  /** Opens the chat on his message. */
  open: (ask: HqOwnerAskSeen) => void
}

function chipOf(state: HqAskRowState): HqPlusRowChip {
  switch (state) {
    case 'waiting':
      return { label: translate('auto.hqPlus.asks.waiting', 'Waiting'), tone: 'quiet' }
    case 'answered':
      return { label: translate('auto.hqPlus.asks.answered', 'Answer'), tone: 'done' }
    case 'stopped':
      return { label: translate('auto.hqPlus.asks.stopped', 'Stopped'), tone: 'waits' }
    case 'notSent':
      return { label: translate('auto.hqPlus.asks.notSent', 'Not sent'), tone: 'approve' }
    case 'read':
      return { label: translate('auto.hqPlus.asks.read', 'Read'), tone: 'quiet' }
  }
}

type RowProps = {
  row: HqAskRow
  actions: HqPlusWorkActions
  onOpen: (row: HqAskRow) => void
}

function ItemRow({ item, ...props }: RowProps & { item: HqChatItem }): React.JSX.Element {
  const title = useHqChatTitle(item)
  return (
    <Row
      {...props}
      name={hqPlusRowName(item, title, props.actions)}
      tile={props.actions.tileOf(item)}
      picked={props.actions.picked === item.key}
    />
  )
}

function Row({
  row,
  actions,
  onOpen,
  name,
  tile,
  picked
}: RowProps & {
  name: string
  tile: ReturnType<HqPlusWorkActions['tileOf']> | null
  picked: boolean
}): React.JSX.Element {
  return (
    <HqPlusAskRow
      name={name}
      tile={tile}
      chip={chipOf(row.state)}
      question={row.ask.text}
      more={row.open > 1 ? `+${row.open - 1}` : null}
      age={hqPlusShortAge(row.ask.askedAt, actions.now)}
      title={row.ask.text}
      read={row.state === 'read'}
      ready={hqAskRowReady(row)}
      picked={picked}
      onOpen={() => onOpen(row)}
    />
  )
}

function firstLines(rows: readonly HqAskRow[]): number {
  let open = 0
  const end = rows.findIndex((row) => row.state !== 'read' && ++open > HQ_PLUS_ASKS_FIRST)
  return end === -1 ? rows.length : end
}

export function HqPlusAsks({
  asks,
  actions
}: {
  asks: HqPlusAskActions
  actions: HqPlusWorkActions
}): React.JSX.Element | null {
  const strip = useHqAskStrip(actions.now)
  const ring = useHqAskRing()
  const keybindings = useAppStore((state) => state.keybindings)
  const key = formatOptionalPrimaryShortcutLabel('hqPlus.nextAnswer', keybindings)
  const last = useRef<HqAskRow | null>(null)
  const [all, setAll] = useState(false)
  const [showEarlier, setShowEarlier] = useState(false)
  const [showRead, setShowRead] = useState(false)
  const open = (row: HqAskRow): void => {
    last.current = row
    // Why: a message that never reached the chat has nothing there to look at; its line has said it all.
    if (hqAskRowReady(row) && hqAskReadTarget(row.ask) === null) {
      void noteHqAsksSeen(row.sessionId, [row.ask.askId])
    }
    asks.open(row.ask)
  }
  const next = (): void => {
    const row = hqNextAnswer(strip, last.current)
    if (row) {
      open(row)
    }
  }
  useHqNextAnswerKey(next)
  if (strip.rows.length + strip.earlier.length + strip.read.length === 0) {
    return null
  }
  const line = (row: HqAskRow): React.JSX.Element => {
    const { item, name, project } = asks.chatOf(row.sessionId)
    const props = { row, actions, onOpen: open }
    return item ? (
      <ItemRow key={row.sessionId} {...props} item={item} />
    ) : (
      <Row
        key={row.sessionId}
        {...props}
        name={name ? hqPlusWorkTopic(name) : translate('auto.hqPlus.chat', 'chat')}
        tile={{
          letters: (project ?? '').slice(0, 2).toUpperCase(),
          color: actions.colorOfProject(project)
        }}
        picked={false}
      />
    )
  }
  const ready = [...strip.earlier, ...strip.rows].filter(hqAskRowReady).length
  const waiting = strip.rows.filter((row) => row.state === 'waiting').length
  const shown = all ? strip.rows.length : firstLines(strip.rows)
  return (
    <HqPlusAskStripView
      label={translate('auto.hqPlus.asks.title', 'YOUR QUESTIONS')}
      summary={[
        ready > 0
          ? translate('auto.hqPlus.asks.toRead', '{{count}} to read', { count: ready })
          : '',
        waiting > 0
          ? translate('auto.hqPlus.asks.nWaiting', '{{count}} waiting', { count: waiting })
          : ''
      ]
        .filter(Boolean)
        .join(' · ')}
      actions={
        <>
          <button
            type="button"
            className="hqp-pill"
            aria-pressed={ring}
            title={translate('auto.hqPlus.asks.ringHint', 'Outline chats with an unread answer')}
            onClick={() => setHqAskRing(!ring)}
          >
            {translate('auto.hqPlus.asks.ring', 'Outline')}
          </button>
          <button type="button" className="hqp-pill" disabled={ready === 0} onClick={next}>
            {translate('auto.hqPlus.asks.next', 'Next answer')}
            {key ? <span className="hqa-key">{key}</span> : null}
          </button>
        </>
      }
    >
      {strip.earlier.length > 0 ? (
        <HqPlusAskFold
          label={translate('auto.hqPlus.asks.earlier', 'Earlier · {{count}}', {
            count: strip.earlier.length
          })}
          open={showEarlier}
          onToggle={() => setShowEarlier(!showEarlier)}
        >
          {strip.earlier.map(line)}
        </HqPlusAskFold>
      ) : null}
      {strip.rows.slice(0, shown).map(line)}
      {shown < strip.rows.length ? (
        <button type="button" className="hqp-link hqw-closed-all" onClick={() => setAll(true)}>
          {translate('auto.hqPlus.asks.showAll', 'Show all · {{count}}', {
            count: strip.rows.length
          })}
        </button>
      ) : null}
      {strip.read.length > 0 ? (
        <HqPlusAskFold
          label={translate('auto.hqPlus.asks.readToday', 'Read today · {{count}}', {
            count: strip.read.length
          })}
          open={showRead}
          onToggle={() => setShowRead(!showRead)}
        >
          {strip.read.map(line)}
        </HqPlusAskFold>
      ) : null}
    </HqPlusAskStripView>
  )
}
