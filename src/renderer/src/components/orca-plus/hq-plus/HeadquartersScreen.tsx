// Custom build (headquarters)
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store'
import {
  readHeadquarters,
  withOpenChats,
  type HeadquartersCard
} from '../../../../../shared/hq-headquarters'
import { hqSpaceOf } from '../../../../../shared/hq-spaces'
import type { HqSpacesView } from '../hq/use-hq-spaces'
import { useHqChatSources } from '../hq/use-hq-chat-sources'
import { useHqChatList, useHqProjectColor } from '../hq/use-hq-chat-list'
import { hqChatLeadRoleByName, type HqChatItem } from '../hq/hq-chat-list'
import { hqChatPicked } from '../hq/hq-chat-ask'
import { acknowledgeHqChat, setShownHqChat } from '../hq/hq-chat-actions'
import { rememberedHqChat } from '../hq/hq-chat-open'
import { onHqTabRequested, takeRequestedHqTab } from '../hq/hq-view'
import { onHqReportRequested } from '../hq/hq-report-target'
import { findHqWorktreeId } from '../hq/hq-today-actions'
import { OrcaPlusThemeMenu } from '../theme/OrcaPlusThemeMenu'
import { PulseBellButton } from '../pulse-bell/PulseBellButton'
import { openHqRouteChat } from '../pulse-bell/hq-route-send'
import { HqPlusHqChatButton } from './HqPlusHqChatButton'
import { useHqPlusData } from './use-hq-plus-data'
import { useHqPlusSessionDrafts } from './use-hq-plus-drafts'
import { closeHqPlusChat } from './hq-plus-close-chat'
import { hqPlusChatOfSession } from './hq-plus-chats'
import { useHqPlusRootClass } from './hq-plus-theme'
import { HqPlusLayoutSwitch } from './HqPlusLayoutSwitch'
import { setHqPlusLayout } from './hq-plus-layout'
import { HqPlusRooms } from './HqPlusRooms'
import { WorkAgents, HeadquartersReview } from './HeadquartersReview'
import { HeadquartersChats } from './HeadquartersChats'
import { HeadquartersAnswers } from './HeadquartersAnswers'
import { HeadquartersBrain } from './HeadquartersBrain'
import { HeadquartersSources } from './HeadquartersSources'
import { HqPlusChatSession } from './HqPlusChatSession'
import {
  Divider,
  HeadquartersFeed,
  useHeadquartersResize,
  WorkCheckpoint
} from './HeadquartersFeed'

import './hq-plus.css'
import './hq-plus-map.css'
import './hq-plus-paper.css'
import './hq-plus-palette.css'
import './hq-plus-calm.css'
import './hq-plus-graphite-light.css'

function showFeed() {
  setHqPlusLayout('current')
}

