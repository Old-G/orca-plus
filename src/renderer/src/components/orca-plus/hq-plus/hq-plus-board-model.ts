// Custom build (board-on-phone, owner 22.12): the Board worked out from its facts, once — the Mac's screen
// draws it and the publisher sends it to the phone.
import { hqChatRoleLeads, type HqChatRole } from '../../../../../shared/hq-chat-role'
import type { HqChatLinksResult } from '../../../../../shared/hq-chat-links'
import { HQ_PLUS_ANY_ROOM } from '../../../../../shared/hq-plus-log'
import { hqPlusTileOf } from '../../../../../shared/hq-plus-tile'
import type { HqLiveSession } from '../../../../../shared/hq-sessions'
import { readHqWaitingTags } from '../../../../../shared/hq-waiting-tags'
import type { HqProjectPage } from '../../../../../shared/hq-project-pages'
import type { HqSpace } from '../../../../../shared/hq-spaces'
import type { PulseWaiting } from '../../../../../shared/pulse-types'
import { hqChatLeadRoleByName, type HqChatItem } from '../hq/hq-chat-list'
import type { HqPlusOtherWait } from './HqPlusSideQueues'
import type { HqPlusWorkActions } from './HqPlusWork'
import { hqPlusBoardChats, hqPlusBoardSessions } from './hq-plus-board-chats'
import { hqPlusBoardProjects, type BoardProject } from './hq-plus-board-projects'
import { hqPlusChatTree } from './hq-plus-chat-tree'
import {
  hqPlusLooseRows,
  hqPlusWorkView,
  type HqPlusWorkModel,
  type HqPlusWorkRun
} from './hq-plus-work-view'

export type HqPlusLeadPlan = NonNullable<HqChatLinksResult['leadTitles']>[number]
type Sessions = ReadonlyMap<string, HqLiveSession>

const sessionOf = (item: HqChatItem): string | null =>
  item.kind === 'chat' ? item.tab.entityId : null

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

export function hqPlusRunCount(run: HqPlusWorkRun): string {
  const workers = run.rows.filter((row) => row.depth > 0 && !row.earlier).length
  return workers ? plural(workers, 'worker', 'workers') : plural(run.counts.chats, 'chat', 'chats')
}

/** Each project's room: the rooms' own lists win over the rooms of its journal rows. */
export function hqPlusRoomOfProject(
  spaces: readonly HqSpace[],
  activity: readonly { workspace: string; project: string }[]
): Map<string, string> {
  const slugs = new Set(spaces.map((space) => space.slug))
  const rooms = new Map<string, string>()
  // Why: a room's projects.yaml may name fewer projects than its journal rows place there.
  for (const row of activity) {
    if (slugs.has(row.workspace)) {
      rooms.set(row.project, row.workspace)
    }
  }
  for (const space of spaces) {
    for (const project of space.projects) {
      rooms.set(project, space.slug)
    }
  }
  return rooms
}

export function hqPlusRoomOfRepo(
  pages: readonly HqProjectPage[],
  spaces: readonly HqSpace[],
  roomOfProject: ReadonlyMap<string, string>
): Map<string, string> {
  const rooms = new Map<string, string>()
  for (const page of pages) {
    const room = roomOfProject.get(page.slug)
    if (room) {
      rooms.set(page.repoId, room)
    }
  }
  for (const space of spaces) {
    for (const id of space.repoIds) {
      rooms.set(id, space.slug)
    }
  }
  return rooms
}

/** The plans' leads, each only while its session is in the plan's room. */
export function hqPlusLeadPlans(
  links: HqChatLinksResult | null,
  sessions: Sessions,
  room: string | null
): Map<string, HqPlusLeadPlan> {
  const plans = new Map<string, HqPlusLeadPlan>()
  for (const plan of links?.leadTitles ?? []) {
    const { sessionId, workspace } = plan
    if (
      sessions.get(sessionId)?.workspace === workspace &&
      (!room || room === workspace || workspace === HQ_PLUS_ANY_ROOM)
    ) {
      plans.set(sessionId, plan)
    }
  }
  return plans
}

export function hqPlusActivePlans(plans: ReadonlyMap<string, HqPlusLeadPlan>): Set<string> {
  return new Set([...plans].flatMap(([id, plan]) => (plan.displayOnly ? [] : [id])))
}

