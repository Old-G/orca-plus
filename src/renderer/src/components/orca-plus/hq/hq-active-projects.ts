// Custom build (hq-chats): the projects the owner works in now keep their latest chats on view in
// HQ after they are read, instead of sinking into Quiet with every older chat.
import { hqChatRoleLeads } from '../../../../../shared/hq-chat-role'
import { hqChatLeadRoleByName, type HqChatItem } from './hq-chat-list'

export const HQ_ACTIVE_PROJECT_WINDOW_MS = 3 * 24 * 60 * 60 * 1000
/** Why: the owner returns to a project within the day; anything worked in this recently stays, past the limit. */
export const HQ_ACTIVE_PROJECT_STAY_MS = 12 * 60 * 60 * 1000
export const HQ_ACTIVE_PROJECT_LIMIT = 4
/** Why: read chats of the last 12 hours stay as the project's history (owner, 21.10), up to this many;
 *  an older project shows only its latest chat. */
export const HQ_ACTIVE_PROJECT_CHATS = 5

export type HqActiveProject = {
  repoId: string
  projectName: string
  /** Kept by the owner, so it stays even after it goes quiet. */
  kept: boolean
  /** Its quiet chats of the last 12 hours (at most HQ_ACTIVE_PROJECT_CHATS), else its latest one. */
  items: HqChatItem[]
}

/** Projects with work in the last 12 hours (all of them), up to a few more from the last days, plus the
 *  kept ones, each with its quiet chats of the last 12 hours, else its latest one; `quiet` is what
 *  stays folded away. Chats that need the user, work or are unread keep their own groups above; a
 *  project with one there lists only its recent read chats here, so a finished sibling stays on view. */
export function splitHqActiveProjects(
  items: readonly HqChatItem[],
  keptRepoIds: readonly string[],
  now: number,
  /** Custom build (hq-marked-chats): chats listed elsewhere; they still count as activity. */
  hidden: ReadonlySet<string> = new Set(),
  /** Custom build (hq-lead-always-shown): an open lead or sub-lead chat, listed however quiet or old. */
  isLead: (item: HqChatItem) => boolean = (item) => hqChatRoleLeads(hqChatLeadRoleByName(item))
): { active: HqActiveProject[]; quiet: HqChatItem[] } {
  const lastActivity = new Map<string, number>()
  const names = new Map<string, string>()
  for (const item of items) {
    lastActivity.set(item.repoId, Math.max(lastActivity.get(item.repoId) ?? 0, item.sortAt))
    names.set(item.repoId, item.projectName)
  }
  const kept = new Set(keptRepoIds.filter((repoId) => names.has(repoId)))
  // Why (owner 10.12): a read lead sank among dozens of its project's quiet chats and looked closed.
  const leads = items.filter(
    (item) => item.group === 'quiet' && !hidden.has(item.key) && isLead(item)
  )
  const leadRepos = new Set(leads.map((item) => item.repoId))
  const recent = [...lastActivity]
    .filter(([repoId, at]) => !kept.has(repoId) && at >= now - HQ_ACTIVE_PROJECT_WINDOW_MS)
    .sort((a, b) => b[1] - a[1])
    .filter(
      ([, at], index) => index < HQ_ACTIVE_PROJECT_LIMIT || at >= now - HQ_ACTIVE_PROJECT_STAY_MS
    )
    .map(([repoId]) => repoId)
  const leadOnly = [...leadRepos].filter((repoId) => !kept.has(repoId) && !recent.includes(repoId))
  const order = [...kept, ...recent, ...leadOnly].sort(
    (a, b) => (lastActivity.get(b) ?? 0) - (lastActivity.get(a) ?? 0)
  )
  // Why: a project whose current chat shows above needs no stale chat here to stand for it.
  const busy = new Set(items.filter((item) => item.group !== 'quiet').map((item) => item.repoId))
  const shown = new Set<string>()
  const active: HqActiveProject[] = []
  for (const repoId of order) {
    const quietChats = items
      .filter((item) => item.repoId === repoId && item.group === 'quiet' && !hidden.has(item.key))
      .sort((a, b) => b.sortAt - a.sortAt)
    const projectLeads = leads.filter((item) => item.repoId === repoId)
    const others = quietChats.filter((item) => !projectLeads.includes(item))
    const recent = others.filter((item) => item.sortAt >= now - HQ_ACTIVE_PROJECT_STAY_MS)
    const picked =
      recent.length > 0
        ? recent.slice(0, HQ_ACTIVE_PROJECT_CHATS)
        : (busy.has(repoId) && !kept.has(repoId)) || leadOnly.includes(repoId)
          ? []
          : // Why from every quiet chat: a lead that is the latest already stands for its project.
            quietChats.slice(0, 1).filter((item) => !projectLeads.includes(item))
    // Why outside the cap: the project's leads come in addition to its usual few chats.
    const chats = [...projectLeads, ...picked].sort((a, b) => b.sortAt - a.sortAt)
    // Why kept stays: its header holds New chat and Stop keeping even when no chat is left to list.
    if (chats.length === 0 && !kept.has(repoId)) {
      continue
    }
    for (const chat of chats) {
      shown.add(chat.key)
    }
    active.push({
      repoId,
      projectName: names.get(repoId) ?? repoId,
      kept: kept.has(repoId),
      items: chats
    })
  }
  return {
    active,
    quiet: items.filter(
      (item) => item.group === 'quiet' && !shown.has(item.key) && !hidden.has(item.key)
    )
  }
}
