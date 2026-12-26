// Custom build (hq-plus-phone): HQ+ on the phone, as the desktop's HQ+ laid out for one hand —
// Headquarters, the Board or the Map in the centre, everything else in a drawer on the left (☰ or a swipe from
// the edge), views on a panel from the right, links in a sheet from the bottom. The same reads and feed
// rules as the desktop. Board approvals require an explicit grant for this phone.
import { useLocalSearchParams } from 'expo-router'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import { hqPlusRoomToShow } from '../../../src/shared/hq-plus-feed-filter'
import { hqPlusInboxPartCounts } from '../../../src/shared/hq-plus-inbox'
import { hqPlusProjectCardOf } from '../../../src/shared/hq-plus-project-cards'
import { hqChatSessionHref } from '../hq/MobileHqChatList'
import { MobileVoicePromptSheet } from '../hq/MobileVoicePromptSheet'
import { hostStackHostRoute } from '../navigation/host-stack-navigation'
import { useRouteHandoff } from '../navigation/route-handoff'
import { firstParam } from '../navigation/route-param-reader'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import { hqPlusPhoneChatOf, hqPlusPhoneRoomOf, strictRoomChats } from './hq-plus-phone-feed'
import { useHqpMacPaletteRead } from './hq-plus-mac-palette-choice'
import { hqPlusSettingsRead } from './hq-plus-phone-operations'
import { hqpScreenStyles as styles } from './hq-plus-phone-theme'
import { hqpCardSettlingOf } from './hqp-card-settling'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import type { HqpView } from './mobile-hq-plus-views-model'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useHeadquartersLink } from './use-headquarters-link'
import { MobileHeadquarters } from './MobileHeadquarters'
import { MobileHqPlusComposer } from './MobileHqPlusComposer'
import { MobileHqPlusGround } from './MobileHqPlusGround'
import { MobileHqPlusDrawer } from './MobileHqPlusDrawer'
import type { HqpProjectContext } from './MobileHqPlusProjectParts'
import { MobileHqPlusHeader, type HqpLayout } from './MobileHqPlusHeader'
import { MobileHqPlusLinkSheet } from './MobileHqPlusLinkSheet'
import { MobileHqPlusMap } from './MobileHqPlusMap'
import { MobileHqPlusMapLayers } from './MobileHqPlusMapLayers'
import { MobileHqPlusTree, type HqpTree } from './MobileHqPlusTree'
import { MobileHqPlusPanel } from './MobileHqPlusPanel'
import { useHqpSwipe } from './use-hqp-swipe'
import { useMobileProjectFeed } from './use-mobile-project-feed'
import { useHqPlusPhoneData } from './use-hq-plus-phone-data'
import { useHqPlusPhoneLinks } from './use-hq-plus-phone-links'
import { useHqPlusPhoneMap } from './use-hq-plus-phone-map'

const TICK_MS = 30_000

// Why: the room and screen picked stay while the app runs, as the old HQ kept its workspace.
type ViewState = { room: string | null; layout: HqpLayout; tree: HqpTree }
let remembered: ViewState = { room: null, layout: 'board', tree: 'chats' }

