/* eslint-disable max-lines -- Existing HQ shell owns the panel and native composer state. */
// Custom build (hq-plus-ui): HQ+ — the day's conversation with HQ in the middle (decisions as cards that
// stay in place), what waits on the owner and the live chats on the left, Граф / Река / Сессия / a report
// on the right, rooms above and Orca's composer below. Every button goes through the paths agents use.
import type { IncomingCard } from './incoming-review'
import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import { toast } from 'sonner'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { useCallback, useEffect, useMemo, useRef, useState, useLayoutEffect } from 'react'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { isRepoOnCatalogHost } from '../../../../../shared/execution-host/execution-host'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  HQ_PLUS_ANY_ROOM,
  hqPlusDayStart,
  hqPlusNotNowKey,
  type HqPlusCard,
  type HqPlusLogItem
} from '../../../../../shared/hq-plus-log'
import { hqPlusFeedRows, hqPlusFoldFeed } from '../../../../../shared/hq-plus-conversations'
import { hqPlusSettleKey, hqPlusWithSettled } from '../../../../../shared/hq-plus-settled'
import {
  hqPlusFoldChats,
  hqPlusLiftActiveChats,
  hqPlusWithLiveChats
} from '../../../../../shared/hq-plus-fold'
import {
  hqPlusInRoom,
  hqPlusMatchesSearch,
  type HqPlusFeedFilter
} from '../../../../../shared/hq-plus-feed-filter'
import {
  hqPlusProjectCardOf,
  hqPlusProjectFeed,
  type HqPlusProjectFilter,
  type HqPlusProjectInput
} from '../../../../../shared/hq-plus-project-cards'
import {
  hqPlusProjectChatLine,
  type HqPlusProjectChatInput
} from '../../../../../shared/hq-plus-project-lines'
import type { HqPlusMapChatState } from '../../../../../shared/hq-plus-map'
import { hqPlusNeedsOwner, type HqPlusBadge } from '../../../../../shared/hq-plus-kinds'
import {
  hqPlusGraph,
  hqPlusGraphMembers,
  hqPlusLanes,
  type HqPlusLane,
  type HqPlusWait
} from '../../../../../shared/hq-plus-river-graph'
import type { HqLiveSession } from '../../../../../shared/hq-sessions'
import { hqChatOfKey, type HqChatItem } from '../hq/hq-chat-list'
import { useNow } from '@/lib/window-activity/use-now'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { translate } from '@/i18n/i18n'
import type { HqSpacesView } from '../hq/use-hq-spaces'
import { useHqProjectPages } from '../hq/use-hq-project-pages'
import { findHqWorktreeId } from '../hq/hq-today-actions'
import { HqCommandBox } from '../hq/HqCommandBox'
import {
  acknowledgeHqChat,
  acknowledgeHqChats,
  setHqProjectKept,
  setShownHqChat
} from '../hq/hq-chat-actions'
import { useHqPeople } from '../hq/HqPeopleTab'
import { HqPlusPeople } from './HqPlusPeople'
import { HqNotesTab } from '../hq/HqNotesTab'
import { rememberedHqChat, rememberedHqChatByAsk } from '../hq/hq-chat-open'
import { clampSidebarResizeWidth, useSidebarResize } from '@/hooks/useSidebarResize'
import { useHqChatList, useHqProjectColor } from '../hq/use-hq-chat-list'
import { isHqBoardRequest, onHqTabRequested, takeRequestedHqTab } from '../hq/hq-view'
import { onHqReportRequested, takeRequestedHqReport } from '../hq/hq-report-target'
import { PulseBellButton } from '../pulse-bell/PulseBellButton'
import { openHqRouteChat } from '../pulse-bell/hq-route-send'
import { hqChatPicked } from '../hq/hq-chat-ask'
import { openExactBoardChat, openHqChatOrLeadLive } from '../hq/hq-open-chat-or-lead-live'
import { hqPlusPickChat } from './hq-plus-chat-pick'
import { hqApproveCardDraft } from '../hq/hq-open-chat-or-lead'
import { hqPlusThreadKey, type HqPlusLogContext } from './HqPlusLog'
import { hqPlusTileFamilies, hqPlusTileOf } from '../../../../../shared/hq-plus-tile'
import { HqPlusProjectChips, HqPlusProjectFeed } from './HqPlusProjectFeed'
import { HqPlusBoardColumn } from './HqPlusBoardDock'
import type { HqPlusProjectCardContext } from './HqPlusProjectParts'
import { useHqPlusDraftChats, useHqPlusSessionDrafts } from './use-hq-plus-drafts'
import { HqPlusSide, type HqPlusTile } from './HqPlusSide'
import { HqPlusNewChat, useHqPlusNewChatTargets } from './HqPlusNewChat'
import { HqPlusHqChatButton } from './HqPlusHqChatButton'
import { HqPlusActivityLog } from './HqPlusActivityLog'
import type { HqPlusOtherWait, HqPlusQueueActions } from './HqPlusSideQueues'
import { HqPlusTicker } from './HqPlusTicker'
import type { HqPlusChatCloser } from './HqPlusCloseChat'
import { HqPlusChatStarting } from './HqPlusChatStarting'
import { HqPlusChatBar, HqPlusChatSession } from './HqPlusChatSession'
import {
  getHqChatHistory,
  hqChatHistoryCanGo,
  hqChatHistoryCurrent,
  hqChatHistoryGo,
  hqChatHistoryVisit,
  setHqChatHistory,
  useHqChatHistory
} from './hq-plus-chat-history'
import { canFinishHqPlusCard, finishHqPlusCard } from './hq-plus-actions'
import { HQ_PLUS_PANEL, readHqPlusPanelWidth, saveHqPlusPanelWidth } from './hq-plus-panel-widths'
import { HqPlusRiver } from './HqPlusRiver'
import { HqPlusGraph } from './HqPlusGraph'
import { HqPlusSession, type HqPlusPick } from './HqPlusSession'
import { HqPlusAgents } from './HqPlusAgents'
import { HqPlusRooms } from './HqPlusRooms'
import { LinkActionPopover } from '@/components/link-actions/LinkActionPopover'
import {
  closeLinkActionRequest,
  type LinkActionRequest
} from '@/components/link-actions/link-action-request'
import { hqPlusLinkClick, type HqPlusLinkClick } from './hq-plus-link-open'
import { readHqWaitingReplyRef } from '../../../../../shared/hq-waiting-reply-bell'
import { HqPlusTakePanel } from './HqPlusTakePanel'
import { HqPlusOgeChats } from './HqPlusOgeHint'
import { HqPlusRouter, HqPlusRouterRow } from './HqPlusRouter'
import { useHqRouterSide } from './HqPlusRouterMode'
import { hqPlusHasRouterPage, hqPlusSideRows } from './hq-plus-router'
import {
  HQ_PLUS_VIEW_TABS,
  flushHqPlusViewState,
  readHqPlusViewState,
  saveHqPlusViewState,
  type HqPlusViewTab
} from './hq-plus-view-state'
import { HqPlusReportView } from './HqPlusReportView'
import { HqPlusCenterFile } from './HqPlusCenterFile'
import { HqPlusBrain, type HqPlusBrainActions } from './HqPlusBrain'
import { registerHqPlusBrain } from './hq-plus-brain-open'
import { hqBrainFileTarget } from './hq-plus-brain-view'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { HqPlusCenterBrowser, openHqPlusBrowserPage } from './HqPlusCenterBrowser'
import { registerHqPlusCenterFile } from './hq-plus-center-file'
import { hqPlusCall, type HqPlusData } from './use-hq-plus-data'
import { putOffHqPlusCard, readHqPlusNotNow } from './hq-plus-not-now'
import {
  dismissHqPlusChatCard,
  undismissHqPlusChatCard,
  hqPlusChatCardShown,
  readHqPlusDismissed
} from './hq-plus-dismissed'
import { HqPlusThreadComposer } from './HqPlusThreadComposer'
import { HqPlusFeedSearch } from './HqPlusFeedSearch'
import { useHqPlusNewMarks } from './use-hq-plus-new-marks'
import { useHqPlusFeedKeys } from './use-hq-plus-feed-keys'
import { readHqPlusProjectFilter, saveHqPlusProjectFilter } from './HqPlusFeedBar'
import { closeHqPlusChat, useHqPlusOpenChats } from './hq-plus-close-chat'
import {
  markHqCardSettling,
  pruneHqCardSettling,
  useHqCardSettling,
  watchHqCards
} from './hq-card-settling'
import {
  hqPlusChatIsIdle,
  hqPlusChatOfSession,
  hqPlusLiveChats,
  hqPlusProjectChats,
  hqPlusTerminalTabMates
} from './hq-plus-chats'
import { hqPlusLayout, setHqPlusLayout, type HqPlusLayout } from './hq-plus-layout'
import { HqPlusMapLayout } from './HqPlusMapLayout'
import { saveHqPlusMapView } from './hq-plus-map-view'
import { HqPlusLayoutSwitch } from './HqPlusLayoutSwitch'
import { hqPlusBoardProjects } from './hq-plus-board-projects'
import { HqPlusBoardLaunch } from './HqPlusBoardLaunch'
import { HqPlusNewChatMenu } from './HqPlusNewChatMenu'
import { HqPlusWork, type HqPlusWorkActions } from './HqPlusWork'
import { HqPlusMetro } from './HqPlusMetro'
import {
  hqPlusActivePlans,
  hqPlusBoardReaders,
  hqPlusLeadPlans,
  hqPlusRoleOf,
  hqPlusWaitsOnThem,
  hqPlusWorkModelOf
} from './hq-plus-board-model'
import { hqPlusRoomOfProject, hqPlusRoomOfRepo } from './hq-plus-board-rooms'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { useHqPlusRootClass } from './hq-plus-theme'
import { OrcaPlusThemeMenu } from '../theme/OrcaPlusThemeMenu'
import { HqPlusTopBar } from '../../../../../shared/hq-plus-views/HqPlusTopBar'
import '../../../../../shared/hq-plus-views/hq-plus.css'
import './hq-plus-map.css'
import '../../../../../shared/hq-plus-views/hq-plus-work.css'
import './hq-plus-metro.css'
import '../../../../../shared/hq-plus-views/hq-plus-board.css'
import '../../../../../shared/hq-plus-views/hq-plus-paper.css'
import '../../../../../shared/hq-plus-views/hq-plus-palette.css'
import '../../../../../shared/hq-plus-views/hq-plus-calm.css'
import './hq-plus-graphite-light.css'
import { HqBackgroundPauseBadge } from '../hq/HqBackgroundPauseBadge'

/** Custom build (hq-plus-map): the Map layout's «Card» tab — what is picked on the map. */
type HqPlusPanelCard = { label: string; active: boolean; body: React.ReactNode; onPick: () => void }

