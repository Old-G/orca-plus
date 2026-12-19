import { reportUrgency } from '../../../../../shared/hq-report-urgency'
import { translate } from '@/i18n/i18n'
import { formatRelativeTime } from '@/components/activity/threads/activity-thread-presentation'
import { hqPlusShortAge } from './hq-plus-short-age'
import type { HqChatItem } from '../hq/hq-chat-list'
import { useHqChatTitle } from '../hq/HqChatAvatar'
import type { HqPlusTreeRow } from './hq-plus-chat-tree'
import { hqPlusFirstLine, hqPlusMrOf, hqPlusWorkTopic } from './hq-plus-work-view'
import { useHqPlusChatChip, type HqPlusChatChip } from './use-hq-plus-chat-chip'
import { hqPlusDraftChip, hqPlusDraftTitle } from './hq-plus-draft-chip'
import { HqPlusRowActions } from './HqPlusRowActions'
import type { HqPlusWorkActions } from './HqPlusWork'

export function lastReportOf(item: HqChatItem, reply: string | null): string | null {
  return (
    hqPlusFirstLine(reply ?? item.card?.lastAgentMessage) ??
    hqPlusFirstLine(item.card?.askSummary) ??
    null
  )
}

export function boardUrgency(
  item: HqChatItem,
  reply?: string | null
): ReturnType<typeof reportUrgency> {
  if (item.group === 'working' || item.group === 'needs') {
    return null
  }
  return reportUrgency(hqPlusFirstLine(reply ?? item.card?.lastAgentMessage) ?? '')
}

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
  const draft = actions.draftOf?.(item) ?? null
  const urgency = board ? boardUrgency(item, reply) : null
  const chip = hqPlusDraftChip(
    urgency ? { label: urgency, tone: urgency === 'WAITING FOR LEAD' ? 'waits' : 'move' } : real,
    draft
  )
  const waitsOn = actions.waitOf(item)
  const report = hqPlusFirstLine(reply ?? item.card?.lastAgentMessage)
  const ask = board
    ? (actions.ownerWaitOf?.(item) ??
      (item.group === 'needs' ? (hqPlusFirstLine(item.card?.askSummary) ?? report) : null))
    : null
  const waiting = waitsOn
    ? translate('auto.hqPlus.side.waitsFor', 'Waits for {{who}} · {{what}}', {
        who: waitsOn.who ?? translate('auto.hqPlus.side.someone', 'someone'),
        what: waitsOn.title
      })
    : waitingFor
  const last =
    board && urgency && !draft?.trim()
      ? report?.replace(/^(?:WAITING FOR LEAD|NEEDS DECISION|BLOCKED)\b\s*[:·-]?\s*/i, '')
      : board
        ? report
        : (lastReportOf(item, reply) ?? waiting)
  const mr = hqPlusMrOf(reply ?? item.card?.lastAgentMessage)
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
            <span className="hqw-tt">{actions.planTitleOf?.(item) || hqPlusWorkTopic(title)}</span>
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
      <span className="hqw-last">{last !== ask ? last : ''}</span>
      <span className="hqw-mr">{mr ?? ''}</span>
      <span className="hqw-age">
        {item.sortAt
          ? board
            ? hqPlusShortAge(item.sortAt, actions.now)
            : formatRelativeTime(item.sortAt, actions.now)
          : ''}
      </span>
      {ask ? (
        <span className="hqw-detail hqw-ask">
          {translate('auto.hqPlus.board.yourMove', 'Your move')} · {ask}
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
        style={tile?.color ? ({ '--hqp-room': tile.color } as React.CSSProperties) : undefined}
      >
        {button}
        <HqPlusRowActions
          item={item}
          title={title}
          actions={lead && actions.launch ? { ...actions, newChatWorktreeOf: undefined } : actions}
        />
      </div>
      {waiting && waiting !== last ? (
        <details className="hqw-wait">
          <summary>
            {waitsOn?.who
              ? translate('auto.hqPlus.board.awaiting', 'Waiting for {{who}}', { who: waitsOn.who })
              : translate('auto.hqPlus.board.waitDetails', 'Waiting for a reply')}
          </summary>
          <div>{waitsOn?.title || waiting}</div>
        </details>
      ) : null}
    </>
  )
}
