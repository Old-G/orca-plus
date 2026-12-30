// Custom build (headquarters)
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { readHeadquarters, type HeadquartersCard } from '../../../../../shared/hq-headquarters'
import { withOpenChats } from '../../../../../shared/hq-headquarters-chats'
import {
  selectCard,
  selectedCard,
  type HeadquartersSelection
} from '../../../../../shared/hq-headquarters-selection'
import { useHqProjectPages } from '../hq/use-hq-project-pages'
import { hqSpaceOf } from '../../../../../shared/hq-spaces'
import { requestHqCard } from '../hq/hq-card-request'
import type { HqSpacesView } from '../hq/use-hq-spaces'
import { useHqChatSources } from '../hq/use-hq-chat-sources'
import { useHqChatList, useHqProjectColor } from '../hq/use-hq-chat-list'
import { hqChatLeadRoleByName, type HqChatItem } from '../hq/hq-chat-list'
import { hqChatPicked } from '../hq/hq-chat-ask'
import { acknowledgeHqChat, setShownHqChat } from '../hq/hq-chat-actions'
import { openHqScreen } from '../hq/hq-view'
import { findHqWorktreeId } from '../hq/hq-today-actions'
import { OrcaPlusThemeMenu } from '../theme/OrcaPlusThemeMenu'
import { PulseBellButton } from '../pulse-bell/PulseBellButton'
import { openHqRouteChat } from '../pulse-bell/hq-route-reopen'
import { HqPlusHqChatButton } from './HqPlusHqChatButton'
import { useHqPlusData } from './use-hq-plus-data'
import { useHqPlusSessionDrafts } from './use-hq-plus-drafts'
import { closeHqPlusChat, useHqPlusOpenChats } from './hq-plus-close-chat'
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
  useHeadquartersFocus,
  useHeadquartersResize
} from './HeadquartersFeed'
import { HeadquartersWorkBar } from '../../../../../shared/hq-plus-views/HeadquartersCheckpoint'
import { WorkCheckpoint } from './HeadquartersCheckpoint'
import { clearEndedLine } from './headquarters-selection'
import { headquartersSubagents, useHeadquartersSubagents } from './headquarters-subagents'
import { useDirectChat } from './use-direct-chat'

import '../../../../../shared/hq-plus-views/hq-plus.css'
import './hq-plus-map.css'
import '../../../../../shared/hq-plus-views/hq-plus-paper.css'
import '../../../../../shared/hq-plus-views/hq-plus-palette.css'
import '../../../../../shared/hq-plus-views/hq-plus-calm.css'
import './hq-plus-graphite-light.css'

function showBoard() {
  setHqPlusLayout('board')
}

function showApprove() {
  openHqScreen('approve')
}

