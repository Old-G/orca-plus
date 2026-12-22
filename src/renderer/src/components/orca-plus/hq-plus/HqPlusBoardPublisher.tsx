// Custom build (board-on-phone, owner 22.12): keeps the Mac's copy of HQ+'s Board fresh for the phone,
// whichever screen the Mac shows and while its window is hidden. Renders nothing; lives at the app root.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  chatSessionRuntime,
  leadSummaryOf
} from '@/components/native-chat/session/status/use-lead-summary'
import { readStructuredAgentSessionItem } from '@/runtime/native-chat/journal/structured-agent-session-journal-reads'
import { readStructuredChatName } from '@/runtime/native-chat/naming/structured-conversation-name'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { useAppStore } from '@/store'
import type { AgentSessionHistoryResult } from '../../../../../shared/agent-session/agent-session-wire'
import type { LeadSummary } from '../../../../../shared/agent-session/requests/lead-summary-pin'
import { HQ_BOARD_BEAT_MS, type HqBoardRoom } from '../../../../../shared/hq-board-wire'
import { isHqChatLinksResult, type HqChatLinksResult } from '../../../../../shared/hq-chat-links'
import { hqPlusDayStart } from '../../../../../shared/hq-plus-log'
import {
  isHqScreenStats,
  isHqSessionsResult,
  isPulsePeople,
  isPulseWaitings
} from '../../../../../shared/hq-plus-rpc-readers'
import { hqPlusTileFamilies } from '../../../../../shared/hq-plus-tile'
import type { HqLiveSession } from '../../../../../shared/hq-sessions'
import type { PulsePerson, PulseWaiting } from '../../../../../shared/pulse-types'
import { readPulseBellChange } from '../../../../../shared/pulse-bell-change'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqChatTitle } from '../hq/hq-chat-title'
import { findHqWorktreeId } from '../hq/hq-today-actions'
import { useHqChatList, useHqProjectColor } from '../hq/use-hq-chat-list'
import { useHqProjectPages } from '../hq/use-hq-project-pages'
import { useHqSpaces } from '../hq/use-hq-spaces'
import { hqPlusBoardOf } from './hq-plus-board-model'
import { hqPlusRoomOfProject, hqPlusRoomOfRepo } from './hq-plus-board-rooms'
import { hqPlusBoardWireRoom } from './hq-plus-board-wire-build'
import { hqPlusReadsFor, type HqPlusRead } from './hq-plus-data-reads'
import { useHqPlusDraftChats } from './use-hq-plus-drafts'
import { hqPlusLastAssistantText } from './use-hq-plus-last-reply'

const PUBLISH_GAP_MS = 5_000
const READ_GAP_MS = 30_000
const HOST_GAP_MS = 60_000
const STATS_MS = 60 * 60_000
const TAIL_ITEMS = 40
const REPLY_READS_AT_ONCE = 4
const BOARD_READS: readonly HqPlusRead[] = ['chatLinks', 'sessions', 'waits', 'people']

type HostFacts = {
  links: Map<string | null, HqChatLinksResult>
  sessions: HqLiveSession[]
  waits: PulseWaiting[]
  people: PulsePerson[]
  activity: readonly { workspace: string; project: string }[]
}

async function call(method: string, params?: Record<string, unknown>): Promise<unknown> {
  const response = await window.api.runtime.call(params ? { method, params } : { method })
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  return response.result
}

/** Each chat's whole newest answer and each lead's whole summary, reread only when they move. */
class ChatTexts {
  private readonly replies = new Map<string, { at: number; readAt: number; text: string | null }>()
  private readonly summaries = new Map<string, { itemId: string; text: string }>()

  reply(sessionId: string | null): string | null {
    return (sessionId && this.replies.get(sessionId)?.text) || null
  }

  summary(sessionId: string | null): LeadSummary | undefined {
    const summary = sessionId ? leadSummaryOf(sessionId) : undefined
    const whole = sessionId ? this.summaries.get(sessionId) : undefined
    return summary && whole?.itemId === summary.itemId ? { ...summary, text: whole.text } : summary
  }

