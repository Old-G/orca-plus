import { useCallback, useEffect, useMemo } from 'react'
import { hqPlusMatchesSearch } from '../../../src/shared/hq-plus-feed-filter'
import { hqPlusDayStart, type HqPlusCard } from '../../../src/shared/hq-plus-log'
import { hqPlusProjectFeed } from '../../../src/shared/hq-plus-project-cards'
import { HQ_DEFERRED_KIND } from '../../../src/shared/hq-morning-briefing'
import { hqPlusPhoneFeed, hqPlusPhoneRoomOf } from './hq-plus-phone-feed'
import { useHqpCardSettling, type HqpCardSettling } from './hqp-card-settling'
import type { HqpWeWait } from './MobileHqPlusDrawer'
import { hqPlusPhoneProjectInput } from './hq-plus-phone-projects'
import type { HqPlusPhoneData } from './use-hq-plus-phone-data'

export function useMobileProjectFeed(
  data: HqPlusPhoneData,
  activeRoom: string | null,
  search: string | null,
  now: number,
  settling: HqpCardSettling
) {
  const spaces = data.spaces
  // Why: the Board's own read has neither the router's lines nor what was sent today.
  const read = data.day ?? data.feed
  const names = useMemo(
    () => new Map((data.pulse?.people ?? []).map((person) => [person.id, person.name])),
    [data.pulse]
  )
  const handoffs = data.feed?.continues
  const dayHandoffs = data.day?.continues
  useEffect(() => {
    settling.learnHandoffs([...(handoffs ?? []), ...(dayHandoffs ?? [])])
  }, [settling, handoffs, dayHandoffs])
  const moves = useHqpCardSettling(settling)
  const feed = useMemo(
    () =>
      hqPlusPhoneFeed({
        feed: read,
        spaces,
        chats: data.chats,
        room: activeRoom,
        now,
        hidden: (card) => settling.hidden(card)
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- moves: a card left or came back
    [read, spaces, data.chats, activeRoom, now, settling, moves]
  )
  const roomOfProject = useCallback(
    (project: string | null) => (project ? hqPlusPhoneRoomOf(spaces, { project }) : null),
    [spaces]
  )
  const roomChats = useMemo(
    () =>
      data.chats.filter(
        (chat) =>
          !activeRoom ||
          hqPlusPhoneRoomOf(spaces, { repoId: chat.repoId, project: chat.projectName }) ===
            activeRoom
      ),
    [data.chats, spaces, activeRoom]
  )
  const weWait = useMemo<HqpWeWait[]>(
    () =>
      (data.pulse?.waitings ?? [])
        .filter(
          (wait) =>
            wait.direction === 'on-them' &&
            (!activeRoom || roomOfProject(wait.project) === activeRoom)
        )
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((wait) => ({
          ...wait,
          who: wait.personId ? (names.get(wait.personId) ?? null) : null
        })),
    [data.pulse, activeRoom, roomOfProject, names]
  )
  // Custom build (hq-project-cards): the desktop's project cards from the phone's reads.
  const projectInput = useMemo(
    () =>
      hqPlusPhoneProjectInput({
        feed: read,
        spaces,
        room: activeRoom,
        shown: feed.shown,
        waits: weWait,
        chats: roomChats,
        since: hqPlusDayStart(now)
      }),
    [read, spaces, activeRoom, feed.shown, weWait, roomChats, now]
  )
  const projects = useMemo(
    () =>
      hqPlusProjectFeed({
        ...projectInput,
        filter: 'all',
        search: search?.trim()
          ? {
              query: search,
              matches: (item) => hqPlusMatchesSearch(item, search, (id) => names.get(id) ?? null)
            }
          : null
      }),
    [projectInput, search, names]
  )
  const openAt = data.feed?.now
  const day = useMemo(
    () => (data.day && openAt !== undefined ? { feed: data.day, openAt } : null),
    [data.day, openAt]
  )
  const deferred = useMemo(
    () =>
      feed.all.filter(
        (item): item is HqPlusCard =>
          item.kind === 'card' &&
          item.open &&
          item.inbox?.kind === HQ_DEFERRED_KIND &&
          (!activeRoom || item.room === activeRoom)
      ),
    [feed.all, activeRoom]
  )
  const colorByProject = useMemo(() => {
    const colors = new Map<string, string>()
    for (const chat of data.chats) {
      if (chat.color) {
        colors.set(chat.projectName, chat.color)
      }
    }
    return colors
  }, [data.chats])

  return {
    names,
    feed,
    roomChats,
    weWait,
    projectInput,
    projects,
    column: {
      dock: projects,
      day,
      leaving: feed.leaving,
      activity: data.day ? feed.all : data.dayFailed ? 'failed' : 'loading'
    } as const,
    deferred,
    colorByProject
  }
}
