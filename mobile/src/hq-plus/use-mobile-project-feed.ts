import { useCallback, useMemo, useState } from 'react'
import { hqPlusMatchesSearch } from '../../../src/shared/hq-plus-feed-filter'
import { hqPlusDayStart, type HqPlusCard } from '../../../src/shared/hq-plus-log'
import {
  hqPlusProjectFeed,
  type HqPlusProjectFilter
} from '../../../src/shared/hq-plus-project-cards'
import { HQ_DEFERRED_KIND } from '../../../src/shared/hq-morning-briefing'
import { hqPlusPhoneFeed, hqPlusPhoneRoomOf } from './hq-plus-phone-feed'
import { hqpWordsByDraft } from './hqp-card-settling'
import type { HqpWeWait } from './MobileHqPlusDrawer'
import { hqPlusPhoneProjectInput } from './hq-plus-phone-projects'
import type { HqPlusPhoneData } from './use-hq-plus-phone-data'

export function useMobileProjectFeed(
  data: HqPlusPhoneData,
  activeRoom: string | null,
  filter: HqPlusProjectFilter,
  search: string | null,
  now: number
) {
  const spaces = data.spaces
  // Why: the Board's own read has neither the router's lines nor what was sent today.
  const read = data.day ?? data.feed
  const names = useMemo(
    () => new Map((data.pulse?.people ?? []).map((person) => [person.id, person.name])),
    [data.pulse]
  )
  const feed = useMemo(
    () =>
      hqPlusPhoneFeed({
        feed: read,
        spaces,
        chats: data.chats,
        room: activeRoom,
        // Why: the project cards take the chip; the rows come unfiltered.
        filter: 'all',
        query: '',
        personName: (id) => names.get(id) ?? null,
        now
      }),
    [read, spaces, data.chats, activeRoom, names, now]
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
  const feedOf = useCallback(
    (chip: HqPlusProjectFilter) =>
      hqPlusProjectFeed({
        ...projectInput,
        filter: chip,
        search: search?.trim()
          ? {
              query: search,
              matches: (item) => hqPlusMatchesSearch(item, search, (id) => names.get(id) ?? null)
            }
          : null
      }),
    [projectInput, search, names]
  )
  const projects = useMemo(() => feedOf(filter), [feedOf, filter])
  // Why its own: the Board's blocks do not follow the Feed's chip.
  const dock = useMemo(
    () => (filter === 'all' ? projects : feedOf('all')),
    [projects, feedOf, filter]
  )
  const openAt = data.feed?.now
  const day = useMemo(
    () => (data.day && openAt !== undefined ? { feed: data.day, openAt } : null),
    [data.day, openAt]
  )
  const [wordsOf] = useState(hqpWordsByDraft)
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
    roomOfProject,
    roomChats,
    weWait,
    projectInput,
    projects,
    column: {
      dock,
      day,
      wordsOf,
      activity: data.day ? feed.all : data.dayFailed ? 'failed' : 'loading'
    } as const,
    deferred,
    colorByProject
  }
}