const TICK_MS = 30_000
/** Custom build (hq-project-cards): the chat list's groups as a project card's chat states. */
const CHAT_STATE: Record<string, HqPlusMapChatState> = {
  needs: 'asks',
  working: 'working',
  done: 'done',
  quiet: 'quiet'
}
/** The keys' chips (All, Your move, Chats, Inbox) as the project feed's. */
const KEY_FILTER: Record<HqPlusFeedFilter, HqPlusProjectFilter> = {
  all: 'all',
  move: 'move',
  waits: 'wait',
  chats: 'chats',
  inbox: 'fyi'
}
const NO_IDS: string[] = []
const FLASH_MS = 1800
const TABS = HQ_PLUS_VIEW_TABS
type Tab = HqPlusViewTab
/** The panel's page for what the bell or a push asks HQ to open; the rest is on the Board itself. */
const PAGE_OF_REQUEST: Partial<Record<string, Tab>> = {
  reports: 'report',
  waiting: 'notes',
  agents: 'agents'
}

const TAB_LABEL: Record<Tab, [string, string]> = {
  graph: ['auto.hqPlus.tab.graph', 'Graph'],
  river: ['auto.hqPlus.tab.river', 'River'],
  session: ['auto.hqPlus.tab.session', 'Session'],
  report: ['auto.hqPlus.tab.reports', 'Reports'],
  agents: ['auto.hqPlus.tab.agents', 'Agents'],
  people: ['auto.hqPlus.tab.people', 'People'],
  notes: ['auto.hqPlus.tab.notes', 'Notes'],
  browser: ['auto.hqPlus.tab.browser', 'Browser']
}