export function HeadquartersScreen({
  spaces,
  room
}: {
  spaces: HqSpacesView
  room: string | null
}) {
  const t = useTranslate()
  const root = useHqPlusRootClass()
  const data = useHqPlusData(room)
  // A failed refresh can leave an old feed in memory. Hide it until a successful read.
  const snapshot = useMemo(
    () => (data.error != null ? null : readHeadquarters(data.feed?.headquarters)),
    [data.feed, data.error]
  )
  const items = useHqPlusOpenChats(useHqChatList().items)
  const drafts = useHqPlusSessionDrafts()
  const colorOf = useHqProjectColor()
  const hqPath = useAppStoreKey('settings', (settings) => settings?.hqPath ?? null)
  const hqWorktreeId = useAppStoreFields(['settings', 'repos', 'worktreesByRepo'], (s) =>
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
  const pages = useHqProjectPages()
  const slugOf = useMemo(
    () =>
      new Map(pages.status === 'ready' ? pages.pages.map((page) => [page.repoId, page.slug]) : []),
    [pages]
  )
  const cards = useMemo(
    () =>
      snapshot && snapshot.room === room
        ? withOpenChats(
            snapshot,
            chats.flatMap((chat) =>
              chat.kind === 'chat'
                ? [
                    {
                      slug: slugOf.get(chat.repoId),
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
    [snapshot, room, chats, sources, spaces.spaces, slugOf]
  )
  const subagents = useMemo(() => headquartersSubagents(chats), [chats])
  const [selection, setSelection] = useState<HeadquartersSelection | null>(null)
  const [focus, setFocus] = useState(false)
  const [menuCollapsed, setMenuCollapsed] = useState<boolean | null>(null)
  const [details, setDetails] = useState(false)
  const [pending, setPending] = useState(false)
  const [direct, setDirect] = useDirectChat({
    chats,
    cards,
    ready: snapshot?.room === room,
    reload: data.reload,
    setDetails
  })
  const byKey = direct ? chats.find((item) => item.key === direct) : null
  const selected = direct
    ? cards.find(
        (card) =>
          byKey?.kind === 'chat' &&
          (card.lead === byKey.tab.entityId || card.members.includes(byKey.tab.entityId))
      )
    : snapshot
      ? selectedCard(cards, selection, room, (lead) => !!hqPlusChatOfSession(chats, lead))
      : undefined
  const changedLead = !direct && !!selected && selected.lead !== selection?.lead
  const chat = direct
    ? byKey
    : changedLead
      ? null
      : hqPlusChatOfSession(chats, selected?.lead ?? null)
  const open = !!(selected || chat || direct)
  const { opener, closeButton } = useHeadquartersFocus(open)
  const focused = focus && open
  const collapsed = menuCollapsed ?? open
  const right = useHeadquartersResize('session', open && !focused)
  const dismiss = () => {
    setSelection(null)
    setDirect(null)
    setFocus(false)
  }
  const showChat = (item: HqChatItem) => {
    hqChatPicked()
    setDirect(item.key)
    setDetails(false)
  }
  const chatSeen = (item: HqChatItem) => {
    clearEndedLine(
      cards.find((card) => item.kind === 'chat' && card.lead === item.tab.entityId),
      data.reload
    )
    acknowledgeHqChat(item)
  }
  const subagentView = useHeadquartersSubagents(chat, showChat, chatSeen)
  const choose = (card: HeadquartersCard) => {
    hqChatPicked()
    setDirect(null)
    setSelection(selectCard(card))
    clearEndedLine(card, data.reload)
    setDetails(false)
    const lead = hqPlusChatOfSession(chats, card.lead)
    subagentView.uncover(lead)
    acknowledgeHqChat(lead ?? undefined)
  }
  const viewChat = (item: HqChatItem) => {
    showChat(item)
    subagentView.uncover(item)
    chatSeen(item)
  }
  useEffect(() => {
    setShownHqChat(chat ?? null)
    return () => setShownHqChat(null)
  }, [chat])
  const oldHost = data.feed && !snapshot
  const notice =
    data.error ||
    (oldHost
      ? t(
          'auto.headquartersOverview.oldHost',
          'Update the host for Headquarters. Feed is still available.'
        )
      : !snapshot || snapshot.room !== room
        ? t('auto.headquartersOverview.loading', 'Loading work…')
        : null)
  return (
    <div className={root} style={{ gridTemplateRows: 'auto minmax(0, 1fr)' }}>
      <header className="hqp-top">
        <HqPlusRooms
          spaces={spaces.spaces}
          active={room}
          allLabel={t('auto.headquartersOverview.all', 'All')}
          countOf={() => 0}
          onPick={(slug) => {
            requestHqCard(null)
            spaces.setActive(slug)
          }}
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
            subagents={{
              bySession: subagents,
              onOpen: (subagent, trigger) => {
                const item = hqPlusChatOfSession(chats, subagent.session)
                if (item) {
                  opener.current = trigger
                  subagentView.press(item, subagent.id)
                }
              }
            }}
            onPick={(card, trigger) => {
              opener.current = trigger
              choose(card)
            }}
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
                <Divider
                  label={t('auto.headquartersOverview.resizeChat', 'Resize chat')}
                  resize={right}
                />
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
              <HeadquartersWorkBar title={selected?.title || 'Headquarters'}>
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
                    {t('auto.headquartersOverview.details', 'Details')}
                  </Button>
                )}
                <Button
                  className="hidden @3xl:inline-flex"
                  variant="ghost"
                  size="sm"
                  onClick={() => setFocus(!focus)}
                >
                  {focus
                    ? t('auto.headquartersOverview.showWork', 'Show work')
                    : t('auto.headquartersOverview.focus', 'Focus')}
                </Button>
                <Button ref={closeButton} variant="ghost" size="sm" onClick={dismiss}>
                  {t('auto.headquartersOverview.close', 'Close')}
                </Button>
              </HeadquartersWorkBar>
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
                        {t('auto.headquartersOverview.openLead', 'Open new lead')}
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
                        {pending
                          ? t('auto.headquartersOverview.restoring', 'Restoring…')
                          : t('auto.headquartersOverview.restore', 'Restore original chat')}
                      </Button>
                    )}
                    {(selected.decisions.length > 0 ||
                      selected.review ||
                      selected.questions.some((q) => q.pending)) && (
                      <Button
                        className="ml-1"
                        variant="outline"
                        onClick={selected.decisions.length ? showApprove : showBoard}
                      >
                        {t('auto.headquartersOverview.openBoard', 'Review in Feed')}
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
                    ? t('auto.headquartersOverview.unavailable', 'Chat unavailable in this room.')
                    : t(
                        'auto.headquartersOverview.selectWork',
                        'Select work to see its history and open the lead chat.'
                      )}
                  {data.error && (
                    <Button variant="outline" onClick={() => data.reload()}>
                      {t('auto.headquartersOverview.retry', 'Retry')}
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