export function MobileHqPlusScreen() {
  const params = useLocalSearchParams<{ hostId?: string | string[]; workId?: string | string[] }>()
  const hostId = firstParam(params.hostId)
  const router = useRouteHandoff()
  const insets = useSafeAreaInsets()
  const { client } = useHostClient(hostId)
  const [now, setNow] = useState(() => Date.now())
  const t = useMobileTranslation()
  useHqpMacPaletteRead(client)
  const initialWorkId = firstParam(params.workId) ?? null
  const [room, setRoom] = useState(remembered.room)
  const { linkWork, recentLink, leaveLink, clearLink } = useHeadquartersLink(initialWorkId)
  const [layout, setLayout] = useState<HqpLayout>(initialWorkId ? 'board' : remembered.layout)
  const [tree, setTree] = useState<HqpTree>(initialWorkId ? 'chats' : remembered.tree)
  const [search, setSearch] = useState<string | null>(null)
  const [drawer, setDrawer] = useState(false)
  const [view, setView] = useState<HqpView | null>(null)
  const [link, setLink] = useState<string | null>(null)
  const [browserUrl, setBrowserUrl] = useState<string | null>(null)
  const [report, setReport] = useState<string | null>(null)
  const [flash, setFlash] = useState<{ id: string; n: number } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [hqPath, setHqPath] = useState<string | null>(null)
  // Why: the project cards show whom we wait for, so the waits on people are read with the feed.
  const onBoard = layout === 'board'
  const workView = layout !== 'map'
  const scope = linkWork && workView ? null : room
  const data = useHqPlusPhoneData(client, workView ? scope : undefined, workView, onBoard)

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    remembered = { room, layout, tree }
  }, [room, layout, tree])
  useEffect(() => {
    if (!client) {
      return
    }
    void runRpcOperation(client, hqPlusSettingsRead)
      .then((reply) => setHqPath(reply.settings.hqPath ?? null))
      .catch(() => {})
  }, [client])
  useEffect(() => {
    if (!notice) {
      return
    }
    const timer = setTimeout(() => setNotice(null), 2400)
    return () => clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    const timer = flash ? setTimeout(() => setFlash(null), 1600) : undefined
    return () => clearTimeout(timer)
  }, [flash])

  const spaces = data.spaces
  // Why: the Board has no fallback of its own; a room the Mac removed would open it empty.
  const roomGone = !!room && spaces.length > 0 && !spaces.some((space) => space.slug === room)
  useEffect(() => {
    if (roomGone) {
      setRoom(null)
    }
  }, [roomGone])
  // Why: a room the Mac removed falls back to All instead of an empty feed.
  const activeRoom = workView
    ? scope
    : room && spaces.some((space) => space.slug === room)
      ? room
      : null
  const roomName =
    spaces.find((space) => space.slug === activeRoom)?.name ??
    (layout === 'headquarters' ? t('headquarters.all', 'All') : 'All')
  const settling = hqpCardSettlingOf(hostId)
  const {
    names,
    feed,
    roomChats,
    weWait,
    projectInput,
    projects,
    column,
    deferred,
    colorByProject
  } = useMobileProjectFeed(data, activeRoom, search, now, settling)
  const openChat = useCallback(
    (chat: HqChatWireItem) => {
      const href = hostId ? hqChatSessionHref(hostId, chat) : null
      if (href) {
        router.push(href)
      } else {
        setNotice('This chat has no pane on the Mac yet; open it there first.')
      }
    },
    [hostId, router]
  )
  const map = useHqPlusPhoneMap({
    shown: layout === 'map',
    client,
    hostId,
    spaces,
    room: activeRoom,
    items: feed.all,
    waits: weWait,
    chats: roomChats,
    push: (href) => router.push(href),
    onNotice: setNotice,
    closing: data.closing
  })
  const toBoard = (): void => {
    clearLink()
    setTree('chats')
    setLayout('board')
  }
  const pickLink = useHqPlusPhoneLinks({ client, hostId, hqPath, onNotice: setNotice })
  const ctx = useMemo<HqpFeedContext>(
    () => ({
      client,
      hqPath,
      chatOf: (sessionId) => hqPlusPhoneChatOf(data.chats, sessionId),
      colorOf: (project) => (project ? (colorByProject.get(project) ?? null) : null),
      openChat,
      openLink: setLink,
      openReport: (path) => {
        setReport(path)
        setView('reports')
      },
      onChanged: data.reload,
      settling,
      spaces
    }),
    [client, hqPath, data.chats, data.reload, colorByProject, openChat, settling, spaces]
  )
  const projectCtx: HqpProjectContext = {
    feed: ctx,
    now,
    roomName: (slug) => {
      const slugRoom = hqPlusPhoneRoomOf(spaces, { project: slug })
      return spaces.find((space) => space.slug === slugRoom)?.name ?? null
    },
    personName: (id) => names.get(id) ?? null,
    chatOf: (key) => data.chats.find((chat) => chat.key === key) ?? null,
    closeChat: map.closeChat,
    workspace: map.workspaceOf
  }
  const pickCard = (id: string): void => {
    const card = feed.all.find((item) => item.id === id)
    // Why: under a work link the list is every room's; the room behind the link may not have the card.
    setRoom(
      hqPlusRoomToShow(
        room,
        card ? { room: card.room, shown: !room || card.room === room } : null,
        spaces
      )
    )
    clearLink()
    setTree('chats')
    // The Map draws no cards; the Board shows the picked one.
    setLayout((at) => (at === 'map' ? 'board' : at))
    setDrawer(false)
    setSearch(null)
    setFlash((previous) => ({ id, n: (previous?.n ?? 0) + 1 }))
  }
  const back = (): void => {
    if (router.canGoBack()) {
      router.back()
    } else if (hostId) {
      router.replace(hostStackHostRoute(hostId))
    }
  }
  const swipe = useHqpSwipe({
    layer: !!view || !!map.project,
    onBack: () => (view ? setView(null) : map.setProject(null)),
    drawer,
    onDrawer: setDrawer
  })

  return (
    <MobileHqPlusGround testID="mobile-hq-plus-screen">
      <View style={styles.screen} {...swipe}>
        <MobileHqPlusHeader
          layout={layout}
          mapChats={map.chats.length}
          onMapChats={() => map.setSheet(true)}
          onYourMove={toBoard}
          onLayout={(next) => {
            if (next === 'headquarters') {
              leaveLink(data.feed?.headquarters, room)
            } else {
              clearLink()
            }
            setLayout(next)
          }}
          spaces={spaces}
          room={activeRoom}
          openByRoom={feed.openByRoom}
          moveCount={projects.counts.move}
          search={search}
          onMenu={() => setDrawer(true)}
          onRoom={(slug) => {
            clearLink()
            setRoom(slug)
          }}
          onNewRoom={() => setNotice('Make a room on the Mac: HQ+ → «+» beside the rooms.')}
          onSearch={setSearch}
          onViews={() => setView('agents')}
        />
        {data.error && !data.feed && layout !== 'headquarters' ? (
          <Text style={styles.error}>{data.error}</Text>
        ) : layout === 'map' ? (
          <MobileHqPlusMap
            rooms={map.rooms}
            all={activeRoom === null}
            now={now}
            colorOf={(slug) => colorByProject.get(slug) ?? null}
            onProject={(slug, picked) => map.setProject({ room: slug, slug: picked })}
          />
        ) : (
          <MobileHqPlusTree
            shown={onBoard}
            tree={tree}
            onTree={setTree}
            client={client}
            hostId={hostId}
            chats={data.chats}
            wire={data.board}
            spaces={spaces}
            room={scope}
            now={now}
            approves={hqPlusInboxPartCounts(column.dock).approve}
            onNavigate={(href) => router.push(href)}
            onLink={setLink}
          >
            <MobileHeadquarters
              key={JSON.stringify([hostId, scope, linkWork, layout])}
              board={layout === 'board'}
              failed={layout === 'headquarters' && !!data.error && !data.feed}
              inboxContext={ctx}
              column={{ ...column, ctx: projectCtx }}
              focusCard={flash?.id}
              client={client}
              hostId={hostId}
              onNavigate={(href) => router.push(href)}
              feed={data.feed}
              room={scope}
              spaces={spaces}
              chats={strictRoomChats(roomChats, spaces, scope)}
              allChats={data.chats}
              wire={data.board}
              wireLoading={data.chatsLoading}
              onNotice={setNotice}
              search={search}
              now={now}
              onSearch={setSearch}
              initialWorkId={linkWork}
              initialRecentWorkId={layout === 'headquarters' ? recentLink : null}
              onLeaveLink={() => leaveLink(data.feed?.headquarters, room)}
              onOpen={openChat}
              onRefresh={data.reload}
              onBoard={toBoard}
            />
          </MobileHqPlusTree>
        )}
        <MobileHqPlusComposer
          overview={layout === 'headquarters'}
          client={client}
          roomName={roomName}
          bottom={insets.bottom}
          onNotice={setNotice}
        />
        <MobileHqPlusDrawer
          open={drawer}
          roomName={roomName}
          waiting={feed.waiting}
          weWait={weWait}
          chats={roomChats}
          now={now}
          viewNotes={{ deferred: deferred.length > 0 ? String(deferred.length) : undefined }}
          onClose={() => setDrawer(false)}
          onPickCard={pickCard}
          onOpenChat={openChat}
          onOpenWait={(wait) => {
            const chat = hqPlusPhoneChatOf(data.chats, wait.agentSessionId ?? null)
            if (chat) {
              openChat(chat)
            } else if (wait.sourceRef?.startsWith('https://')) {
              setDrawer(false)
              setLink(wait.sourceRef)
            } else {
              setNotice(`${wait.who ?? 'Waiting'}: ${wait.title}`)
            }
          }}
          onOpenView={(next) => {
            setDrawer(false)
            setView(next)
          }}
          onWorkspaces={back}
        />
        <MobileHqPlusPanel
          view={view}
          client={client}
          roomName={roomName}
          spaces={{ spaces, active: activeRoom }}
          chats={roomChats}
          deferred={deferred}
          browserUrl={browserUrl}
          report={report}
          now={now}
          ctx={ctx}
          onView={(next) => {
            setReport(null)
            setView(next)
          }}
          onReport={setReport}
          onClose={() => setView(null)}
          onBrowser={(how) => (browserUrl ? pickLink(browserUrl, how) : undefined)}
        />
        <MobileHqPlusMapLayers
          map={map}
          ctx={ctx}
          projectCard={(slug) => hqPlusProjectCardOf(projectInput, slug)}
          projectCtx={projectCtx}
          bottom={insets.bottom}
        />
        <MobileHqPlusLinkSheet
          url={link}
          bottom={insets.bottom}
          onClose={() => setLink(null)}
          onPick={(choice) => {
            const url = link
            setLink(null)
            if (url) {
              setBrowserUrl(url)
              pickLink(url, choice)
            }
          }}
        />
        {notice ? (
          <View pointerEvents="none" style={[styles.toast, { bottom: insets.bottom + 80 }]}>
            <Text style={styles.toastText}>{notice}</Text>
          </View>
        ) : null}
      </View>
      <MobileVoicePromptSheet client={client} showToast={setNotice} />
    </MobileHqPlusGround>
  )
}