export function HqPlusScreen({
  layout,
  spaces,
  data
}: {
  layout: Exclude<HqPlusLayout, 'headquarters'>
  spaces: HqSpacesView
  data: HqPlusData
}): React.JSX.Element {
  const pages = useHqProjectPages()
  const now = useNow(TICK_MS)
  const hqPath = useAppStoreKey('settings', (settings) => settings?.hqPath ?? null)
  const hqWorktreeId = useAppStoreFields(['settings', 'repos', 'worktreesByRepo'], (state) =>
    findHqWorktreeId(state.settings?.hqPath, state.repos, state.worktreesByRepo)
  )
  // Custom build (hq-plus-ui-v5): the screen comes back as the owner left it.
  // Custom build (paper-theme): dark HUD or Paper, as Orca's theme.
  const rootClass = useHqPlusRootClass()
  const [view] = useState(readHqPlusViewState)
  // Custom build (hq-plus-ui-v2): what the bell, a push or a new chat asked for before HQ+ opened.
  const [requestedTab] = useState(() => {
    const requested = takeRequestedHqTab()
    if (
      layout === 'map' &&
      requested &&
      (PAGE_OF_REQUEST[requested] || (requested === 'chats' && rememberedHqChat()))
    ) {
      // Why before the Map reads it: a folded panel would hide the page asked for.
      saveHqPlusMapView({ dockFolded: false })
    }
    return requested
  })
  // Why: a thread on view, a widened panel or a full-window browser hides the Board's blocks.
  const forBoard = isHqBoardRequest(requestedTab)
  const requestedPage = PAGE_OF_REQUEST[requestedTab ?? ''] ?? null
  const [scope, setScope] = useState<string | null>(forBoard ? null : view.scope)
  // Custom build (hq-project-cards): which sections the project cards show, remembered per viewer.
  const [feedFilter, setFeedFilter] = useState<HqPlusProjectFilter>(readHqPlusProjectFilter)
  const changeFeedFilter = (filter: HqPlusProjectFilter): void => {
    setFeedFilter(filter)
    saveHqPlusProjectFilter(filter)
  }
  // Custom build (hq-plus-ui-v4): unfolded cards and the card the keys act on live here, so keys and
  // clicks fold the same cards; ⌘F's words and where it stands.
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set(view.expanded))
  const setExpanded = useCallback((id: string, open: boolean) => {
    setExpandedIds((current) => {
      if (current.has(id) === open) {
        return current
      }
      const next = new Set(current)
      if (open) {
        next.add(id)
      } else {
        next.delete(id)
      }
      return next
    })
  }, [])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [search, setSearch] = useState<{ open: boolean; query: string; at: number }>({
    open: false,
    query: '',
    at: -1
  })
  const searchRef = useRef<HTMLInputElement>(null)
  const [pick, setPick] = useState<HqPlusPick | null>(view.pick)
  // Custom build (hq-plus-ui-v2): a chat started from HQ opens straight in «Session».
  const [requestedChat] = useState<string | null>(() =>
    requestedTab === 'chats' ? rememberedHqChat() : null
  )
  // Custom build (B4 fix): a report asked for by the bell or a push opens in the Reports tab.
  const [requestedReport] = useState<string | null>(() => takeRequestedHqReport())
  // Why: Browser opens in the center now; a panel left on it comes back on the chat.
  const [tab, setTab] = useState<Tab>(
    requestedReport
      ? 'report'
      : (requestedPage ?? (requestedChat || view.tab === 'browser' ? 'session' : view.tab))
  )
  const [wide, setWide] = useState(view.wide && !forBoard)
  // Custom build (hq-plus-ui-v3): the open chat folded to a bar under Graph / River, until «Expand».
  const [chatFolded, setChatFolded] = useState(
    requestedChat ? false : requestedPage !== null || view.chatFolded
  )
  const [take, setTake] = useState<PulseInboxItem | null>(null)
  // Custom build (hq-router T4): «👾 Router» open on the right, from its pinned row in the tree.
  const [routerOpen, setRouterOpen] = useState(false)
  // Custom build (hq-plus-map): the Map layout's panel shows the picked card rather than a tab.
  const [panelCard, setPanelCard] = useState(!requestedChat && !requestedPage && !requestedReport)
  // Custom build (hq-closed-loop): «Open» on the chat already open on the right lights it up briefly.
  const [chatFlash, setChatFlash] = useState(false)
  const chatFlashTimer = useRef<number | null>(null)
  // Custom build (hq-plus-ui-v3): where a project picked in the River or Graph came from, for «← Back».
  const [pickedFrom, setPickedFrom] = useState<'river' | 'graph' | null>(view.pickedFrom)
  const [leftWidth, setLeftWidth] = useState(() => readHqPlusPanelWidth('left'))
  const [boardLeftWidth, setBoardLeftWidth] = useState(() => readHqPlusPanelWidth('boardLeft'))
  const [rightWidth, setRightWidth] = useState(() => readHqPlusPanelWidth('right'))
  const [reportPath, setReportPath] = useState<string | null>(requestedReport ?? view.reportPath)
  // Custom build (hq-plus-links): where a clicked link should open — the popover chat links show.
  const [linkRequest, setLinkRequest] = useState<LinkActionRequest | null>(null)
  // Custom build (hq-plus-center-file): a file opened from HQ+ shows in the center over the feed.
  const [centerFile, setCenterFile] = useState(false)
  // Custom build (hq-plus-brain): the «Brain» screen over the feed — the queries walked, newest last.
  const [brainStack, setBrainStack] = useState<string[] | null>(null)
  const [brainFocus, setBrainFocus] = useState(0)
  useEffect(
    () =>
      registerHqPlusCenterFile(() => {
        setBrainStack(null)
        setCenterFile(true)
      }),
    []
  )
  // Custom build (hq-plus-center-browser): Orca's own browser over the feed, and whether it has the window.
  const [centerBrowser, setCenterBrowser] = useState(false)
  const [browserFull, setBrowserFull] = useState(false)
  /** Shows Orca's browser in the center, on `url` when given; false when this workspace cannot browse. */
  // Why: the HQ folder's workspace holds the browser tab; without it, the workspace open in Orca does.
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const browserWorktreeId = hqWorktreeId ?? activeWorktreeId
  const showBrowser = (url: string | null): boolean => {
    if (!browserWorktreeId || !openHqPlusBrowserPage(browserWorktreeId, url)) {
      return false
    }
    setCenterFile(false)
    setBrainStack(null)
    setCenterBrowser(true)
    return true
  }
  /** Brain on `query`: a new one is walked to, the same one stays; empty opens it on the search box. */
  const openBrain = (query: string): void => {
    setCenterFile(false)
    setCenterBrowser(false)
    setBrowserFull(false)
    if (!query) {
      setBrainFocus((count) => count + 1)
    }
    setBrainStack((stack) => {
      const current = stack?.at(-1)
      if (!stack) {
        return [query]
      }
      if (!query || query === current) {
        return stack
      }
      return current === '' ? [...stack.slice(0, -1), query] : [...stack, query]
    })
  }
  const backFromBrain = (): void =>
    setBrainStack((stack) => (stack && stack.length > 1 ? stack.slice(0, -1) : null))
  // eslint-disable-next-line react-hooks/exhaustive-deps -- openBrain only calls state setters
  useEffect(() => registerHqPlusBrain(openBrain), [])
  const closeBrowser = (): void => {
    setCenterBrowser(false)
    setBrowserFull(false)
  }
  // Custom build (hq-plus-ui): the chat open on the right — picked on the left, «Open» in the log, or a
  // chat started from HQ (the sidebar's new chat asks HQ to show it, as the classic HQ does).
  const chatItems = useHqPlusOpenChats(useHqChatList().items)
  const [chatKey, setChatKey] = useState<string | null>(() => {
    if (requestedChat || !spaces.active || !view.chatKey) {
      return requestedChat ?? view.chatKey
    }
    const saved = chatItems.find((item) => item.key === view.chatKey)
    return saved && spaces.shows({ repoId: saved.repoId, project: saved.projectName })
      ? view.chatKey
      : null
  })
  // Custom build (hq-closed-loop): People — the left block, the right tab and the graph's members.
  const peopleState = useHqPeople()
  const [personKey, setPersonKey] = useState<string | null>(null)
  useEffect(() => {
    saveHqPlusViewState({
      scope,
      tab,
      wide,
      chatFolded,
      pickedFrom,
      pick,
      reportPath,
      chatKey,
      expanded: [...expandedIds]
    })
  }, [scope, tab, wide, chatFolded, pickedFrom, pick, reportPath, chatKey, expandedIds])
  useEffect(() => {
    window.addEventListener('pagehide', flushHqPlusViewState)
    return () => {
      window.removeEventListener('pagehide', flushHqPlusViewState)
      flushHqPlusViewState()
    }
  }, [])
  const colorFor = useHqProjectColor()
  const [flashId, setFlashId] = useState<string | null>(null)

  const room = spaces.active?.slug ?? null
  const spaceBySlug = useMemo(
    () => new Map(spaces.spaces.map((space) => [space.slug, space])),
    [spaces.spaces]
  )
  const spaceSlugs = useMemo(
    () => new Set(spaces.spaces.map((space) => space.slug)),
    [spaces.spaces]
  )
  const roomOfProject = useMemo(
    () => hqPlusRoomOfProject(spaces.spaces, data.stats?.activity ?? []),
    [spaces.spaces, data.stats]
  )
  const roomColor = (slug: string): string | null => spaceBySlug.get(slug)?.color ?? null

  const dayStart = hqPlusDayStart(now)
  const [, setNotNowVersion] = useState(0)
  // Why: put-off cards are read back on every render; bumping the version makes one happen.
  const notNowIds = [...readHqPlusNotNow(now)].sort().join('\n')
  const notNow = useMemo(() => new Set(notNowIds ? notNowIds.split('\n') : []), [notNowIds])
  const rightChat =
    tab === 'session' && !chatFolded ? chatItems.find((c) => c.key === chatKey) : null
  const shownSessionId = rightChat?.kind === 'chat' ? rightChat.tab.entityId : null
  // Why: a chat's question is a line under its project's «Your move», as on the Map and the phone.
  // Custom build (hq-plus-instant): built once per read, not again on every put-off or chat switch.
  const feedRows = useMemo(
    () => (data.feed ? hqPlusFeedRows(data.feed, dayStart, { chatQuestions: 'card' }) : []),
    [data.feed, dayStart]
  )
  // Custom build (hq-plus-instant, owner 13.11): cards the owner just settled, shown settled at once;
  // a read that has them closed (or gone), a failure or a minute takes each off. Codex 14.11: held by
  // the row's own id, a card folded into a conversation as well as one on its own.
  const { settling, errors: settleErrors } = useHqCardSettling()
  useEffect(() => watchHqCards(), [])
  const routerManual = useHqRouterSide() === 'manual'
  const onRouterPage = hqPlusHasRouterPage(layout, isWebClientLocation())
  const feedRead = data.feed !== null && data.feed !== undefined
  useEffect(() => {
    // Why only after a read: an empty screen on its way up closes nothing.
    if (feedRead) {
      pruneHqCardSettling(
        new Set(
          feedRows.flatMap((item) =>
            item.kind === 'card' && item.open ? [hqPlusSettleKey(item)] : []
          )
        )
      )
    }
  }, [feedRead, feedRows])
  // Why: settled before the fold, so a conversation drops the part and closes with its last one.
  const feedLog = useMemo(() => {
    if (!data.feed) {
      return []
    }
    const rows = hqPlusWithSettled(feedRows, settling)
    return hqPlusFoldFeed(
      data.feed,
      onRouterPage ? hqPlusSideRows(rows, routerManual) : rows,
      dayStart
    )
  }, [data.feed, feedRows, settling, dayStart, routerManual, onRouterPage])
  const all = useMemo(
    () =>
      feedLog.map((item): HqPlusLogItem => {
        // Why: a bell item knows its project, not its room; HQ's rooms place it.
        const placed =
          item.room === HQ_PLUS_ANY_ROOM && item.project && roomOfProject.has(item.project)
            ? { ...item, room: roomOfProject.get(item.project) ?? item.room }
            : item
        if (placed.kind !== 'card' || !placed.open) {
          return placed
        }
        // Custom build (hq-closed-loop): the chat open on the right asks there, not twice.
        if (placed.type === 'move' && placed.sessionId && placed.sessionId === shownSessionId) {
          const { id, at, room, project, address, sessionId, title, body, entry } = placed
          return {
            kind: 'line',
            id,
            at,
            room,
            project,
            address,
            sessionId,
            tone: 'agent',
            title,
            body,
            journalKind: entry?.kind ?? null
          }
        }
        return !isIncomingReview(placed.inbox) && notNow.has(hqPlusNotNowKey(placed))
          ? { ...placed, open: false, done: { by: 'status' as const, status: 'not-now' } }
          : placed
      }),
    [feedLog, roomOfProject, notNow, shownSessionId]
  )
  // Why: what has no room (HQ's own rows, a bell item of an unknown project) shows in All only — a
  // held Approve excepted.
  const roomItems = useMemo(
    () =>
      all.filter(
        (item) =>
          hqPlusInRoom(item, room) ||
          (item.kind === 'card' && item.room === HQ_PLUS_ANY_ROOM && isIncomingReview(item.inbox))
      ),
    [all, room]
  )
  // Why: what HQ+ has on screen is seen; the quiet count on its tab is for what came while away.
  useEffect(() => {
    const unreadIds = new Map(
      (data.feed?.inbox ?? []).flatMap((item) =>
        item.readAt === null ? [[item.id, item.refId] as const] : []
      )
    )
    // Why: a short finished turn is a line whose id is its bell item's.
    const unread = roomItems.flatMap((item) => {
      // Custom build (hq-ledger-feed): a conversation shows every card folded into it.
      const ids =
        item.kind === 'card'
          ? [item.inbox?.id, ...(item.conversation?.parts ?? []).map((part) => part.inbox?.id)]
          : [item.id.replace(/^inbox:/, '')]
      return ids.filter((id): id is string => Boolean(id && unreadIds.has(id)))
    })
    if (unread.length > 0 && !isWebClientLocation()) {
      void window.api.pulseBell.markRead(
        unread,
        unread.map((id) => unreadIds.get(id) ?? null)
      )
    }
  }, [roomItems, data.feed])
  // Custom build (hq-plus-ui-v3): a chat just started has its card at once, from the live chat list.
  const liveChats = useMemo(
    () =>
      hqPlusLiveChats(
        chatItems,
        dayStart,
        (project) => roomOfProject.get(project) ?? HQ_PLUS_ANY_ROOM
      ).filter((chat) => (!room || chat.room === room) && (!scope || chat.sessionId === scope)),
    [chatItems, dayStart, roomOfProject, room, scope]
  )
  const [dismissVersion, setDismissVersion] = useState(0)
  const shown = useMemo(() => {
    const dismissed = readHqPlusDismissed()
    return hqPlusLiftActiveChats(
      hqPlusFoldChats(
        hqPlusWithLiveChats(
          scope ? roomItems.filter((item) => hqPlusThreadKey(item) === scope) : roomItems,
          liveChats
        )
      ),
      liveChats
    ).filter(
      (item) =>
        item.kind !== 'line' ||
        item.tone !== 'agent' ||
        hqPlusChatCardShown(dismissed, item.sessionId ?? item.address, item.at)
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomItems, scope, liveChats, dismissVersion])
  const names = useMemo(
    () => new Map(data.people.map((person) => [person.id, person.name])),
    [data.people]
  )
  const newMarks = useHqPlusNewMarks(all, Boolean(data.feed))
  const openByRoom = useMemo(() => {
    const counts = new Map<string, number>()
    for (const card of all.filter((item): item is HqPlusCard => hqPlusNeedsOwner(item))) {
      counts.set(card.room, (counts.get(card.room) ?? 0) + 1)
    }
    return counts
  }, [all])

  const roomOfRepo = useMemo(
    () =>
      hqPlusRoomOfRepo(pages.status === 'ready' ? pages.pages : [], spaces.spaces, roomOfProject),
    [pages, roomOfProject, spaces.spaces]
  )
  const keptProjectIds =
    useAppStoreKey('settings', (settings) => settings?.hqKeptProjectIds) ?? NO_IDS
  const markedChatKeys =
    useAppStoreKey('settings', (settings) => settings?.hqMarkedChatKeys) ?? NO_IDS
  // Custom build (hq-stable-chat-order): the sidebar's project order, which only the owner changes.
  const sidebarRepos = useAppStoreKey('repos')
  const repoOrder = useMemo(() => sidebarRepos.map((repo) => repo.id), [sidebarRepos])
  // Custom build (hq-plus-chats-by-project): the left column lists chats by project, as the classic HQ.
  const sideChats = useMemo(
    () =>
      hqPlusProjectChats(
        chatItems.filter((item) => !room || (roomOfRepo.get(item.repoId) ?? room) === room),
        keptProjectIds,
        markedChatKeys,
        repoOrder
      ),
    [chatItems, room, roomOfRepo, keptProjectIds, markedChatKeys, repoOrder]
  )
  // Custom build (hq-plus-drafts): chats the owner left unsent on purpose, at the top of the column.
  const roomChats = useMemo(
    () => chatItems.filter((item) => !room || (roomOfRepo.get(item.repoId) ?? room) === room),
    [chatItems, room, roomOfRepo]
  )
  // Why (Codex 03.12): drafts of every chat, so a Lead's worker from another room keeps its «draft» on the
  // board; the column lists only the room's.
  const allDraftChats = useHqPlusDraftChats(chatItems)
  const draftChats = useMemo(() => {
    const keys = new Set(roomChats.map((item) => item.key))
    return allDraftChats.filter((draft) => keys.has(draft.item.key))
  }, [allDraftChats, roomChats])
  // Custom build (hq-plus-draft-status, owner 01.12): Work marks a chat holding unsent words «draft».
  const draftOfKey = useMemo(
    () => new Map(allDraftChats.map((draft) => [draft.item.key, draft.text])),
    [allDraftChats]
  )
  const sessionDrafts = useHqPlusSessionDrafts()
  const waits = useMemo<HqPlusWait[]>(
    () =>
      data.waits
        .filter((wait) => !room || (wait.project && roomOfProject.get(wait.project) === room))
        .map((wait) => ({
          personId: wait.personId,
          personName: wait.personId ? (names.get(wait.personId) ?? null) : null,
          project: wait.project,
          title: wait.title,
          createdAt: wait.createdAt,
          direction: wait.direction
        })),
    [data.waits, room, roomOfProject, names]
  )
  // Custom build (hq-plus-cards): an answered waiting's text lives on its card; the row only leads there.
  const answerOfWaiting = useMemo(() => {
    const cards = new Map<string, HqPlusCard>()
    for (const item of all) {
      const waitingId =
        item.kind === 'card' && item.type === 'reply' && item.open
          ? readHqWaitingReplyRef(item.inbox?.refId ?? null)?.waitingId
          : undefined
      if (waitingId && item.kind === 'card') {
        cards.set(waitingId, item)
      }
    }
    return cards
  }, [all])
  // Why (Codex 03.12): every room's, so a board row of a Lead's worker from another room shows whom it
  // waits on; the rest of the screen reads the room's below.
  const allWaitsOnThem = useMemo<HqPlusOtherWait[]>(
    () =>
      hqPlusWaitsOnThem(data.waits, names).map((wait) => ({
        ...wait,
        answer: answerOfWaiting.get(wait.id) ?? null
      })),
    [data.waits, names, answerOfWaiting]
  )
  const waitsOnThem = useMemo(
    () =>
      allWaitsOnThem.filter(
        (wait) => !room || (!!wait.project && roomOfProject.get(wait.project) === room)
      ),
    [allWaitsOnThem, room, roomOfProject]
  )
  const slugOfRepo = useMemo(
    () =>
      new Map(pages.status === 'ready' ? pages.pages.map((page) => [page.repoId, page.slug]) : []),
    [pages]
  )
  const repoOfSlug = useMemo(
    () =>
      new Map(pages.status === 'ready' ? pages.pages.map((page) => [page.slug, page.repoId]) : []),
    [pages]
  )
  // Custom build (hq-plus-work-view): one tile per project everywhere; a family's shared first word
  // (every project of one company) is read off the projects themselves.
  const repoNames = useAppStoreKey('repos')
  const tileFamilies = useMemo(
    () =>
      hqPlusTileFamilies([
        ...(pages.status === 'ready' ? pages.pages.map((page) => page.slug) : []),
        ...repoNames.map((repo) => repo.displayName)
      ]),
    [pages, repoNames]
  )
  // Custom build (hq-project-cards): what the project cards are built from — the room's rows as the feed
  // shows them, its waits on people, its open chats and today's journal rows; one model for the feed
  // and the Map's panel (and the phone's, from the same src/shared).
  const projectInput = useMemo<HqPlusProjectInput>(() => {
    // Why: a thread picked from a card narrows every part of the cards to that thread.
    const inScope = (ref: { address?: string | null; sessionId: string | null }): boolean =>
      !scope || ref.address === scope || ref.sessionId === scope
    // Why: a thread picked by its address keeps the chats whose turns the scoped rows hold.
    const scopedSessions = new Set(
      shown.flatMap((item) => (item.sessionId ? [item.sessionId] : []))
    )
    return {
      items: shown,
      waits: waitsOnThem.filter(inScope).map((wait) => ({
        id: wait.id,
        personName: wait.who,
        project: wait.project,
        title: wait.title,
        at: wait.at,
        answerId: wait.answer?.id ?? null
      })),
      chats: roomChats.flatMap((item): HqPlusProjectChatInput[] => {
        const sessionId = item.kind === 'chat' ? item.tab.entityId : null
        return inScope({ sessionId }) || (sessionId !== null && scopedSessions.has(sessionId))
          ? [
              {
                key: item.key,
                project: slugOfRepo.get(item.repoId) ?? item.projectName,
                // Why: a chat opened a moment ago has no turn yet; it is starting, not done (hq-card-v2).
                state:
                  item.group === 'quiet' && !hqPlusChatIsIdle(item, now)
                    ? 'working'
                    : (CHAT_STATE[item.group] ?? 'quiet'),
                sessionId,
                title:
                  (item.kind === 'chat' ? item.tab.label : item.worktreeName) || item.projectName,
                at: item.sortAt
              }
            ]
          : []
      }),
      entries: (data.feed?.entries ?? []).filter((entry) => {
        const placed = spaceSlugs.has(entry.workspace)
          ? entry.workspace
          : entry.project
            ? (roomOfProject.get(entry.project) ?? null)
            : null
        return (!room || placed === room) && inScope(entry)
      }),
      since: dayStart
    }
  }, [
    shown,
    scope,
    waitsOnThem,
    roomChats,
    slugOfRepo,
    data.feed,
    spaceSlugs,
    roomOfProject,
    room,
    dayStart,
    now
  ])
  // Custom build (U3): the dock under the Board's feed window is built with the «All» filter, so it keeps
  // every Approve and question whatever chip the feed wears.
  const dockFeed = useMemo(
    () =>
      layout === 'board'
        ? hqPlusProjectFeed({ ...projectInput, filter: 'all', search: null })
        : null,
    [layout, projectInput]
  )
  const incoming = useMemo(() => (hqPath ? new Map<string, IncomingCard>() : undefined), [hqPath])
  const [reviewIndex, setReviewIndex] = useState<ReadonlyMap<string, string>>(() => new Map())
  const indexIncoming = useCallback((id: string, words: string) => {
    const text = words.toLocaleLowerCase()
    setReviewIndex((prev) => (prev.get(id) === text ? prev : new Map(prev).set(id, text)))
  }, [])
  useEffect(() => {
    if (!incoming || !data.feed?.inbox) {
      return
    }
    const current = new Set(data.feed.inbox.filter(isIncomingReview).map((item) => item.id))
    for (const [id, card] of incoming) {
      const view = card.current()
      if (!current.has(id) && !view.busy && (view.outcome || !Object.keys(view.edits).length)) {
        incoming.delete(id)
      }
    }
    setReviewIndex((prev) => {
      const next = new Map([...prev].filter(([id]) => current.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [data.feed, incoming])
  const projectFeed = useMemo(
    () =>
      hqPlusProjectFeed({
        ...projectInput,
        filter: feedFilter,
        search: search.query.trim()
          ? {
              query: search.query,
              matches: (item) =>
                hqPlusMatchesSearch(item, search.query, (id) => names.get(id) ?? null) ||
                (item.kind === 'card' &&
                  !!item.inbox &&
                  isIncomingReview(item.inbox) &&
                  !!reviewIndex
                    .get(item.inbox.id)
                    ?.includes(search.query.trim().toLocaleLowerCase()))
            }
          : null
      }),
    [projectInput, feedFilter, search.query, names, reviewIndex]
  )
  // Why: the keys, ⌘F and «Done» walk the lines on view, in the order the cards show them.
  const feedItems = useMemo(
    () =>
      projectFeed.cards.flatMap((card) =>
        [...(card.shown.you ? card.you : []), ...(card.shown.fyi ? card.fyi : [])].map(
          (line) => line.card
        )
      ),
    [projectFeed]
  )
  const moveIds = useMemo(
    () => projectFeed.cards.flatMap((card) => card.you.map((line) => line.id)),
    [projectFeed]
  )
  // Why: ⌘F also walks the chats whose reply has the words, by their row's line id.
  const matchIds = useMemo(
    () =>
      search.query.trim()
        ? projectFeed.cards.flatMap((card) => [
            ...(card.shown.approve
              ? card.approve
                  .filter((line) => isIncomingReview(line.card.inbox))
                  .map((line) => line.id)
              : []),
            ...[...(card.shown.you ? card.you : []), ...(card.shown.fyi ? card.fyi : [])].map(
              (line) => line.id
            ),
            ...card.chats.flatMap((chat) => {
              const line = card.chatHits.includes(chat.key) ? hqPlusProjectChatLine(chat) : null
              return line ? [line.id] : []
            })
          ])
        : [],
    [projectFeed, search.query]
  )
  // Why: one project looks the same everywhere — left list, feed and the session header.
  const projectColor = (slug: string | null): string | null => {
    const repoId = slug ? repoOfSlug.get(slug) : undefined
    return repoId ? colorFor(repoId) : null
  }
  const tileOfChat = (item: (typeof chatItems)[number]): HqPlusTile => ({
    letters: hqPlusTileOf(slugOfRepo.get(item.repoId) ?? item.projectName, tileFamilies),
    color: colorFor(item.repoId)
  })
  const tileOfRepo = (repoName: string): HqPlusTile => {
    const repoId = useAppStore.getState().repos.find((repo) => repo.displayName === repoName)?.id
    return {
      letters: hqPlusTileOf(
        (repoId ? slugOfRepo.get(repoId) : undefined) ?? repoName,
        tileFamilies
      ),
      color: repoId ? colorFor(repoId) : null
    }
  }
  const chatWaitsOn = (sessionId: string | null): HqPlusBadge | null => {
    const waitingOn = sessionId
      ? data.waits.find((wait) => wait.direction === 'on-them' && wait.agentSessionId === sessionId)
      : undefined
    if (!waitingOn) {
      return null
    }
    const who = waitingOn.personId ? names.get(waitingOn.personId) : null
    return { label: who ? `WAITS · ${who}` : 'WAITS', tone: 'waits' }
  }
  const chatStatus = (sessionId: string | null): HqPlusBadge | null => {
    const chat = hqPlusChatOfSession(chatItems, sessionId)
    switch (chat?.group) {
      case 'needs':
        return { label: 'WAITS · YOU', tone: 'move' }
      case 'working':
        return { label: 'WORKING', tone: 'working' }
      case 'done':
        return { label: 'DONE', tone: 'done' }
      default:
        // Custom build (hq-plus-ui-v3): a chat opened a moment ago has no turn yet — it is starting.
        return chat && !hqPlusChatIsIdle(chat, now) ? { label: 'STARTING', tone: 'working' } : null
    }
  }
  const activity = useMemo(
    () => (data.stats?.activity ?? []).filter((row) => !room || row.workspace === room),
    [data.stats, room]
  )
  const lanes = useMemo(() => hqPlusLanes(activity, waits, now), [activity, waits, now])
  const graph = useMemo(
    () =>
      hqPlusGraph({
        waits,
        pages:
          pages.status === 'ready'
            ? pages.pages.map((page) => ({
                slug: page.slug,
                room: roomOfProject.get(page.slug) ?? '',
                relations: page.relations
              }))
            : [],
        active: new Set(
          lanes.filter((lane) => lane.lastAt >= now - 24 * 60 * 60_000).map((lane) => lane.project)
        ),
        members: hqPlusGraphMembers(peopleState.people),
        now
      }),
    [waits, pages, roomOfProject, lanes, now, peopleState.people]
  )

  const sessionsById = useMemo(
    () => new Map(data.sessions?.sessions.map((session) => [session.sessionId, session])),
    [data.sessions]
  )
  const liveOf = (sessionId: string | null): HqLiveSession | null =>
    sessionId ? (sessionsById.get(sessionId) ?? null) : null
  const leadTitles = useMemo(
    () => hqPlusLeadPlans(data.chatLinks, sessionsById, room),
    [data.chatLinks, sessionsById, room]
  )
  const activePlans = useMemo(() => hqPlusActivePlans(leadTitles), [leadTitles])
  const roleOfChat = useCallback(
    (item: HqChatItem) => hqPlusRoleOf(item, sessionsById, activePlans),
    [sessionsById, activePlans]
  )
  const showChat = (key: string): void => {
    hqPlusPickChat({ setRouterOpen, setPanelCard, setTake, setChatKey, setChatFolded, setTab }, key)
    acknowledgeHqChat(chatItems.find((item) => item.key === key))
  }
  const flashChat = (): void => {
    if (chatFlashTimer.current !== null) {
      window.clearTimeout(chatFlashTimer.current)
    }
    // Why: off, then on in the next frame, so a second click replays the glow.
    setChatFlash(false)
    window.requestAnimationFrame(() => setChatFlash(true))
    chatFlashTimer.current = window.setTimeout(() => setChatFlash(false), 1200)
  }
  useEffect(
    () => () => {
      if (chatFlashTimer.current !== null) {
        window.clearTimeout(chatFlashTimer.current)
      }
    },
    []
  )
  const openChat = (
    sessionId: string | null,
    draft?: string | null,
    { afterTake = false, toChat = false }: { afterTake?: boolean; toChat?: boolean } = {}
  ): (() => void) | null => {
    const listed = hqPlusChatOfSession(chatItems, sessionId)
    const behind = tab === 'session' && chatKey === listed?.key && !chatFolded
    // Why (Codex 03.12): a Take sent to the chat behind its panel only lights it up — a pick here would
    // cancel a newer restore or fallback the owner started meanwhile.
    if (listed && afterTake && behind) {
      return flashChat
    }
    if (listed) {
      // Why: a chat already open on the right stays where it is — leaving HQ+ for its project
      // only lost the owner's place (25.10); the panel lights up so he sees where it is. Why through
      // showChat (Codex 02.12): a Take or Router panel over it goes, and a fallback on its way ends.
      const shown = behind && !take && !routerOpen
      return () => {
        showChat(listed.key)
        if (shown) {
          flashChat()
        }
      }
    }
    const live = liveOf(sessionId)
    // Why not «To chat»'s: the card finds a chat too old for the list itself, or starts one.
    if (layout === 'board' && sessionId && (live?.worktreeId || !toChat)) {
      return () => void openExactBoardChat({ sessionId, worktreeId: live?.worktreeId ?? null })
    }
    if (!live?.worktreeId) {
      // Why (T9): a card's chat missing from the recent list still has a Lead to open with its draft.
      return sessionId && draft
        ? () => void openHqChatOrLeadLive({ worktreeId: null, sessionId }, draft)
        : null
    }
    const chat = { worktreeId: live.worktreeId, sessionId: live.sessionId }
    // Why: a closed chat comes back first and is shown (T9); one that cannot opens its Lead, then the
    // Shtab, with the card's words waiting in the input line — «chat closed» is never the end.
    return () => void openHqChatOrLeadLive(chat, draft ?? null)
  }
  const openAgain = (key: string): (() => void) | null => {
    const chat = hqChatOfKey(key)
    return chat && (() => void openExactBoardChat(chat))
  }
  // Why: a request may be taken a minute after its click; the chat that has it opens only while the owner is
  // still where that click left them, and not typing.
  const placeWith = (takeId: string | null): string =>
    JSON.stringify([takeId, routerOpen, tab, chatKey, chatFolded, panelCard, layout])
  const openTaker = useRef<(sessionId: string | null, from: string) => void>(() => {})
  openTaker.current = (sessionId, from) => {
    const typing = document.activeElement?.matches('input, textarea, [contenteditable="true"]')
    if (
      placeWith(take?.id ?? null) === from &&
      !typing &&
      hqPlusChatOfSession(chatItems, sessionId)
    ) {
      openChat(sessionId, null, { afterTake: true })?.()
    }
  }
  useEffect(
    () => () => {
      openTaker.current = () => {}
    },
    []
  )
  const pickProject = (project: string, sessionId: string | null): void => {
    const live = liveOf(sessionId)
    const newest = all.findLast((item) => item.project === project && item.address)
    setPick({
      project,
      address: live?.address ?? newest?.address ?? null,
      sessionId: live?.sessionId ?? sessionId,
      name: live?.name ?? null
    })
    // Why: «Session» shows the picked project's thread; an open chat would hide it.
    setChatKey(null)
    setPickedFrom(tab === 'river' || tab === 'graph' ? tab : null)
    setTab('session')
  }
  const backFromPick =
    tab === 'session' && !chatKey && pickedFrom
      ? {
          label: translate(...TAB_LABEL[pickedFrom]),
          go: () => {
            setTab(pickedFrom)
            setPickedFrom(null)
          }
        }
      : null
  // Esc first folds the wide panel, then steps back from a picked project.
  const backRef = useRef(backFromPick)
  backRef.current = backFromPick
  const canGoBack = backFromPick !== null
  useEffect(() => {
    if (!wide && !canGoBack) {
      return
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) {
        return
      }
      event.preventDefault()
      if (wide) {
        setWide(false)
      } else {
        backRef.current?.go()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [wide, canGoBack])
  // Why: a line hidden by the chips brings the whole feed back before the scroll.
  const goToFeedItem = (goId: string, item: HqPlusLogItem | undefined): void => {
    // Why: a chat's turn is its chat's row in the project card (the row opens on the flash), and an FYI
    // line shows only under the FYI chip.
    const chatLine = projectFeed.cards
      .flatMap((card) => card.chats)
      .map((chat) => hqPlusProjectChatLine(chat))
      .find(
        (line) =>
          line !== null &&
          (line.id === goId ||
            (item?.kind === 'line' && item.sessionId !== null && line.sessionId === item.sessionId))
      )
    const id = chatLine?.id ?? goId
    if (chatLine && feedFilter !== 'all') {
      changeFeedFilter('all')
    } else if (!chatLine && item && !feedItems.some((shownItem) => shownItem.id === id)) {
      const fyi = projectFeed.cards.some((card) => card.fyi.some((line) => line.id === id))
      changeFeedFilter(fyi ? 'fyi' : 'all')
    }
    setTimeout(() => {
      const target = document.getElementById(`hqp-${id}`)
      const log = target?.closest('.hqp-log')
      // Why: a project card's line centres on its header, not on the card open under it.
      const head = target?.querySelector(':scope > .hqpc-rowwrap') ?? target
      if (target && head && log) {
        // Why: scrollIntoView would also scroll the screen's own clipped frame.
        const offset = head.getBoundingClientRect().top - log.getBoundingClientRect().top
        log.scrollTo({
          top: log.scrollTop + offset - log.clientHeight / 2 + head.clientHeight / 2,
          behavior: 'smooth'
        })
      }
      setFlashId(id)
      setTimeout(() => setFlashId(null), FLASH_MS)
    }, 40)
  }
  const jump = (card: HqPlusCard): void => {
    // Why: the card may be hidden by a thread filter; scroll once the whole log is back.
    setScope(null)
    // Custom build (hq-plus-picked-chat): the card stays marked, so the owner sees which one it is.
    setSelectedId(card.id)
    goToFeedItem(card.id, card)
  }
  const openLink = (url: string, event?: HqPlusLinkClick): void =>
    hqPlusLinkClick(url, event, {
      settings: useAppStore.getState().settings,
      // Why: a web client has no browser session to show a page in.
      canOpenInOrca: !isWebClientLocation(),
      open: (target, destination) => {
        if (destination === 'system') {
          void window.api.shell.openUrl(target)
          return
        }
        if (!showBrowser(target)) {
          void window.api.shell.openUrl(target)
        }
      },
      request: setLinkRequest
    })
  const openReport = (path: string): void => {
    setReportPath(path)
    setTab('report')
  }
  // Custom build (hq-plus-ui-v3): × on a chat closes its tab; one open on the right gives way.
  const closerOf = (item: (typeof chatItems)[number]): HqPlusChatCloser =>
    item.kind === 'chat'
      ? {
          working: item.group === 'working',
          // Custom build (hq-chat-pin, owner 19.12)
          pin: {
            pinned: liveOf(item.tab.entityId)?.hqPin === true,
            toggle: () => {
              void hqPlusCall('chat.pin', {
                target: item.tab.entityId,
                exact: true,
                pinned: liveOf(item.tab.entityId)?.hqPin !== true
              }).then((result) => {
                if (!result.ok) {
                  toast.error(result.message)
                  return
                }
                data.reload()
              })
            }
          },
          close: () => {
            hqChatPicked()
            const refused = (): void => {
              undismissHqPlusChatCard(item.tab.entityId)
              setDismissVersion((version) => version + 1)
            }
            if (!closeHqPlusChat(item, refused)) {
              return
            }
            if (chatKey === item.key) {
              setChatKey(null)
            }
            // Custom build (hq-closed-loop): a closed chat leaves the feed too; a later turn brings it back.
            const now = Date.now()
            dismissHqPlusChatCard(item.tab.entityId, now, now)
            setDismissVersion((version) => version + 1)
          }
        }
      : {
          // Custom build (hq-plus-close-terminal): a terminal agent closes too (owner, 01.11).
          working: item.group === 'working',
          terminal: true,
          mates: hqPlusTerminalTabMates(chatItems, item),
          close: () => {
            if (!closeHqPlusChat(item)) {
              return
            }
            if (chatKey === item.key) {
              setChatKey(null)
            }
          }
        }
  const putOff = (id: string): void => {
    putOffHqPlusCard(id, Date.now())
    setNotNowVersion((version) => version + 1)
  }
  const queue: HqPlusQueueActions = {
    hqPath,
    hqWorktreeId,
    now,
    onJump: jump,
    openChat,
    onNotNow: (card) => putOff(hqPlusNotNowKey(card)),
    onChanged: data.reload,
    openLink
  }
  const ctx: HqPlusLogContext = {
    incoming,
    indexIncoming,
    hqPath,
    hqWorktreeId,
    roomColor,
    tileOf: (project) => hqPlusTileOf(project, tileFamilies),
    openChat,
    openLink,
    onScope: (key) => {
      setScope(key)
      const item = all.findLast((candidate) => hqPlusThreadKey(candidate) === key)
      if (item) {
        setPick({
          project: item.project,
          address: item.address,
          sessionId: item.sessionId,
          name: liveOf(item.sessionId)?.name ?? null
        })
      }
    },
    onOpenReport: openReport,
    onNotNow: putOff,
    onChanged: data.reload,
    onSettling: markHqCardSettling,
    settleErrorOf: (id) => settleErrors.get(id) ?? null,
    chatStatus,
    chatWaitsOn,
    closeChat: (sessionId, fallback) => {
      const listed = hqPlusChatOfSession(chatItems, sessionId)
      const closer = listed ? closerOf(listed) : null
      const dismiss = (): void => {
        if (fallback) {
          dismissHqPlusChatCard(fallback.key, fallback.at, Date.now())
          setDismissVersion((version) => version + 1)
        }
      }
      // Custom build (hq-plus-ui-v5): × on a feed card closes its chat and hides the card in one click.
      if (closer) {
        return {
          ...closer,
          close: () => {
            closer.close()
            dismiss()
          }
        }
      }
      // Why: a chat whose tab is gone still gets ×; it dismisses the card, the journal keeps it.
      return fallback ? { working: false, dismiss: true, close: dismiss } : null
    },
    projectColor,
    chatOf: (sessionId) => {
      const item = hqPlusChatOfSession(chatItems, sessionId)
      const name = liveOf(sessionId)?.name ?? null
      return item || name ? { item, name } : null
    },
    isOpenChat: (sessionId) =>
      tab === 'session' && chatItem !== null && hqPlusChatOfSession([chatItem], sessionId) !== null,
    isExpanded: (id) => expandedIds.has(id),
    setExpanded,
    selectedId,
    onSelect: setSelectedId,
    isNew: (id) => newMarks.newIds.has(id),
    newKeys: [...newMarks.newIds].join('\n'),
    markSeen: newMarks.markSeen,
    now,
    openPane: (paneKey) =>
      chatItems.some((entry) => entry.key === paneKey) ? () => showChat(paneKey) : null,
    tileOfRepo,
    toWork: (item) => {
      if (isIncomingReview(item)) {
        return
      }
      setPanelCard(false)
      setTake(item)
      setChatFolded(false)
    }
  }
  // Custom build (hq-project-cards): what a project card reaches for, in the feed and the Map's panel.
  const worktreeOfProject = (slug: string): string | null => {
    const repoId = repoOfSlug.get(slug)
    if (!repoId) {
      return null
    }
    // Why: a project's workspace — its open chat's, else its main checkout.
    const worktrees = (useAppStore.getState().worktreesByRepo[repoId] ?? []).filter(
      (worktree) => !worktree.isArchived
    )
    const fromChat = chatItems.find((item) =>
      worktrees.some((worktree) => worktree.id === item.worktreeId)
    )?.worktreeId
    return (
      fromChat ??
      (worktrees.find((worktree) => worktree.isMainWorktree) ?? worktrees[0])?.id ??
      null
    )
  }
  const waitById = new Map(waitsOnThem.map((wait) => [wait.id, wait]))
  const projectCtx: HqPlusProjectCardContext = {
    log: ctx,
    queue,
    now,
    flashId,
    roomName: (slug) => {
      const slugRoom = roomOfProject.get(slug)
      return slugRoom ? (spaceBySlug.get(slugRoom)?.name ?? null) : null
    },
    chatItem: (key) => chatItems.find((item) => item.key === key) ?? null,
    closerOf,
    showChat,
    newChat: (slug) => worktreeOfProject(slug),
    openInOrca: (slug) => {
      const worktreeId = worktreeOfProject(slug)
      return worktreeId ? () => void activateAndRevealWorktree(worktreeId) : null
    },
    personName: (id) => names.get(id) ?? null,
    waitsOf: (ids) => ids.flatMap((id) => waitById.get(id) ?? [])
  }
  const stepSearch = (direction: 1 | -1): void => {
    if (matchIds.length === 0) {
      return
    }
    const at =
      search.at === -1 && direction === -1
        ? matchIds.length - 1
        : (search.at + direction + matchIds.length) % matchIds.length
    setSearch({ ...search, at })
    setSelectedId(matchIds[at])
    goToFeedItem(matchIds[at], undefined)
  }
  const closeSearch = (): void => setSearch({ open: false, query: '', at: -1 })
  useHqPlusFeedKeys({
    // Custom build (hq-plus-brain): with Brain over the feed, the feed's keys have no rows to walk.
    items: brainStack || layout === 'work' || layout === 'metro' ? [] : feedItems,
    moveIds: brainStack || layout === 'work' || layout === 'metro' ? [] : moveIds,
    // Why: on «All» J/K walk the owner's lines first; on a chip, every line it shows.
    filter: feedFilter === 'all' ? 'all' : 'move',
    selectedId,
    select: setSelectedId,
    isExpanded: (id) => expandedIds.has(id),
    setExpanded,
    open: (item) => {
      const report = item.kind === 'card' && item.type === 'report' ? item.inbox?.refId : null
      const chat = openChat(item.sessionId, hqApproveCardDraft(item))
      if (chat) {
        chat()
      } else if (report) {
        openReport(report)
      }
    },
    done: (item) => {
      if (item.kind === 'card' && hqPlusNeedsOwner(item) && canFinishHqPlusCard(item)) {
        void finishHqPlusCard(item)
          .then((result) => {
            if (!result.ok) {
              toast.error(result.message)
            }
            data.reload()
          })
          .catch((error: unknown) => toast.error(String(error)))
      }
    },
    setFilter: (filter) => changeFeedFilter(KEY_FILTER[filter]),
    openSearch: () => {
      if (brainStack) {
        setBrainFocus((count) => count + 1)
        return
      }
      setSearch((current) => ({ ...current, open: true }))
      requestAnimationFrame(() => searchRef.current?.select())
    },
    openBrain: () => openBrain(''),
    escape: () => {
      // Why: the Map layout's own Esc closes its browser, chat and card.
      if (layout === 'map') {
        return false
      }
      if (brainStack) {
        backFromBrain()
        return true
      }
      if (search.open) {
        closeSearch()
        return true
      }
      if (expandedIds.size > 0) {
        setExpandedIds(new Set())
        return true
      }
      return false
    }
  })
  const pickKey = pick ? hqPlusThreadKey(pick) : null
  const chatItem = chatKey ? (chatItems.find((item) => item.key === chatKey) ?? null) : null
  const shownChat = tab === 'session' ? chatItem : null
  // Custom build (hq-session-history, owner 27.11): every chat shown in Session joins the ← / → history,
  // whichever way it was opened (tree, feed, History, a request from the sidebar).
  const shownChatKey = shownChat?.key ?? null
  useEffect(() => {
    if (shownChatKey) {
      setHqChatHistory(hqChatHistoryVisit(getHqChatHistory(), shownChatKey))
    }
  }, [shownChatKey])
  const chatHistory = useHqChatHistory()
  const chatIsOpen = (key: string): boolean => chatItems.some((item) => item.key === key)
  const goChatHistory = (dir: -1 | 1): void => {
    const next = hqChatHistoryGo(getHqChatHistory(), dir, chatIsOpen)
    const key = hqChatHistoryCurrent(next)
    if (next !== getHqChatHistory() && key) {
      setHqChatHistory(next)
      showChat(key)
    }
  }
  const chatNav = {
    canBack: hqChatHistoryCanGo(chatHistory, -1, chatIsOpen),
    canForward: hqChatHistoryCanGo(chatHistory, 1, chatIsOpen),
    onBack: () => goChatHistory(-1),
    onForward: () => goChatHistory(1)
  }
  useEffect(
    () =>
      onHqReportRequested((path) => {
        takeRequestedHqReport()
        setReportPath(path)
        setTab('report')
      }),
    []
  )
  useEffect(
    () =>
      onHqTabRequested((requested) => {
        // Why always: a request left here would send a later Headquarters back to the Board.
        takeRequestedHqTab()
        // Why: a full-window browser hides the panel and the Board's column; over the Map any page does.
        setBrowserFull(false)
        const page = PAGE_OF_REQUEST[requested]
        const key = requested === 'chats' ? rememberedHqChat() : null
        if (hqPlusLayout() === 'map' && (page || key)) {
          setCenterBrowser(false)
          setCenterFile(false)
          setBrainStack(null)
        }
        if (isHqBoardRequest(requested)) {
          setScope(null)
          setWide(false)
        }
        if (page) {
          setChatFolded(true)
          setTab(page)
          setTake(null)
          setRouterOpen(false)
          setPanelCard(false)
        }
        if (key) {
          // Why: a chat started from the HQ button must not stay hidden behind an open Router or Take panel.
          hqPlusPickChat(
            { setRouterOpen, setPanelCard, setTake, setChatKey, setChatFolded, setTab },
            key,
            // Why (Codex 02.12): a Lead fallback's own open keeps its ask; the palette, a toast or
            // the HQ button is the owner's pick and cancels any ask on its way.
            { ownerPick: !rememberedHqChatByAsk() }
          )
        }
      }),
    []
  )
  // Why: the chat on the right counts as shown, so its own news needs no popup (as in the classic HQ).
  useEffect(() => {
    setShownHqChat(shownChat)
    return () => setShownHqChat(null)
  }, [shownChat])
  const scopedItem = scope ? all.findLast((item) => hqPlusThreadKey(item) === scope) : undefined
  // Why: a thread without an address is keyed by its session id, which means nothing to the owner.
  const scopeLabel =
    scopedItem?.address ??
    (scopedItem?.project
      ? `${scopedItem.project} · ${liveOf(scopedItem.sessionId)?.name ?? translate('auto.hqPlus.chat', 'chat')}`
      : (scope ?? ''))
  // Custom build (T5 board): in the Board layout the left zone is the feed and has its own width.
  const boardLayout = layout === 'board'
  const leftSide = boardLayout ? 'boardLeft' : 'left'
  const left = useSidebarResize<HTMLDivElement>({
    isOpen: true,
    width: boardLayout ? boardLeftWidth : leftWidth,
    minWidth: HQ_PLUS_PANEL[leftSide].min,
    maxWidth: HQ_PLUS_PANEL[leftSide].max,
    deltaSign: 1,
    setWidth: useCallback(
      (width: number) => {
        if (boardLayout) {
          setBoardLeftWidth(width)
        } else {
          setLeftWidth(width)
        }
        saveHqPlusPanelWidth(leftSide, width)
      },
      [boardLayout, leftSide]
    )
  })
  const right = useSidebarResize<HTMLElement>({
    isOpen: true,
    // Why: the hook writes this width inline; the wide panel is an overlay sized by CSS instead.
    width: rightWidth,
    minWidth: HQ_PLUS_PANEL.right.min,
    maxWidth: HQ_PLUS_PANEL.right.max,
    deltaSign: -1,
    setWidth: useCallback((width: number) => {
      setWide(false)
      setRightWidth(width)
      saveHqPlusPanelWidth('right', width)
    }, [])
  })

  // Custom build (hq-plus-map): back from the Map the Feed's panels mount anew, and the resize hook only
  // writes a width when it changes — so the widths the owner dragged are put back here (owner, 31.10).
  useLayoutEffect(() => {
    if (layout === 'map') {
      return
    }
    const sides: [HTMLElement | null, number][] = [
      [left.containerRef.current, boardLayout ? boardLeftWidth : leftWidth],
      [right.containerRef.current, rightWidth]
    ]
    for (const [element, width] of sides) {
      element?.style.setProperty('width', `${width}px`)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout])

  /** The right panel's tabs and page; the Map layout adds its own «Card» tab in front (owner, 31.10). */
  const renderPanel = (card: HqPlusPanelCard | null): React.JSX.Element => (
    <>
      <div className="hqp-tabs">
        {/* Custom build (hq-closed-loop): only the tabs scroll sideways; «widen» stays in view. */}
        <div
          className="hqp-tabs-scroll"
          role="tablist"
          onWheel={(event) => {
            if (event.deltaY !== 0 && event.deltaX === 0) {
              event.currentTarget.scrollLeft += event.deltaY
            }
          }}
        >
          {card ? (
            <button
              type="button"
              role="tab"
              aria-selected={!take && card.active}
              className="hqp-tab"
              onClick={card.onPick}
            >
              {card.label}
            </button>
          ) : null}
          {TABS.map((name) => {
            const [key, fallback] = TAB_LABEL[name]
            return (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={!take && !card?.active && tab === name}
                className="hqp-tab"
                onClick={() => {
                  // Custom build (hq-plus-center-browser): Browser opens Orca's own in the center.
                  if (name === 'browser') {
                    showBrowser(null)
                    return
                  }
                  // Why: leaving an open chat folds it to the bar at the foot, one click back.
                  if (name !== 'session' && tab === 'session' && chatItem) {
                    setChatFolded(true)
                  }
                  setTab(name)
                  setTake(null)
                  setRouterOpen(false)
                  setPanelCard(false)
                  if (name === 'session') {
                    setChatFolded(false)
                  }
                }}
              >
                {translate(key, fallback)}
              </button>
            )
          })}
        </div>
        {card ? null : (
          <button
            type="button"
            className="hqp-tab hqp-exp"
            aria-label={
              wide
                ? translate('auto.hqPlus.narrow', 'Narrow the panel')
                : translate('auto.hqPlus.widen', 'Widen the panel')
            }
            title={
              wide
                ? translate('auto.hqPlus.narrow', 'Narrow the panel')
                : translate('auto.hqPlus.widen', 'Widen the panel')
            }
            aria-pressed={wide}
            onClick={() => setWide(!wide)}
          >
            {wide ? `⤡ ${translate('auto.hqPlus.collapse', 'Collapse')}` : '⤢'}
          </button>
        )}
      </div>
      <div className="hqp-pane" role="tabpanel">
        <div
          className={
            chatFlash && tab === 'session' && !take && !card?.active ? 'hqp-pv hqp-flash' : 'hqp-pv'
          }
          key={
            card?.active && !take
              ? 'card'
              : take
                ? `take:${take.id}`
                : routerOpen
                  ? 'router'
                  : tab === 'session'
                    ? `session:${chatItem ? chatItem.key : (pickKey ?? '')}`
                    : tab
          }
        >
          {card?.active && !take ? (
            card.body
          ) : take ? (
            <HqPlusTakePanel
              item={
                data.feed?.inbox?.find((row) => row.id === take.id && isIncomingReview(row)) ?? take
              }
              onCancel={() => setTake(null)}
              onChanged={data.reload}
              onSent={(sessionId) => {
                setTake(null)
                // Why: from the router the owner goes on to its next card, not into the chat. Only a
                // chat on the list: a closed one is being brought back by the send itself.
                if (routerOpen || !hqPlusChatOfSession(chatItems, sessionId)) {
                  return undefined
                }
                const from = placeWith(null)
                return (takenBy) => openTaker.current(takenBy, from)
              }}
            />
          ) : routerOpen ? (
            <HqPlusOgeChats value={ctx.chatOf}>
              <HqPlusRouter now={now} onTake={setTake} />
            </HqPlusOgeChats>
          ) : tab === 'session' && chatItem ? (
            <HqPlusChatSession
              item={chatItem}
              role={roleOfChat(chatItem)}
              status={statusOfGroup(chatItem.group)}
              tile={tileOfChat(chatItem)}
              color={colorFor(chatItem.repoId)}
              siblings={chatItems.filter(
                (item) => item.kind === 'chat' && item.repoId === chatItem.repoId
              )}
              onPick={(item) => showChat(item.key)}
              nav={chatNav}
              closer={closerOf(chatItem)}
            />
          ) : tab === 'session' && chatKey ? (
            <HqPlusChatStarting key={chatKey} onOpenAgain={openAgain(chatKey)} />
          ) : tab === 'graph' ? (
            <HqPlusGraph
              graph={graph}
              roomColor={roomColor}
              onPickProject={(project) =>
                pickProject(
                  project,
                  lanes.find((lane) => lane.project === project)?.sessionId ?? null
                )
              }
            />
          ) : tab === 'people' ? (
            <HqPlusPeople
              state={peopleState}
              picked={personKey}
              onPick={setPersonKey}
              hqWorktreeId={hqWorktreeId}
            />
          ) : tab === 'notes' ? (
            // Custom build (B4, 29.11): the classic HQ's Notes, as they were, inside HQ+.
            <div className="hqp-notes @container/hq h-full min-h-0">
              <HqNotesTab />
            </div>
          ) : tab === 'agents' ? (
            <HqPlusAgents
              items={chatItems}
              tileOf={tileOfChat}
              now={now}
              onOpen={(item) => showChat(item.key)}
              tileOfRepo={tileOfRepo}
              openPane={ctx.openPane}
            />
          ) : tab === 'river' ? (
            <HqPlusRiver
              lanes={lanes}
              upcoming={data.upcoming}
              current={pick?.project ?? null}
              now={now}
              onPick={(lane: HqPlusLane) => pickProject(lane.project, lane.sessionId)}
            />
          ) : tab === 'session' ? (
            <HqPlusSession
              pick={pick}
              live={liveOf(pick?.sessionId ?? null)}
              hqPath={hqPath}
              now={now}
              scoped={Boolean(pickKey && scope === pickKey)}
              onScope={() => setScope(pickKey && scope !== pickKey ? pickKey : null)}
              onOpenChat={openChat(pick?.sessionId ?? null)}
              onDispatched={data.reload}
              onBack={backFromPick}
            />
          ) : tab === 'browser' ? null : (
            <HqPlusReportView path={reportPath} onPick={setReportPath} />
          )}
        </div>
      </div>
      {/* Custom build (hq-plus-map): over the map, the card tab keeps the open chat one click away. */}
      {chatItem && ((chatFolded && tab !== 'session') || (card?.active && !take)) ? (
        <HqPlusChatBar
          item={chatItem}
          onExpand={() => {
            setChatFolded(false)
            setTab('session')
            setPanelCard(false)
          }}
        />
      ) : null}
    </>
  )
  const roomsBar = (
    <HqPlusRooms
      spaces={spaces.spaces}
      active={room}
      allLabel={translate('auto.hqPlus.overview', 'All')}
      countOf={(slug) => waitingCount(openByRoom, slug)}
      onPick={(slug) => {
        spaces.setActive(slug)
        if (slug !== null) {
          setScope(null)
        }
      }}
    />
  )
  const layoutSwitch = (
    <HqPlusLayoutSwitch layout={layout === 'map' ? 'map' : 'board'} onLayout={setHqPlusLayout} />
  )
  const topTail = (
    <div className="hqp-meter">
      {/* Custom build (hq-plus-brain): Brain — everything about a task, an MR, a person or a project. */}
      <button
        type="button"
        className="hqp-pill hqp-brain-btn"
        aria-pressed={brainStack ? 'true' : 'false'}
        title={translate(
          'auto.hqPlus.brain.button',
          'Everything about a task, an MR, a person or a project (⌘⌥B)'
        )}
        onClick={() => (brainStack ? setBrainStack(null) : openBrain(''))}
      >
        {translate('auto.hqPlus.brain', 'Brain')}
      </button>
      {/* Custom build (paper-theme): Dark, Paper or Auto, next to Brain (owner, 06.11). */}
      <OrcaPlusThemeMenu />
      <PulseBellButton />
    </div>
  )
  // Custom build (hq-plus-work-view, owner 06.11): the Work view — the same tree as «By work», on the
  // whole screen, every chat in it.
  const workModel = useMemo(
    () =>
      layout === 'work' || layout === 'board' || layout === 'metro'
        ? hqPlusWorkModelOf({
            layout,
            items: chatItems,
            room,
            roomOfRepo,
            links: data.chatLinks,
            sessions: data.sessions?.sessions ?? [],
            dayStart,
            roleOf: roleOfChat,
            activePlans
          })
        : null,
    [
      layout,
      chatItems,
      roomOfRepo,
      data.chatLinks,
      data.sessions,
      room,
      dayStart,
      roleOfChat,
      activePlans
    ]
  )
  const boardProjects = useMemo(
    () =>
      boardLayout && workModel
        ? hqPlusBoardProjects({
            repos: sidebarRepos,
            hqRepoId: hqWorktreeId ? getRepoIdFromWorktreeId(hqWorktreeId) : undefined,
            aliases: data.chatLinks?.projectAliases,
            parts: data.chatLinks?.projectParts,
            slugs: slugOfRepo,
            labels: data.chatLinks?.projectLabels,
            plans: leadTitles,
            sessions: sessionsById,
            runs: workModel.runs,
            room,
            roomOfRepo
          })
        : undefined,
    [
      boardLayout,
      workModel,
      hqWorktreeId,
      sidebarRepos,
      slugOfRepo,
      data.chatLinks,
      leadTitles,
      sessionsById,
      room,
      roomOfRepo
    ]
  )
  // T5e: a board row's «+» opens a chat in the main checkout of the row's project.
  const newChatTargets = useHqPlusNewChatTargets(NO_IDS)
  const boardTargets = useMemo(
    () => new Map(newChatTargets.map(({ repoId, worktreeId }) => [repoId, worktreeId])),
    [newChatTargets]
  )
  const boardRepos = useMemo(
    () => new Map(sidebarRepos.map((repo) => [repo.id, repo])),
    [sidebarRepos]
  )
  const boardReaders = hqPlusBoardReaders({
    projects: boardProjects,
    slugOfRepo,
    tileFamilies,
    colorFor,
    plans: leadTitles,
    activePlans,
    sessions: sessionsById,
    waits: data.waits,
    waitsOnThem: allWaitsOnThem,
    draftOfKey
  })
  const workActions: HqPlusWorkActions = {
    ...boardReaders,
    now,
    picked: tab === 'session' ? chatKey : null,
    onOpen: (item) => showChat(item.key),
    closerOf: boardLayout ? closerOf : undefined,
    newChatWorktreeOf: boardLayout ? (item) => boardTargets.get(item.repoId) ?? null : undefined,
    onOpenClosed: (session) => {
      if (boardLayout && session.worktreeId) {
        void openExactBoardChat({ sessionId: session.sessionId, worktreeId: session.worktreeId })
        return
      }
      const open = openChat(session.sessionId)
      if (open) {
        open()
      } else if (session.worktreeId) {
        void openHqRouteChat({ worktreeId: session.worktreeId, sessionId: session.sessionId })
      }
    },
    colorOfProject: projectColor,
    launch: boardLayout
      ? (repoId, parent) => {
          const repo = boardRepos.get(repoId)
          const worktreeId = parent?.worktreeId ?? boardTargets.get(repoId)
          const local =
            repo &&
            isRepoOnCatalogHost(repo) &&
            (!parent ||
              (parent.kind === 'chat' && parent.hostKind === 'local' && parent.tab.entityId)) &&
            worktreeId &&
            getKnownExecutionHostIdForWorktree(useAppStore.getState(), worktreeId) === 'local'
          return (
            <HqPlusBoardLaunch
              repoId={repoId}
              worktreeId={worktreeId}
              local={Boolean(local)}
              parentSessionId={parent?.kind === 'chat' ? parent.tab.entityId : undefined}
            />
          )
        }
      : undefined,
    draftOfSession: (sessionId) => sessionDrafts.get(sessionId) ?? null
  }
  const tileOfRepoId = (repoId: string, name: string): HqPlusTile => ({
    letters: hqPlusTileOf(slugOfRepo.get(repoId) ?? name, tileFamilies),
    color: colorFor(repoId)
  })
  // Custom build (hq-plus-work-view, owner 07.11): the Work view's projects lead its «+ Chat» picker.
  const workRepoIds = useMemo(
    () =>
      workModel
        ? [...new Set(workModel.runs.flatMap((run) => run.rows.map((row) => row.item.repoId)))]
        : NO_IDS,
    [workModel]
  )
  const side = (
    <HqPlusSide
      ticker={
        <HqPlusTicker
          items={all}
          onGo={(item) => {
            setScope(null)
            setSelectedId(item.id)
            goToFeedItem(item.id, item)
            // Custom build (hq-plus-ticker-open, owner 14.11): a Live line opens its chat on the
            // right too; a line with no chat (a request, a report) only finds its place in the feed.
            openChat(item.sessionId)?.()
          }}
        />
      }
      waitsOnThem={waitsOnThem}
      chats={sideChats}
      drafts={draftChats}
      colorFor={colorFor}
      tileOfRepo={tileOfRepoId}
      onKeepProject={setHqProjectKept}
      onMarkDoneRead={acknowledgeHqChats}
      stats={data.stats}
      picked={tab === 'session' ? chatKey : null}
      tileOf={tileOfChat}
      closerOf={closerOf}
      queue={queue}
      onPickChat={(item) => showChat(item.key)}
      openChats={chatItems}
      chatLinks={data.chatLinks}
      slugOf={(item) => slugOfRepo.get(item.repoId) ?? item.projectName}
      roleOf={roleOfChat}
    />
  )
  // Custom build (hq-plus-brain): what Brain's rows open — a chat on the right, a link, an HQ page.
  const brainActions: HqPlusBrainActions = {
    openChat: (chat) => {
      const open = openChat(chat.sessionId)
      if (open) {
        open()
      } else if (chat.worktreeId) {
        void openHqRouteChat({ worktreeId: chat.worktreeId, sessionId: chat.sessionId })
      }
    },
    openLink,
    openFile: (path) => {
      const target = hqBrainFileTarget(path, hqPath)
      if (target?.kind === 'hq') {
        openReport(target.path)
      } else if (target?.kind === 'doc') {
        void window.api.shell.openFilePath(target.path, LOCAL_EXECUTION_HOST_ID)
      }
    }
  }
  const brainQuery = brainStack?.at(-1) ?? null
  const centerOverlay =
    brainStack && brainQuery !== null ? (
      <HqPlusBrain
        query={brainQuery}
        backLabel={
          brainStack.length > 1
            ? (brainStack.at(-2) ?? '') || translate('auto.hqPlus.brain', 'Brain')
            : layout === 'map'
              ? 'Map'
              : translate('auto.hqPlus.centerFile.back', 'Board')
        }
        onQuery={openBrain}
        onBack={backFromBrain}
        actions={brainActions}
        now={now}
        focusSearch={brainFocus}
      />
    ) : centerFile ? (
      <HqPlusCenterFile
        onClose={() => setCenterFile(false)}
        backLabel={layout === 'map' ? 'Map' : null}
      />
    ) : centerBrowser && browserWorktreeId ? (
      <HqPlusCenterBrowser
        worktreeId={browserWorktreeId}
        full={browserFull}
        onFull={setBrowserFull}
        onClose={closeBrowser}
        backLabel={layout === 'map' ? 'Map' : null}
      />
    ) : null
  const linkPopover = (
    <LinkActionPopover
      request={linkRequest}
      onClose={(dismissed) =>
        setLinkRequest((current) => closeLinkActionRequest(current, dismissed))
      }
    />
  )
  if (layout === 'map') {
    return (
      <>
        <HqPlusMapLayout
          rooms={roomsBar}
          layoutSwitch={layoutSwitch}
          tail={topTail}
          room={room}
          roomName={spaces.active?.name ?? translate('auto.hqPlus.overview', 'All')}
          projects={
            spaces.active?.projects ??
            (pages.status === 'ready' ? pages.pages.map((page) => page.slug) : [])
          }
          items={roomItems}
          waits={waitsOnThem}
          chats={roomChats}
          slugOfChat={(item) => slugOfRepo.get(item.repoId) ?? item.projectName}
          closerOf={closerOf}
          panelWidth={rightWidth}
          onPanelWidth={(width) => {
            const next = clampSidebarResizeWidth(
              width,
              HQ_PLUS_PANEL.right.min,
              HQ_PLUS_PANEL.right.max
            )
            setRightWidth(next)
            saveHqPlusPanelWidth('right', next)
          }}
          ctx={ctx}
          queue={queue}
          chat={tab === 'session' && !panelCard ? chatItem : null}
          showChat={showChat}
          closeChat={() => setChatKey(null)}
          cardShown={panelCard}
          showCard={() => {
            setPanelCard(true)
            setTake(null)
          }}
          panel={renderPanel}
          overlay={centerOverlay}
          overlayKind={brainStack ? 'brain' : centerFile ? 'file' : 'browser'}
          closeOverlay={() => {
            setBrainStack(null)
            setCenterFile(false)
            closeBrowser()
          }}
          onYourMove={() => {
            setHqPlusLayout('board')
          }}
          projectCard={(slug) => hqPlusProjectCardOf(projectInput, slug)}
          projectCtx={projectCtx}
          now={now}
        />
        {linkPopover}
      </>
    )
  }

  const workOnly = workModel !== null && !boardLayout
  const workPinned = (
    <HqPlusRouterRow
      open={routerOpen}
      onOpen={() => {
        setTake(null)
        setRouterOpen(true)
      }}
    />
  )
  const workNewChat = (
    <>
      <HqPlusNewChat
        activeRepoIds={workRepoIds}
        tileOf={tileOfRepoId}
        openChats={chatItems}
        onPickChat={(item) => showChat(item.key)}
      />
      <HqPlusHqChatButton hqPath={hqPath} hqWorktreeId={hqWorktreeId} />
    </>
  )
  // Why: the feed's header, list and composer are the middle of the current layout and the left zone of Board.
  const feedBody = (
    <>
      <div className="hqp-fh">
        <span className="hqp-hl">
          {scope
            ? translate('auto.hqPlus.feed.thread', 'thread · {{key}}', { key: scopeLabel })
            : translate('auto.hqPlus.feed.projects', 'projects · today')}
        </span>
        {scope ? (
          <button type="button" className="hqp-chip-btn" onClick={() => setScope(null)}>
            {translate('auto.hqPlus.feed.all', 'whole log')}
          </button>
        ) : null}
        <span className="hqp-spacer" />
        <HqPlusProjectChips
          filter={feedFilter}
          counts={projectFeed.counts}
          onFilter={changeFeedFilter}
        />
      </div>
      {search.open ? (
        <HqPlusFeedSearch
          query={search.query}
          matches={matchIds.length}
          at={search.at}
          inputRef={searchRef}
          onQuery={(query) => setSearch({ open: true, query, at: -1 })}
          onStep={stepSearch}
          onClose={closeSearch}
        />
      ) : null}
      {data.error && !data.feed ? <p className="hqp-error">{data.error}</p> : null}
      {boardLayout && dockFeed ? (
        <HqPlusBoardColumn
          dockFeed={dockFeed}
          ctx={projectCtx}
          activity={
            <HqPlusActivityLog
              items={all}
              openChat={openChat}
              openRouter={() => {
                setTake(null)
                setRouterOpen(true)
              }}
            />
          }
          window={
            <HqPlusProjectFeed
              feed={projectFeed}
              filter={feedFilter}
              onFilter={changeFeedFilter}
              ctx={projectCtx}
              board
            />
          }
        />
      ) : (
        <HqPlusProjectFeed
          feed={projectFeed}
          filter={feedFilter}
          onFilter={changeFeedFilter}
          ctx={projectCtx}
        />
      )}
      {/* Why (owner 02.12): on Board «Ask HQ» is the HQ button by «+ Chat»; the box stays in the Feed layout
          and for a thread's reply. */}
      {boardLayout && !scope ? null : (
        <div className="hqp-composer">
          {scope ? (
            <HqPlusThreadComposer
              key={scope}
              target={{
                address: scopedItem?.address ?? null,
                sessionId: scopedItem?.sessionId ?? null,
                replyTo: null,
                about: null
              }}
              openQuestion={
                all.findLast(
                  (item): item is HqPlusCard =>
                    item.kind === 'card' &&
                    item.type === 'move' &&
                    item.open &&
                    hqPlusThreadKey(item) === scope
                ) ?? null
              }
              label={scopeLabel}
              hqPath={hqPath}
              onSent={data.reload}
            />
          ) : (
            <HqCommandBox hqWorktreeId={hqWorktreeId} newChatEach compact={boardLayout} />
          )}
        </div>
      )}
    </>
  )

  return (
    <div className={rootClass}>
      <HqPlusTopBar
        rooms={roomsBar}
        modes={layoutSwitch}
        badge={<HqBackgroundPauseBadge className="hqp-bg-pause" />}
        tail={topTail}
      />

      <div
        className="hqp-body"
        data-wide={wide ? 'true' : undefined}
        data-center-full={centerBrowser && browserFull ? 'true' : undefined}
        data-work={workOnly ? 'true' : undefined}
        data-board={boardLayout ? 'true' : undefined}
      >
        {workOnly ? (
          <main
            className="hqp-feed hqw-main"
            aria-label={translate('auto.hqPlus.work.label', 'Work')}
          >
            {/* B5: Metro draws the same Work data as a metro map. */}
            {layout === 'metro' ? (
              <HqPlusMetro
                model={workModel}
                actions={workActions}
                pinned={workPinned}
                newChat={workNewChat}
              />
            ) : (
              <HqPlusWork
                model={workModel}
                actions={workActions}
                pinned={workPinned}
                newChat={workNewChat}
              />
            )}
            {centerOverlay}
          </main>
        ) : (
          <>
            {boardLayout ? (
              <section
                className="hqp-side-wrap hqp-feed hqb-feed"
                ref={left.containerRef}
                aria-label={translate('auto.hqPlus.feed', 'Conversation with HQ')}
              >
                {feedBody}
              </section>
            ) : (
              <div className="hqp-side-wrap" ref={left.containerRef}>
                {side}
              </div>
            )}
            <button
              type="button"
              className="hqp-resize"
              data-active={left.isResizing ? 'true' : undefined}
              aria-label={translate('auto.hqPlus.resizeLeft', 'Resize the left panel')}
              onMouseDown={left.onResizeStart}
            >
              <i aria-hidden="true" />
            </button>
          </>
        )}

        {workOnly ? null : boardLayout ? (
          <main
            className="hqp-feed hqw-main hqb-tree"
            aria-label={translate('auto.hqPlus.board.tree', 'Chat tree')}
          >
            {workModel ? (
              <HqPlusWork
                model={workModel}
                actions={workActions}
                board
                projects={boardProjects}
                personalChat={
                  hqWorktreeId ? (
                    <HqPlusNewChatMenu worktreeId={hqWorktreeId} align="end">
                      <button type="button" className="hqp-pill hqw-run-new">
                        {translate('auto.hqPlus.board.runNewChat', '+ chat')}
                      </button>
                    </HqPlusNewChatMenu>
                  ) : (
                    workNewChat
                  )
                }
                pinned={workPinned}
                newChat={workNewChat}
              />
            ) : null}
            {centerOverlay}
          </main>
        ) : (
          <main
            className="hqp-feed"
            aria-label={translate('auto.hqPlus.feed', 'Conversation with HQ')}
          >
            {feedBody}
            {centerOverlay}
          </main>
        )}

        <button
          type="button"
          className="hqp-resize"
          data-active={right.isResizing ? 'true' : undefined}
          aria-label={translate('auto.hqPlus.resizeRight', 'Resize the right panel')}
          onMouseDown={right.onResizeStart}
        >
          <i aria-hidden="true" />
        </button>
        <aside
          className="hqp-ctx"
          ref={right.containerRef}
          aria-label={translate('auto.hqPlus.panel', 'Session, Reports, Agents')}
        >
          {renderPanel(null)}
        </aside>
      </div>
      {linkPopover}
    </div>
  )
}

function waitingCount(counts: Map<string, number>, room: string | null): number {
  return room ? (counts.get(room) ?? 0) : [...counts.values()].reduce((sum, n) => sum + n, 0)
}

function statusOfGroup(group: string): HqPlusBadge | null {
  switch (group) {
    case 'needs':
      return { label: 'WAITS · YOU', tone: 'move' }
    case 'working':
      return { label: 'WORKING', tone: 'working' }
    case 'done':
      return { label: 'DONE', tone: 'done' }
    default:
      return null
  }
}
