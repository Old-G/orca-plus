// Custom build (hq-plus-ui-v2): «Session» with a chat open — the live chat and its composer under a short
// header; «History» swaps the chat for every chat of its project, open ones first, and a click opens it.
import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { hqChatTabId, type HqChatItem } from '../hq/hq-chat-list'
import { HqChatInView } from '../hq/hq-chat-in-view'
import { useHqChatTitle } from '../hq/HqChatAvatar'
import { HqPlusRoleTag, hqPlusRoleTitle } from './HqPlusRoleTag'
import type { HqChatRole } from '../../../../../shared/hq-chat-role'
import { HqChatBody } from '../hq/HqChatPane'
import { HqProjectHistoryList } from '../hq/HqProjectHistoryList'
import { useHqProjectHistory } from '../hq/use-hq-project-history'
import type { HqPlusTile } from './HqPlusChatRow'
import type { HqPlusBadge } from '../../../../../shared/hq-plus-kinds'
import { HqPlusBadges } from './HqPlusBadge'
import { HqPlusProject } from './HqPlusProject'
import { HqPlusCloseChat, type HqPlusChatCloser } from './HqPlusCloseChat'

function tileStyle(
  color: string | null
): (React.CSSProperties & Record<'--hqp-room', string>) | undefined {
  return color ? { '--hqp-room': color } : undefined
}

function OpenChatRow({
  item,
  current,
  onPick
}: {
  item: HqChatItem
  current: boolean
  onPick: (item: HqChatItem) => void
}): React.JSX.Element {
  const title = useHqChatTitle(item)
  return (
    <button
      type="button"
      className="hqp-qi ses"
      aria-current={current ? 'true' : undefined}
      onClick={() => onPick(item)}
    >
      <span className="hqp-dot" />
      <span className="t">{title}</span>
      <span className="ag">{translate('auto.hqPlus.history.open', 'open')}</span>
    </button>
  )
}

function History({
  item,
  siblings,
  color,
  onPick
}: {
  item: HqChatItem
  siblings: readonly HqChatItem[]
  color: string | undefined
  onPick: (item: HqChatItem) => void
}): React.JSX.Element {
  const past = useHqProjectHistory(item.worktreeId, item.repoId)
  return (
    <div className="hqp-hist">
      <div className="hqp-hist-h">
        {translate('auto.hqPlus.history.title', 'all chats · {{project}}', {
          project: item.projectName
        })}
      </div>
      {siblings.map((chat) => (
        <OpenChatRow key={chat.key} item={chat} current={chat.key === item.key} onPick={onPick} />
      ))}
      {past.length > 0 ? (
        <HqProjectHistoryList
          key={item.worktreeId}
          chats={past}
          projectName={item.projectName}
          color={color ?? 'var(--hqp-faint)'}
        />
      ) : null}
    </div>
  )
}

export type HqPlusChatNav = {
  canBack: boolean
  canForward: boolean
  onBack: () => void
  onForward: () => void
}

function ChatNav({ nav }: { nav: HqPlusChatNav }): React.JSX.Element {
  return (
    <span className="hqp-ses-nav">
      <button
        type="button"
        className="hqp-ses-nav-b"
        disabled={!nav.canBack}
        aria-label={translate('auto.hqPlus.session.back', 'Previous chat')}
        title={translate('auto.hqPlus.session.back', 'Previous chat')}
        onClick={nav.onBack}
      >
        ←
      </button>
      <button
        type="button"
        className="hqp-ses-nav-b"
        disabled={!nav.canForward}
        aria-label={translate('auto.hqPlus.session.forward', 'Next chat')}
        title={translate('auto.hqPlus.session.forward', 'Next chat')}
        onClick={nav.onForward}
      >
        →
      </button>
    </span>
  )
}

export function HqPlusChatSession({
  item,
  role = null,
  tile,
  status,
  color,
  siblings,
  onPick,
  nav,
  closer
}: {
  item: HqChatItem
  /** Custom build (hq-chat-roles): the role it was launched with, before its title. */
  role?: HqChatRole | null
  tile: HqPlusTile
  status: HqPlusBadge | null
  color: string | undefined
  /** The project's chats open as tabs, this one included. */
  siblings: readonly HqChatItem[]
  onPick: (item: HqChatItem) => void
  /** Custom build (hq-session-history, owner 27.11): ← / → through the chats opened in this app run. */
  nav?: HqPlusChatNav
  /** Custom build (hq-chain-parent, C5): × closes the tab as everywhere in HQ+; History keeps the chat. */
  closer?: HqPlusChatCloser
}): React.JSX.Element {
  const title = hqPlusRoleTitle(useHqChatTitle(item), role)
  const [history, setHistory] = useState(false)
  // Custom build (hq-plus-ui-v3): «Project» stays in HQ+ — files, source control, checks here.
  const [project, setProject] = useState(false)
  if (project) {
    return <HqPlusProject item={item} onBack={() => setProject(false)} />
  }
  return (
    <div className="hqp-chat flex h-full min-h-0 flex-col">
      <div className="hqp-ses-h">
        {nav ? <ChatNav nav={nav} /> : null}
        <span className="hqp-tile" style={tileStyle(tile.color)} aria-hidden="true">
          {tile.letters}
        </span>
        <span className="t" title={`${title} · ${item.projectName}`}>
          <HqPlusRoleTag role={role} />
          {title}
          {/* Custom build (hq-plus-all-projects): whose chat this is, not only its tile (owner, 30.10). */}
          <small className="hqp-ses-proj">{item.projectName}</small>
        </span>
        {status ? <HqPlusBadges badges={[status]} /> : null}
        <button
          type="button"
          className="hqp-pill"
          aria-pressed={history}
          onClick={() => setHistory(!history)}
        >
          {translate('auto.hqPlus.history', 'History')}
        </button>
        <button type="button" className="hqp-pill" onClick={() => setProject(true)}>
          {translate('auto.hqPlus.openProject', 'Project')}
        </button>
        {closer ? <HqPlusCloseChat key={item.key} closer={closer} name={title} /> : null}
      </div>
      {history ? (
        <History
          item={item}
          siblings={siblings}
          color={color}
          onPick={(picked) => {
            setHistory(false)
            onPick(picked)
          }}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <HqChatInView tabId={hqChatTabId(item)} />
          <HqChatBody key={item.key} item={item} />
        </div>
      )}
    </div>
  )
}

/** Custom build (hq-plus-ui-v3): the chat folded to a bar at the foot of the right column. */
export function HqPlusChatBar({
  item,
  onExpand
}: {
  item: HqChatItem
  onExpand: () => void
}): React.JSX.Element {
  const title = useHqChatTitle(item)
  return (
    <div className="hqp-cbar">
      <span className="hqp-dot" aria-hidden="true" />
      <span className="t">{title}</span>
      <button type="button" className="hqp-link" onClick={onExpand}>
        {translate('auto.hqPlus.chatBar.expand', 'Expand')}
      </button>
    </div>
  )
}