  async refresh(items: readonly HqChatItem[]): Promise<void> {
    const now = Date.now()
    const sessions = new Map<string, HqChatItem>()
    for (const item of items) {
      const sessionId = chatSession(item)
      if (sessionId) {
        sessions.set(sessionId, item)
      }
    }
    for (const kept of [this.replies, this.summaries]) {
      for (const sessionId of kept.keys()) {
        if (!sessions.has(sessionId)) {
          kept.delete(sessionId)
        }
      }
    }
    const due = [...sessions].filter(([sessionId, item]) => {
      const held = this.replies.get(sessionId)
      return (
        !held ||
        (held.at !== item.sortAt &&
          (item.group !== 'working' || now - held.readAt >= READ_GAP_MS)) ||
        (held.text === null && now - held.readAt >= HQ_BOARD_BEAT_MS)
      )
    })
    for (let at = 0; at < due.length; at += REPLY_READS_AT_ONCE) {
      await Promise.all(
        due.slice(at, at + REPLY_READS_AT_ONCE).map(async ([sessionId, item]) => {
          const text = await callStructuredAgentSession<AgentSessionHistoryResult>(
            chatSessionRuntime(sessionId),
            'agentSession.history',
            { sessionId, direction: 'tail', limit: TAIL_ITEMS }
          ).then(
            (result) => hqPlusLastAssistantText(result.page.items),
            () => null
          )
          this.replies.set(sessionId, { at: item.sortAt, readAt: now, text })
        })
      )
    }
    for (const sessionId of sessions.keys()) {
      const itemId = leadSummaryOf(sessionId)?.itemId
      if (itemId && this.summaries.get(sessionId)?.itemId !== itemId) {
        const text = await readStructuredAgentSessionItem(
          chatSessionRuntime(sessionId),
          sessionId,
          itemId
        ).then(
          (item) => hqPlusLastAssistantText([item]),
          () => null
        )
        if (text) {
          this.summaries.set(sessionId, { itemId, text })
        }
      }
    }
  }
}

const chatSession = (item: HqChatItem): string | null =>
  item.kind === 'chat' && item.tab.contentType === 'agent-session'
    ? item.tab.entityId || null
    : null

function titleOf(item: HqChatItem, generatedTitles: boolean): string {
  const sessionId = item.kind === 'chat' ? item.tab.entityId : null
  const name = sessionId
    ? readStructuredChatName(
        getStructuredAgentSessionStatusFeed(chatSessionRuntime(sessionId)),
        sessionId
      )
    : null
  return hqChatTitle(item, name, generatedTitles)
}