// Custom build (hq-chat-roles): the role a listed chat was launched with.
// Custom build (hq-lead-always-shown): a lead launched without a role is known by its «LEAD ·» name.
export function hqPlusRoleOf(
  item: HqChatItem,
  sessions: Sessions,
  activePlans: ReadonlySet<string>
): HqChatRole | null {
  const id = sessionOf(item)
  if (id !== null && activePlans.has(id)) {
    return 'lead'
  }
  return (id !== null && sessions.get(id)?.role) || hqChatLeadRoleByName(item)
}

/** Whom each chat waits on, oldest first. */
export function hqPlusWaitsOnThem(
  waits: readonly PulseWaiting[],
  names: ReadonlyMap<string, string>
): HqPlusOtherWait[] {
  return waits
    .filter((wait) => wait.direction === 'on-them')
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((wait) => {
      const tags = readHqWaitingTags(wait.detail)
      return {
        id: wait.id,
        who: (wait.personId ? names.get(wait.personId) : null) ?? null,
        title: wait.title,
        detail: tags.text,
        rawDetail: wait.detail,
        task: tags.task,
        snoozedUntil: tags.snoozedUntil,
        checked: tags.checked,
        link: wait.sourceRef,
        project: wait.project,
        at: wait.createdAt,
        sessionId: wait.agentSessionId ?? null
      }
    })
}

// Kept for the app's life, so the Mac's board and the phone's list the leads in one order.
const runOrders = new Map<string, string[]>()

export function hqPlusWorkModelOf({
  layout,
  items,
  room,
  roomOfRepo,
  links,
  sessions,
  dayStart,
  roleOf,
  activePlans
}: {
  layout: 'work' | 'board' | 'metro'
  items: readonly HqChatItem[]
  room: string | null
  roomOfRepo: ReadonlyMap<string, string>
  links: HqChatLinksResult | null
  sessions: readonly HqLiveSession[]
  dayStart: number
  roleOf: (item: HqChatItem) => HqChatRole | null
  activePlans: ReadonlySet<string>
}): HqPlusWorkModel {
  // Custom build (hq-plus-board-any-room, lead 03.12): a Lead's workers by chat links, in any room.
  const board = layout === 'board'
  const isLead = (item: HqChatItem): boolean => hqChatRoleLeads(roleOf(item))
  const isProjectLead = board ? (item: HqChatItem) => roleOf(item) === 'lead' : undefined
  const chats = hqPlusBoardChats({ isLead, isProjectLead, items, room, roomOfRepo, links })
  const orderKey = `${layout}:${room ?? ''}`
  const view = hqPlusWorkView({
    tree: hqPlusChatTree(chats, links, isLead, isProjectLead),
    links,
    sessions: hqPlusBoardSessions({
      sessions,
      room,
      isProjectLead: board
        ? (session) => session.role === 'lead' || activePlans.has(session.sessionId)
        : undefined,
      boardSessionIds: new Set(
        chats.flatMap((item) => (item.kind === 'chat' ? [item.tab.entityId] : []))
      ),
      links
    }),
    since: dayStart,
    chats,
    order: runOrders.get(orderKey) ?? []
  })
  runOrders.set(
    orderKey,
    view.runs.map((run) => run.key)
  )
  // T5f: the board also lists the chats no lead's block holds.
  return board ? { ...view, loose: hqPlusLooseRows(view, chats) } : view
}

export type HqPlusBoardReaders = Pick<
  HqPlusWorkActions,
  'slugOf' | 'colorOf' | 'tileOf' | 'nameOf' | 'waitOf'
> &
  Required<
    Pick<
      HqPlusWorkActions,
      'activePlanOf' | 'planTitleOf' | 'leadLabelOf' | 'isWaiting' | 'ownerWaitOf' | 'draftOf'
    >
  >

