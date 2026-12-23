// Custom build (hq-plus-phone): HQ+ on the phone, as the desktop's HQ+ laid out for one hand — the
// feed in the centre, everything else in a drawer on the left (☰ or a swipe from the edge), views on
// a panel from the right, links in a sheet from the bottom. The same reads and feed rules as the
// desktop. Board approvals require an explicit grant for this phone.
// Custom build (hq-plus-phone-map): Feed | Map — the Map's tiles in the centre instead of the feed, a
// project's screen from the right, the room's open chats in a sheet from the bottom.
// Custom build (hq-project-cards): the feed is one card per project, the desktop's own cards.
import { useLocalSearchParams } from 'expo-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Text, View, type GestureResponderEvent } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import {
  hqPlusProjectCardOf,
  type HqPlusProjectFilter
} from '../../../src/shared/hq-plus-project-cards'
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
import { hqpScreenStyles as styles, useHqpThemeVariables } from './hq-plus-phone-theme'
import { HqpCardSettling, useHqpCardSettling } from './hqp-card-settling'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import type { HqpView } from './mobile-hq-plus-views-model'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useHeadquartersLink } from './MobileHqPlusLayoutSwitch'
import { MobileHeadquarters } from './MobileHeadquarters'
import { MobileHqPlusComposer } from './MobileHqPlusComposer'
import { MobileHqPlusGround } from './MobileHqPlusGround'
import { MobileHqPlusDrawer } from './MobileHqPlusDrawer'
import { MobileHqPlusProjectFeed } from './MobileHqPlusProjectFeed'
import type { HqpProjectContext } from './MobileHqPlusProjectParts'
import { MobileHqPlusHeader, type HqpLayout } from './MobileHqPlusHeader'
import { MobileHqPlusLinkSheet } from './MobileHqPlusLinkSheet'
import { MobileHqPlusMap } from './MobileHqPlusMap'
import { MobileHqPlusMapLayers } from './MobileHqPlusMapLayers'
import { MobileHqPlusPanel } from './MobileHqPlusPanel'
import { useMobileProjectFeed } from './use-mobile-project-feed'
import { useHqPlusPhoneData } from './use-hq-plus-phone-data'
import { useHqPlusPhoneLinks } from './use-hq-plus-phone-links'
import { useHqPlusPhoneMap } from './use-hq-plus-phone-map'

const TICK_MS = 30_000
const EDGE = 24
const SWIPE = 60

// Why: the room and chip picked stay while the app runs, as the old HQ kept its workspace.
type ViewState = { room: string | null; filter: HqPlusProjectFilter; layout: HqpLayout }
let remembered: ViewState = { room: null, filter: 'all', layout: 'board' }