function Publisher(): null {
  const { items } = useHqChatList()
  const { spaces } = useHqSpaces()
  const pages = useHqProjectPages()
  const drafts = useHqPlusDraftChats(items)
  const colorFor = useHqProjectColor()
  const repos = useAppStore((state) => state.repos)
  const generatedTitles = useAppStore((state) => state.settings?.tabAutoGenerateTitle === true)
  const hqWorktreeId = useAppStore((state) =>
    findHqWorktreeId(state.settings?.hqPath, state.repos, state.worktreesByRepo)
  )
  const host = useRef<HostFacts | null>(null)
  const texts = useRef<ChatTexts | null>(null)
  const sent = useRef({ body: '', at: 0 })

  const build = useCallback((): HqBoardRoom[] => {
    const read = host.current
    const chats = texts.current
    if (!read || !chats || pages.status === 'loading') {
      return []
    }
    const list = pages.status === 'ready' ? pages.pages : []
    const now = Date.now()
    const roomOfRepo = hqPlusRoomOfRepo(list, spaces, hqPlusRoomOfProject(spaces, read.activity))
    const shared = {
      items,
      roomOfRepo,
      sessions: read.sessions,
      waits: read.waits,
      names: new Map(read.people.map((person) => [person.id, person.name])),
      repos,
      slugOfRepo: new Map(list.map((page) => [page.repoId, page.slug])),
      hqRepoId: hqWorktreeId ? getRepoIdFromWorktreeId(hqWorktreeId) : undefined,
      tileFamilies: hqPlusTileFamilies([
        ...list.map((page) => page.slug),
        ...repos.map((repo) => repo.displayName)
      ]),
      colorFor,
      draftOfKey: new Map(drafts.map((draft) => [draft.item.key, draft.text])),
      dayStart: hqPlusDayStart(now)
    }
    const reads = {
      titleOf: (item: HqChatItem) => titleOf(item, generatedTitles),
      replyOf: (item: HqChatItem) => chats.reply(chatSession(item)),
      summaryOf: (item: HqChatItem) => chats.summary(chatSession(item))
    }
    return [null, ...spaces.map((space) => space.slug)].flatMap((room) => {
      const links = read.links.get(room)
      return links
        ? [
            hqPlusBoardWireRoom({
              room,
              ...hqPlusBoardOf({ ...shared, room, links }),
              reads,
              now
            })
          ]
        : []
    })
  }, [items, spaces, pages, drafts, colorFor, repos, generatedTitles, hqWorktreeId])

  const latest = useRef({ build, items, rooms: spaces })
  useLayoutEffect(() => {
    latest.current = { build, items, rooms: spaces }
  }, [build, items, spaces])

  const schedule = useRef<() => void>(() => undefined)
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout> | null = null
    let publishing = false
    let again = false
    const publish = async (): Promise<void> => {
      publishing = true
      try {
        texts.current ??= new ChatTexts()
        await texts.current.refresh(latest.current.items)
        const rooms = live ? latest.current.build() : []
        const now = Date.now()
        const body = JSON.stringify(rooms)
        if (
          rooms.length &&
          (body !== sent.current.body || now - sent.current.at >= HQ_BOARD_BEAT_MS)
        ) {
          await window.api.hqProjects.publishBoard?.({ computedAt: now, rooms })
          sent.current = { body, at: now }
        }
      } catch (error) {
        console.warn('[hq-board] publish failed', error)
      } finally {
        publishing = false
        if (again) {
          again = false
          schedule.current()
        }
      }
    }
    schedule.current = () => {
      if (publishing) {
        again = true
      } else if (live && !timer) {
        timer = setTimeout(() => {
          timer = null
          void publish()
        }, PUBLISH_GAP_MS)
      }
    }
    schedule.current()
    // Why: ages turn a quiet chat's status without any write.
    const tick = setInterval(() => schedule.current(), 60_000)
    return () => {
      live = false
      clearInterval(tick)
      if (timer) {
        clearTimeout(timer)
      }
    }
  }, [])
  useEffect(() => schedule.current(), [build])

  const roomKey = useMemo(() => spaces.map((space) => space.slug).join('\n'), [spaces])
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout> | null = null
    let running = false
    let startedAt = 0
    let statsAt = 0
    let linksAt = 0
    let linkedChats = new Set<string>()
    const pending = new Set<HqPlusRead>(BOARD_READS)
    const drain = async (): Promise<void> => {
      running = true
      startedAt = Date.now()
      const reads = new Set(pending)
      pending.clear()
      const next: HostFacts = host.current ?? {
        links: new Map(),
        sessions: [],
        waits: [],
        people: [],
        activity: []
      }
      let whole = true
      const read = async (name: HqPlusRead, run: () => Promise<void>): Promise<void> => {
        if (!reads.has(name)) {
          return
        }
        try {
          await run()
        } catch {
          whole = false
          pending.add(name)
        }
      }
      await Promise.all([
        read('sessions', async () => {
          const value = await call('hq.sessions')
          if (isHqSessionsResult(value)) {
            next.sessions = value.sessions
          }
        }),
        read('waits', async () => {
          const value = await call('pulse.listWaitings', { status: 'open' })
          if (isPulseWaitings(value)) {
            next.waits = value
          }
        }),
        read('people', async () => {
          const value = await call('pulse.listPeople')
          if (isPulsePeople(value)) {
            next.people = value
          }
        }),
        read('chatLinks', async () => {
          const known = next.links.get(null)
          const chats = new Set(latest.current.items.map((item) => item.key))
          // Why: the links take the host up to 1.7 s, and only a new chat or a handoff changes them.
          const linksDue =
            !known ||
            startedAt - linksAt >= HQ_BOARD_BEAT_MS ||
            [...chats].some((key) => !linkedChats.has(key))
          const readRoom = async (room: string | null, titlesOnly: boolean) => {
            const value = await call('hq.chatLinks', { leadTitleRoom: room, titlesOnly })
            if (!isHqChatLinksResult(value)) {
              throw new Error('unreadable chat links')
            }
            return value
          }
          const all = await readRoom(null, !linksDue)
          const { links, continues } = linksDue ? all : known
          next.links.set(null, { ...all, links, continues })
          if (linksDue) {
            linksAt = startedAt
            linkedChats = chats
          }
          // Why one by one: project names on the Board depend on the room asked for.
          for (const room of roomKey ? roomKey.split('\n') : []) {
            next.links.set(room, { ...(await readRoom(room, true)), links, continues })
          }
        }),
        startedAt - statsAt >= STATS_MS
          ? call('hq.screenStats', {}).then(
              (value) => {
                if (isHqScreenStats(value)) {
                  next.activity = value.activity
                  statsAt = startedAt
                }
              },
              () => undefined
            )
          : undefined
      ])
      running = false
      if (!live) {
        return
      }
      // Why: a first board built on a failed read would show working chats with no lead or no wait.
      if (whole || host.current) {
        host.current = next
        schedule.current()
      }
      if (pending.size) {
        arm()
      }
    }
    const arm = (): void => {
      if (live && !running && !timer) {
        timer = setTimeout(
          () => {
            timer = null
            void drain()
          },
          Math.max(0, startedAt + HOST_GAP_MS - Date.now())
        )
      }
    }
    const ask = (reads: readonly HqPlusRead[]): void => {
      for (const read of reads) {
        if (BOARD_READS.includes(read)) {
          pending.add(read)
        }
      }
      if (pending.size) {
        arm()
      }
    }
    arm()
    const unsubscribe = window.api.pulseBell.onChanged((raw: unknown) =>
      ask(hqPlusReadsFor(readPulseBellChange(raw)))
    )
    const beat = setInterval(() => ask(BOARD_READS), HQ_BOARD_BEAT_MS)
    return () => {
      live = false
      unsubscribe()
      clearInterval(beat)
      if (timer) {
        clearTimeout(timer)
      }
    }
  }, [roomKey])
  return null
}

export function HqPlusBoardPublisher(): React.JSX.Element | null {
  // Why: a paired web client is a reader; only the Mac's own window owns the board.
  return isWebClientLocation() ? null : <Publisher />
}
