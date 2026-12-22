import { translate } from '@/i18n/i18n'
import { formatRelativeTime } from '@/components/activity/threads/activity-thread-presentation'
import { hqPlusShortAge } from '../../../../../shared/hq-plus-short-age'
import { useHqChatTitle } from '../hq/HqChatAvatar'
import type { HqPlusTreeRow } from './hq-plus-chat-tree'
import { hqPlusRowName, hqPlusRowText } from './hq-plus-row-text'
import { hqPlusFirstLine } from './hq-plus-work-view'
import { useHqPlusChatChip, type HqPlusChatChip } from './use-hq-plus-chat-chip'
import { useHqPlusLeadSummary } from './use-hq-plus-last-reply'
import { hqPlusDraftTitle } from './hq-plus-draft-chip'
import { useHqPlusLeadText } from './HqPlusLeadText'
import { HqPlusRowActions } from './HqPlusRowActions'
import type { HqPlusWorkActions } from './HqPlusWork'

export function StatusChip({
  chip,
  draft
}: {
  chip: HqPlusChatChip | null
  draft?: string | null
}): React.JSX.Element {
  return chip ? (
    <span className="hqp-badge" data-tone={chip.tone} title={hqPlusDraftTitle(chip, draft)}>
      {chip.label}
    </span>
  ) : (
    <span className="hqw-faint">{translate('auto.hqPlus.side.nothing', 'Idle')}</span>
  )
}

export function ProjectChip({
  name,
  color
}: {
  name: string
  color: string | null
}): React.JSX.Element {
  return (
    <span className="hqw-chip" style={color ? { color } : undefined} title={name}>
      {name}
    </span>
  )
}

export function WorkRow({
  row,
  actions,
  board,
  lead = false
}: {
  lead?: boolean
  row: HqPlusTreeRow
  actions: HqPlusWorkActions
  board: boolean
}): React.JSX.Element {
  const { item } = row
  const title = useHqChatTitle(item)
  const { chip: real, live, reply, waitingFor } = useHqPlusChatChip(item, actions.now, true)
  const leadSession =
    lead && item.kind === 'chat' && item.tab.contentType === 'agent-session'
      ? item.tab.entityId
      : null
  const leadSummary = useHqPlusLeadSummary(leadSession)
  const { draft, urgency, chip, under, ask, last, mr } = hqPlusRowText({
    item,
    lead,
    board,
    reply,
    state: { chip: real, waitingFor },
    leadSummary,
    actions
  })
  const leadText = useHqPlusLeadText({
    rowKey: item.key,
    name: board ? hqPlusRowName(item, title, actions) : title,
    sessionId: board ? leadSession : null,
    summaryItemId: leadSummary?.itemId ?? null,
    hasAsk: !!ask,
    under
  })
  // T5c: the board's row wears the Feed card's look — the same .hqp-tile in the project's colour and the
  // chat's name — so the colour comes from --hqp-room, the one variable the Feed's tile reads.
  const tile = board ? actions.tileOf(item) : null
  const button = (
    <button
      type="button"
      className="hqw-tr"
      data-lead={lead || undefined}
      data-urgent={urgency || undefined}
      data-you={item.group === 'needs' ? 'true' : undefined}
      data-live={live ? 'true' : undefined}
      aria-current={actions.picked === item.key ? 'true' : undefined}
      title={
        board
          ? `${actions.slugOf(item)}${reply ? ` · ${hqPlusFirstLine(reply)?.slice(0, 300) ?? ''}` : ''}`
          : reply
            ? hqPlusFirstLine(reply)?.slice(0, 300)
            : undefined
      }
      style={tile?.color ? ({ '--hqp-room': tile.color } as React.CSSProperties) : undefined}
      data-tinted={tile?.color ? 'true' : undefined}
      onClick={() => actions.onOpen(item)}
    >
      <span className="hqw-nm" style={{ '--hqw-depth': row.depth } as React.CSSProperties}>
        {row.depth > 0 ? (
          <span className="hqw-hook" aria-hidden="true">
            ↳
          </span>
        ) : null}
        {tile ? (
          <span className="hqp-tile hqw-tile" aria-hidden="true">
            {tile.letters}
          </span>
        ) : null}
        {board ? (
          // T5g (owner 26.11): the tile's two letters do not say which project — its name sits under the chat's.
          <span className="hqw-nt">
            <span className="hqw-tt">{hqPlusRowName(item, title, actions)}</span>
            <span className="hqw-proj">{actions.slugOf(item)}</span>
          </span>
        ) : (
          <span className="hqw-tt">{title}</span>
        )}
        {row.children > 0 ? <span className="hqp-pc-kids">{row.children}</span> : null}
      </span>
      <span>
        <ProjectChip name={actions.slugOf(item)} color={actions.colorOf(item)} />
      </span>
      <span>
        <StatusChip chip={chip} draft={draft} />
      </span>
      <span className="hqw-last">{last}</span>
      <span className="hqw-mr">{mr ?? ''}</span>
      <span className="hqw-age">
        {item.sortAt
          ? board
            ? hqPlusShortAge(item.sortAt, actions.now)
            : formatRelativeTime(item.sortAt, actions.now)
          : ''}
      </span>
      {under.summary || under.newer || ask ? (
        <span className="hqw-under">
          {leadText.lines}
          {ask ? (
            <span className="hqw-detail hqw-ask" title={ask}>
              {translate('auto.hqPlus.board.yourMove', 'Your move')} · {ask}
            </span>
          ) : null}
        </span>
      ) : null}
    </button>
  )
  if (!board) {
    return button
  }
  // Why a wrapper: the row is a button, and a button cannot hold the + and × buttons.
  return (
    <>
      <div
        className="hqw-row"
        data-summary={under.summary ? 'true' : undefined}
        style={tile?.color ? ({ '--hqp-room': tile.color } as React.CSSProperties) : undefined}
      >
        {button}
        {leadText.toggle}
        {leadText.full}
        <HqPlusRowActions
          item={item}
          title={title}
          actions={lead && actions.launch ? { ...actions, newChatWorktreeOf: undefined } : actions}
        />
      </div>
      {under.wait ? (
        under.wait.who ? (
          <details className="hqw-wait">
            <summary>
              {translate('auto.hqPlus.board.awaiting', 'Waiting for {{who}}', {
                who: under.wait.who
              })}
            </summary>
            <div>{under.wait.text}</div>
          </details>
        ) : (
          <div className="hqw-wait hqw-wait-line" title={under.wait.text}>
            {[translate('auto.hqPlus.board.waits', 'Waiting'), under.wait.text]
              .filter(Boolean)
              .join(' · ')}
          </div>
        )
      ) : null}
    </>
  )
}