export function MobileHqPlusScreen() {
  const params = useLocalSearchParams<{ hostId?: string | string[]; workId?: string | string[] }>()
  const hostId = firstParam(params.hostId)
  const router = useRouteHandoff()
  const insets = useSafeAreaInsets()
  const { client } = useHostClient(hostId)
  const [now, setNow] = useState(() => Date.now())
  const t = useMobileTranslation()
  useHqpMacPaletteRead(client)
  useHqpThemeVariables()
  const initialWorkId = firstParam(params.workId) ?? null
  const [room, setRoom] = useState(remembered.room)
  const { linkWork, recentLink, leaveLink, clearLink } = useHeadquartersLink(initialWorkId)
  const [filter, setFilter] = useState(remembered.filter)
  const [layout, setLayout] = useState<HqpLayout>(initialWorkId ? 'board' : remembered.layout)
  const [search, setSearch] = useState<string | null>(null)
  const [drawer, setDrawer] = useState(false)
  const [view, setView] = useState<HqpView | null>(null)
  const [link, setLink] = useState<string | null>(null)
  const [browserUrl, setBrowserUrl] = useState<string | null>(null)
  const [report, setReport] = useState<string | null>(null)
  const [flash, setFlash] = useState<{ id: string; n: number } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [hqPath, setHqPath] = useState<string | null>(null)
  const touch = useRef<{ x: number; y: number } | null>(null)
  // Why: the project cards show whom we wait for, so the waits on people are read with the feed.
  const workView = layout === 'headquarters' || layout === 'board'
  const scope = linkWork && workView ? null : room
  const data = useHqPlusPhoneData(client, workView ? scope : undefined, workView)

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    remembered = { room, filter, layout }
  }, [room, filter, layout])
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
    if (!flash) {
      return
    }
    const timer = setTimeout(() => setFlash(null), 1600)
    return () => clearTimeout(timer)
  }, [flash])

  const spaces = data.spaces
  // Why: a room the Mac removed falls back to All instead of an empty feed.
  const activeRoom = workView
    ? scope
    : room && spaces.some((space) => space.slug === room)
      ? room
      : null
  const roomName =
    spaces.find((space) => space.slug === activeRoom)?.name ??
    (layout === 'headquarters' ? t('headquarters.all', 'All') : 'All')
  const {
    names,
    feed,
    roomOfProject,
    roomChats,
    weWait,
    projectInput,
    projects,
    deferred,
    colorByProject
  } = useMobileProjectFeed(data, activeRoom, filter, search, now)
  const openChat = useCallback(
    (chat: HqChatWireItem) => {
      const href = hostId ? hqChatSessionHref(hostId, chat) : null
      if (href) {
        setDrawer(false)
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
    onChanged: data.reload,
    closing: data.closing
  })
  const toFeed = (next: HqPlusProjectFilter): void => {
    setFilter(next)
    clearLink()
    setLayout('feed')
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
      onChanged: data.reload
    }),
    [client, hqPath, data.chats, data.reload, colorByProject, openChat]
  )
  const [settling] = useState(() => new HqpCardSettling())
  useHqpCardSettling(settling)
  const headquartersCtx = useMemo(() => ({ ...ctx, settling }), [ctx, settling])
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
    if (workView) {
      clearLink()
    }
    setDrawer(false)
    setFilter('all')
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
  const onTouchStart = (event: GestureResponderEvent): void => {
    const { pageX, pageY } = event.nativeEvent
    touch.current = { x: pageX, y: pageY }
  }
  const onTouchEnd = (event: GestureResponderEvent): void => {
    const start = touch.current
    touch.current = null
    if (!start) {
      return
    }
    const dx = event.nativeEvent.pageX - start.x
    if (Math.abs(event.nativeEvent.pageY - start.y) > SWIPE) {
      return
    }
    if (view && start.x < EDGE * 2 && dx > SWIPE + 20) {
      setView(null)
    } else if (map.project && start.x < EDGE * 2 && dx > SWIPE + 20) {
      map.setProject(null)
    } else if (!view && !map.project && !drawer && start.x < EDGE && dx > SWIPE) {
      setDrawer(true)
    } else if (drawer && dx < -SWIPE) {
      setDrawer(false)
    }
  }

  return (
    <SafeAreaView style={styles.root} edges={['top']} testID="mobile-hq-plus-screen">
      <MobileHqPlusGround />
      <View style={styles.screen} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        <MobileHqPlusHeader
          layout={layout}
          mapChats={map.chats.length}
          onLayout={(next) => {
            if (next === 'headquarters') {
              leaveLink(data.feed?.headquarters, room)
            } else {
              clearLink()
            }
            setLayout(next)
          }}
          onMapChats={() => map.setSheet(true)}
          spaces={spaces}
          room={activeRoom}
          openByRoom={feed.openByRoom}
          moveCount={projects.counts.move}
          filter={filter}
          counts={projects.counts}
          search={search}
          onMenu={() => setDrawer(true)}
          onRoom={(slug) => {
            clearLink()
            setRoom(slug)
          }}
          onNewRoom={() => setNotice('Make a room on the Mac: HQ+ → «+» beside the rooms.')}
          onSearch={setSearch}
          onViews={() => setView('agents')}
          onFilter={toFeed}
        />
        {data.error && !data.feed && layout !== 'headquarters' ? (
          <Text style={styles.error}>{data.error}</Text>
        ) : workView ? (
          <MobileHeadquarters
            key={JSON.stringify([hostId, scope, linkWork, layout])}
            board={layout === 'board'}
            failed={layout === 'headquarters' && !!data.error && !data.feed}
            inboxContext={layout === 'board' ? ctx : headquartersCtx}
            focusCard={flash?.id}
            client={client}
            hostId={hostId}
            onNavigate={(href) => router.push(href)}
            feed={data.feed}
            room={scope}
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
            onFeed={() => toFeed(filter)}
          />
        ) : layout === 'map' ? (
          <MobileHqPlusMap
            rooms={map.rooms}
            all={activeRoom === null}
            now={now}
            colorOf={(slug) => colorByProject.get(slug) ?? null}
            onProject={(slug, picked) => map.setProject({ room: slug, slug: picked })}
          />
        ) : (
          <MobileHqPlusProjectFeed
            feed={projects}
            filter={filter}
            ctx={projectCtx}
            flash={flash}
            onFilter={setFilter}
            empty={
              data.loading
                ? 'Loading HQ+…'
                : search
                  ? 'Nothing matches.'
                  : 'Nothing here yet today.'
            }
          />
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
          waiting={
            layout === 'headquarters'
              ? feed.waiting.filter((card) => !settling.hidden(card))
              : feed.waiting
          }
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
          room={activeRoom}
          roomName={roomName}
          spaces={{ spaces, active: activeRoom }}
          roomOfProject={roomOfProject}
          chats={roomChats}
          waits={data.pulse?.waitings ?? []}
          names={names}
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
    </SafeAreaView>
  )
}