/** What the board reads about a chat: its project, plan, waits and unsent words. */
export function hqPlusBoardReaders({
  projects,
  slugOfRepo,
  tileFamilies,
  colorFor,
  plans,
  activePlans,
  sessions,
  waits,
  waitsOnThem,
  draftOfKey
}: {
  projects: readonly BoardProject[] | undefined
  slugOfRepo: ReadonlyMap<string, string>
  tileFamilies: ReadonlySet<string>
  colorFor: (repoId: string) => string | null
  plans: ReadonlyMap<string, HqPlusLeadPlan>
  activePlans: ReadonlySet<string>
  sessions: Sessions
  waits: readonly PulseWaiting[]
  waitsOnThem: readonly HqPlusOtherWait[]
  draftOfKey: ReadonlyMap<string, string>
}): HqPlusBoardReaders {
  const leadProjects = new Map(
    projects?.flatMap((project) =>
      project.runs.flatMap((run) => (run.hub ? [[run.hub.key, project] as const] : []))
    )
  )
  const slugOf = (item: HqChatItem): string =>
    leadProjects.get(item.key)?.slug ?? slugOfRepo.get(item.repoId) ?? item.projectName
  const colorOf = (item: HqChatItem): string | null =>
    colorFor(leadProjects.get(item.key)?.repoId ?? item.repoId)
  const planOf = (item: HqChatItem): HqPlusLeadPlan | undefined => plans.get(sessionOf(item) ?? '')
  return {
    slugOf,
    colorOf,
    tileOf: (item) => ({
      letters: hqPlusTileOf(slugOf(item), tileFamilies),
      color: colorOf(item)
    }),
    nameOf: (id) => plans.get(id)?.title || sessions.get(id)?.name || null,
    activePlanOf: (item) => activePlans.has(sessionOf(item) ?? ''),
    planTitleOf: (item) => planOf(item)?.title,
    leadLabelOf: (item) => planOf(item)?.label ?? leadProjects.get(item.key)?.name,
    isWaiting: (item) => sessions.get(sessionOf(item) ?? '')?.state === 'waiting',
    ownerWaitOf: (item) => {
      const id = sessionOf(item)
      return id === null
        ? undefined
        : waits.find((wait) => wait.direction === 'on-me' && wait.agentSessionId === id)?.title
    },
    waitOf: (item) => {
      const id = sessionOf(item)
      return id === null ? null : (waitsOnThem.find((wait) => wait.sessionId === id) ?? null)
    },
    draftOf: (item) => draftOfKey.get(item.key) ?? null
  }
}

export type HqPlusBoardFacts = {
  room: string | null
  items: readonly HqChatItem[]
  roomOfRepo: ReadonlyMap<string, string>
  links: HqChatLinksResult | null
  sessions: readonly HqLiveSession[]
  waits: readonly PulseWaiting[]
  names: ReadonlyMap<string, string>
  repos: readonly { id: string; displayName: string }[]
  slugOfRepo: ReadonlyMap<string, string>
  hqRepoId: string | undefined
  tileFamilies: ReadonlySet<string>
  colorFor: (repoId: string) => string | null
  draftOfKey: ReadonlyMap<string, string>
  dayStart: number
}

/** The whole Board of one room, from its facts. */
export function hqPlusBoardOf(facts: HqPlusBoardFacts): {
  model: HqPlusWorkModel
  projects: BoardProject[]
  readers: HqPlusBoardReaders
} {
  const { room, items, roomOfRepo, links, sessions, repos, slugOfRepo } = facts
  const byId = new Map(sessions.map((session) => [session.sessionId, session]))
  const plans = hqPlusLeadPlans(links, byId, room)
  const activePlans = hqPlusActivePlans(plans)
  const model = hqPlusWorkModelOf({
    layout: 'board',
    items,
    room,
    roomOfRepo,
    links,
    sessions,
    dayStart: facts.dayStart,
    roleOf: (item) => hqPlusRoleOf(item, byId, activePlans),
    activePlans
  })
  const projects = hqPlusBoardProjects({
    repos,
    hqRepoId: facts.hqRepoId,
    aliases: links?.projectAliases,
    parts: links?.projectParts,
    slugs: slugOfRepo,
    labels: links?.projectLabels,
    plans,
    sessions: byId,
    runs: model.runs,
    room,
    roomOfRepo
  })
  const readers = hqPlusBoardReaders({
    projects,
    slugOfRepo,
    tileFamilies: facts.tileFamilies,
    colorFor: facts.colorFor,
    plans,
    activePlans,
    sessions: byId,
    waits: facts.waits,
    waitsOnThem: hqPlusWaitsOnThem(facts.waits, facts.names),
    draftOfKey: facts.draftOfKey
  })
  return { model, projects, readers }
}