export function HeadquartersScreen({
  spaces,
  room
}: {
  spaces: HqSpacesView
  room: string | null
}) {
  const root = useHqPlusRootClass()
  const data = useHqPlusData(room)
  const snapshot = useMemo(() => readHeadquarters(data.feed?.headquarters), [data.feed])
  const { items } = useHqChatList()
  const drafts = useHqPlusSessionDrafts()
  const colorOf = useHqProjectColor()
  const hqPath = useAppStore((s) => s.settings?.hqPath ?? null)
  const hqWorktreeId = useAppStore((s) =>
    findHqWorktreeId(s.settings?.hqPath, s.repos, s.worktreesByRepo)
  )
  const chats = useMemo(
    () =>
      items.filter(
        (item) =>
          item.kind === 'chat' &&
          (!room ||
            hqSpaceOf(spaces.spaces, { repoId: item.repoId, project: item.projectName })?.slug ===
              room)
      ),
    [items, room, spaces.spaces]
  )
  const sources = useHqChatSources(chats)
  const cards = useMemo(
    () =>
      snapshot && snapshot.room === room
        ? withOpenChats(
            snapshot,
            chats.flatMap((chat) =>
              chat.kind === 'chat'
                ? [
                    {
                      session: chat.tab.entityId,
                      room: hqSpaceOf(spaces.spaces, {
                        repoId: chat.repoId,
                        project: chat.projectName
                      })?.slug,
                      connectors: sources.get(chat.key),
                      title: chat.tab.customLabel || chat.tab.label || chat.projectName,
                      project: chat.projectName,
                      at: chat.sortAt,
                      lead: !!hqChatLeadRoleByName(chat),
                      group: chat.group,
                      needsOwner: chat.group === 'needs'
                    }
                  ]
                : []
            )
          )
        : [],
    [snapshot, room, chats, sources, spaces.spaces]
  )
  const [selection, setSelection] = useState<{ workId: string; lead: string | null } | null>(null)
  const [direct, setDirect] = useState(() =>
    takeRequestedHqTab() === 'chats' ? rememberedHqChat() : null
  )
  const [focus, setFocus] = useState(false)
  const [menuCollapsed, setMenuCollapsed] = useState<boolean | null>(null)
  const [details, setDetails] = useState(false)
  const [pending, setPending] = useState(false)
  const byKey = direct ? chats.find((item) => item.key === direct) : null
  const selected = direct
    ? cards.find(
        (card) =>
          byKey?.kind === 'chat' &&
          (card.lead === byKey.tab.entityId || card.members.includes(byKey.tab.entityId))
      )
    : cards.find((card) => card.workId === selection?.workId)
  const changedLead = !direct && !!selected && selected.lead !== selection?.lead
  const chat = direct
    ? byKey
    : changedLead
      ? null
      : hqPlusChatOfSession(chats, selected?.lead ?? null)
  const open = !!(selected || chat || direct)
  const focused = focus && open
  const collapsed = menuCollapsed ?? open
  const right = useHeadquartersResize('session', open && !focused)
  const dismiss = () => {
    setSelection(null)
    setDirect(null)
    setFocus(false)
  }
  const choose = (card: HeadquartersCard) => {
    hqChatPicked()
    setDirect(null)
    setSelection({ workId: card.workId, lead: card.lead })
    setDetails(false)
    acknowledgeHqChat(hqPlusChatOfSession(chats, card.lead) ?? undefined)
  }
  const viewChat = (item: HqChatItem) => {
    hqChatPicked()
    setDirect(item.key)
    setDetails(false)
    acknowledgeHqChat(item)
  }
  useEffect(() => onHqReportRequested(showFeed), [])
  useEffect(
    () =>
      onHqTabRequested((tab) => {
        if (tab !== 'chats') {
          showFeed()
          return
        }
        takeRequestedHqTab()
        setDirect(rememberedHqChat())
        setDetails(false)
      }),
    []
  )
  useEffect(() => {
    setShownHqChat(chat ?? null)
    return () => setShownHqChat(null)
  }, [chat])
  const oldHost = data.feed && !snapshot
  const notice =
    data.error ||
    (oldHost
      ? 'Update the host for Headquarters. Feed and Board are still available.'
      : !snapshot
        ? 'Loading work…'
        : null)
  return (
    <div className={root}>
      <header className="hqp-top">
        <HqPlusRooms
          spaces={spaces.spaces}
          active={room}
          allLabel="All"
          countOf={() => 0}
          onPick={spaces.setActive}
        />
        <HqPlusLayoutSwitch layout="headquarters" onLayout={setHqPlusLayout} />
        <span className="hqp-spacer" />
        <HqPlusHqChatButton hqPath={hqPath} hqWorktreeId={hqWorktreeId} />
        <OrcaPlusThemeMenu />
        <PulseBellButton />
      </header>
      <div className="@container flex min-h-0 overflow-hidden bg-background text-foreground">
        <div
          className={
            focused ? 'hidden' : open ? 'hidden min-w-0 flex-1 @3xl:flex' : 'flex min-w-0 flex-1'
          }
        >
          <HeadquartersFeed
            cards={cards}
            current={selected?.workId ?? null}
            drafts={drafts}
            onPick={choose}
            onMenu={() => setMenuCollapsed(!collapsed)}
            retry={data.error ? data.reload : undefined}
            collapsed={collapsed}
            notice={notice}
          />
        </div>
        {open && (
          <>
            {!focused && (
              <div className="hidden @3xl:flex">
                <Divider label="Resize chat" resize={right} />
              </div>
            )}
            <div
              ref={right.containerRef}
              className={
                focused
                  ? 'flex min-w-0 flex-1 flex-col'
                  : 'flex min-w-0 flex-1 flex-col @3xl:max-w-[56%] @3xl:flex-none'
              }
            >
              <div className="flex items-center gap-1 border-b px-2 py-1">
                <h2 className="min-w-0 flex-1 truncate px-1 text-sm font-semibold">
                  {selected?.title || 'Headquarters'}
                </h2>
                {selected && (
                  <HeadquartersChats
                    card={selected}
                    items={chats}
                    current={chat?.kind === 'chat' ? chat.tab.entityId : null}
                    onPick={viewChat}
                    onLead={() => choose(selected)}
                  />
                )}
                {selected && chat && (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-expanded={details}
                    onClick={() => setDetails(!details)}
                  >
                    Details
                  </Button>
                )}
                <Button
                  className="hidden @3xl:inline-flex"
                  variant="ghost"
                  size="sm"
                  onClick={() => setFocus(!focus)}
                >
                  {focus ? 'Show work' : 'Focus'}
                </Button>
                <Button variant="ghost" size="sm" onClick={dismiss}>
                  Close
                </Button>
              </div>
              {selected && (details || !chat) && (
                <div
                  className={
                    chat
                      ? 'scrollbar-sleek max-h-[40%] overflow-auto border-b'
                      : 'scrollbar-sleek overflow-auto'
                  }
                >
                  <WorkCheckpoint card={selected}>
                    {chat?.kind === 'chat' && <WorkAgents key={chat.key} item={chat} />}
                    <HeadquartersAnswers card={selected} reload={data.reload} />
                    <HeadquartersBrain
                      key={`brain:${selected.result?.token ?? selected.workId}`}
                      card={selected}
                    />
                    {changedLead && selected.lead && (
                      <Button variant="outline" onClick={() => choose(selected)}>
                        Open new lead
                      </Button>
                    )}
                    {!changedLead && !chat && selected.lead && selected.worktreeId && (
                      <Button
                        variant="outline"
                        disabled={pending}
                        onClick={() => {
                          if (!selected.lead || !selected.worktreeId) {
                            return
                          }
                          setPending(true)
                          void openHqRouteChat(
                            { sessionId: selected.lead, worktreeId: selected.worktreeId },
                            { show: false }
                          ).finally(() => setPending(false))
                        }}
                      >
                        {pending ? 'Restoring…' : 'Restore original chat'}
                      </Button>
                    )}
                    {(selected.decisions.length > 0 ||
                      selected.review ||
                      selected.questions.some((q) => q.pending)) && (
                      <Button className="ml-1" variant="outline" onClick={showFeed}>
                        Review in Feed
                      </Button>
                    )}
                    <HeadquartersSources
                      key={selected.workId}
                      card={selected}
                      reload={data.reload}
                    />
                    <HeadquartersReview
                      chats={chats}
                      key={`review:${selected.result?.token ?? selected.workId}`}
                      card={selected}
                      reload={data.reload}
                    />
                  </WorkCheckpoint>
                </div>
              )}
              {chat && (
                <div className="hqp-pv min-h-0 flex-1 overflow-hidden">
                  <HqPlusChatSession
                    key={chat.key}
                    item={chat}
                    role={hqChatLeadRoleByName(chat)}
                    tile={{ letters: chat.projectName.slice(0, 2), color: colorOf(chat.repoId) }}
                    color={colorOf(chat.repoId)}
                    status={null}
                    siblings={chats.filter((c) => c.repoId === chat.repoId)}
                    onPick={viewChat}
                    closer={{
                      working: chat.group === 'working',
                      close: () => closeHqPlusChat(chat)
                    }}
                  />
                </div>
              )}
              {!selected && !chat && (
                <div className="m-auto max-w-sm p-6 text-sm text-muted-foreground">
                  {direct
                    ? 'Chat unavailable in this room.'
                    : 'Select work to see its history and open the lead chat.'}
                  {data.error && (
                    <Button variant="outline" onClick={() => data.reload()}>
                      Retry
                    </Button>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
