// Custom build (board-on-phone, owner 22.12): keeps the Mac's copy of HQ+'s Board fresh for the phone,
// whichever screen the Mac shows and while its window is hidden. Renders nothing; lives at the app root.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { chatSessionRuntime } from '@/components/native-chat/session/status/use-lead-summary'
import { readStructuredChatName } from '@/runtime/native-chat/naming/structured-conversation-name'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { useAppStore } from '@/store'
import { HQ_BOARD_BEAT_MS, type HqBoardRoom } from '../../../../../shared/hq-board-wire'
import { hqPlusDayStart } from '../../../../../shared/hq-plus-log'
import { hqPlusTileFamilies } from '../../../../../shared/hq-plus-tile'
import { readPulseBellChange } from '../../../../../shared/pulse-bell-change'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqChatTitle } from '../hq/hq-chat-title'
import { findHqWorktreeId } from '../hq/hq-today-actions'
import { useHqChatList, useHqProjectColor } from '../hq/use-hq-chat-list'
import { useHqProjectPages } from '../hq/use-hq-project-pages'
import { useHqSpaces } from '../hq/use-hq-spaces'
import { ChatTexts, chatSession } from './hq-plus-board-chat-texts'
import { BoardHostReads } from './hq-plus-board-host-reads'
import { hqPlusBoardOf, hqPlusWorkOf } from './hq-plus-board-model'
import { hqPlusRoomOfProject, hqPlusRoomOfRepo } from './hq-plus-board-rooms'
import { hqPlusBoardWireRoom, hqPlusWorkWireRoom } from './hq-plus-board-wire-build'
import { hqPlusReadsFor } from './hq-plus-data-reads'
import { hqPlusSessionDrafts, useHqPlusDraftChats } from './use-hq-plus-drafts'

const PUBLISH_GAP_MS = 5_000
const HOST_GAP_MS = 60_000

async function call(method: string, params?: Record<string, unknown>): Promise<unknown> {
  const response = await window.api.runtime.call(params ? { method, params } : { method })
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  return response.result
}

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

/** A Work that fails to build must not keep the Board from the phone. */
function workOrNone(build: () => HqBoardRoom['work']): HqBoardRoom['work'] {
  try {
    return build()
  } catch (error) {
    console.warn('[hq-board] work failed', error)
    return undefined
  }
}

function Publisher(): null {
  const { items } = useHqChatList()
  const { spaces } = useHqSpaces()
  const pages = useHqProjectPages(HQ_BOARD_BEAT_MS)
  const drafts = useHqPlusDraftChats(items)
  const colorFor = useHqProjectColor()
  const repos = useAppStore((state) => state.repos)
  const generatedTitles = useAppStore((state) => state.settings?.tabAutoGenerateTitle === true)
  const hqWorktreeId = useAppStore((state) =>
    findHqWorktreeId(state.settings?.hqPath, state.repos, state.worktreesByRepo)
  )
  const host = useRef<BoardHostReads | null>(null)
  const texts = useRef<ChatTexts | null>(null)
  const sent = useRef({ body: '', at: 0 })

  const build = useCallback((): HqBoardRoom[] => {
    const read = host.current?.facts
    const chats = texts.current
    // Why not on an error: without the pages, leads and chats land in the wrong project or room.
    if (!read || !chats || pages.status === 'loading' || pages.status === 'error') {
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
    const repoOfSlug = new Map(list.map((page) => [page.slug, page.repoId]))
    const sessionDrafts = hqPlusSessionDrafts()
    const work = {
      reads,
      now,
      colorOfProject: (slug: string | null) => {
        const repoId = slug ? repoOfSlug.get(slug) : undefined
        return repoId ? colorFor(repoId) : null
      },
      draftOfSession: (sessionId: string) => sessionDrafts.get(sessionId) ?? null
    }
    return [null, ...spaces.map((space) => space.slug)].flatMap((room) => {
      const links = read.links.get(room)
      if (!links) {
        return []
      }
      const facts = { ...shared, room, links }
      return [
        {
          ...hqPlusBoardWireRoom({ room, ...hqPlusBoardOf(facts), reads, now }),
          work: workOrNone(() => hqPlusWorkWireRoom({ ...work, ...hqPlusWorkOf(facts) }))
        }
      ]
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
    const reads = (host.current ??= new BoardHostReads(call))
    const drain = async (): Promise<void> => {
      running = true
      startedAt = Date.now()
      await reads.read(roomKey ? roomKey.split('\n') : [], startedAt)
      running = false
      if (live) {
        schedule.current()
        arm()
      }
    }
    const arm = (): void => {
      if (live && !running && !timer && reads.waiting) {
        timer = setTimeout(
          () => {
            timer = null
            void drain()
          },
          Math.max(0, startedAt + HOST_GAP_MS - Date.now())
        )
      }
    }
    reads.ask()
    arm()
    const unsubscribe = window.api.pulseBell.onChanged((raw: unknown) => {
      reads.ask(hqPlusReadsFor(readPulseBellChange(raw)))
      arm()
    })
    // Why each minute: a lead's change need not ring a bell the links listen to.
    const links = setInterval(() => {
      reads.ask(['chatLinks'])
      arm()
    }, HOST_GAP_MS)
    const beat = setInterval(() => {
      reads.ask()
      arm()
    }, HQ_BOARD_BEAT_MS)
    return () => {
      live = false
      unsubscribe()
      clearInterval(links)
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
