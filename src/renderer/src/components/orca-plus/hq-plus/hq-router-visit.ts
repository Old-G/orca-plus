import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import type { HqSpace } from '../../../../../shared/hq-spaces'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { isRepoOnCatalogHost } from '#shared/execution-host/execution-host'
import { hqPlusRouterCards, type HqPlusRouterEntry } from './hq-plus-router'

export type RouterTarget = Pick<
  PulseInboxItem,
  'id' | 'kind' | 'createdAt' | 'refId' | 'title' | 'body' | 'engine'
> & {
  room: string | null
  project: string | null
}

type Scope = {
  room: string | null
  spaces: readonly Pick<HqSpace, 'repoIds' | 'slug' | 'projects'>[]
  repos: readonly ({ id: string } & Parameters<typeof isRepoOnCatalogHost>[0])[]
  manual: boolean
}

export function selectedRoute(
  target: RouterTarget,
  items: readonly PulseInboxItem[],
  scope: Scope
): HqPlusRouterEntry | null {
  if (
    target.room !== scope.room ||
    !target.refId ||
    items.filter((item) => item.id === target.id).length !== 1
  ) {
    return null
  }
  const entry = hqPlusRouterCards(items, scope.manual).find((card) => card.item.id === target.id)
  if (!entry) {
    return null
  }
  const { item } = entry
  if (
    item.kind !== target.kind ||
    item.refId !== target.refId ||
    item.createdAt !== target.createdAt ||
    item.title !== target.title ||
    item.body !== target.body ||
    JSON.stringify(item.engine) !== JSON.stringify(target.engine)
  ) {
    return null
  }
  const intake = 'intake' in entry ? entry.intake : null
  if (intake?.sent || intake?.taken || intake?.deliveryPending) {
    return null
  }
  const workspace = 'reply' in entry ? entry.reply.worktreeId : intake?.route?.worktreeId
  const ids = new Set(
    [intake?.repoId, intake?.route?.repoId, workspace && getRepoIdFromWorktreeId(workspace)].filter(
      Boolean
    )
  )
  for (const id of ids) {
    const matches = scope.repos.filter((repo) => repo.id === id)
    if (matches.length !== 1 || !isRepoOnCatalogHost(matches[0])) {
      return null
    }
  }
  if (scope.room) {
    const assigned = scope.spaces.filter((space) => space.repoIds.some((id) => ids.has(id)))
    const owners = assigned.length
      ? assigned
      : scope.spaces.filter((space) => target.project && space.projects.includes(target.project))
    if (owners.length !== 1 || owners[0].slug !== scope.room) {
      return null
    }
  }
  return entry
}

// A late successful read must not restore a card that changed or disappeared.
export function followRoute(
  read: () => Promise<HqPlusRouterEntry | null>,
  publish: (card: HqPlusRouterEntry | null) => void
) {
  let generation = 0
  let stopped = false
  const refresh = async () => {
    if (stopped) {
      return
    }
    const mine = ++generation
    const card = await read().catch(() => null)
    if (!stopped && mine === generation) {
      if (!card) {
        stopped = true
      }
      publish(card)
    }
  }
  return {
    refresh,
    stop: () => {
      stopped = true
    }
  }
}
