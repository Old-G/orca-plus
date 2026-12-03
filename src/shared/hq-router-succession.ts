// Router v3 T3 (owner 03.12): the last step of the chain that finds a chat for an answer — the asking
// chat closed → its successor → its Lead → the project's live chat. Only one live chat counts: two in
// the same worktree or project are a guess, and a guess sends nothing (T4's new chat or the HQ dispatcher
// take it from there). No runtime imports: shared by the router and the answer forwarding.

export type HqSuccessionChat = {
  sessionId: string
  project: string | null
  worktreeId?: string | null
}

/**
 * The one live chat of the work's worktree, else of its project; null for none or more than one.
 * `chats` are live already (open, not handed on); `exclude` drops the chats the chain already tried.
 */
export function hqProjectLiveChat<T extends HqSuccessionChat>(
  chats: readonly T[],
  place: { project: string | null; worktreeId?: string | null },
  exclude: readonly (string | null | undefined)[] = []
): T | null {
  const skip = new Set(exclude.filter((id): id is string => !!id))
  const live = chats.filter((chat) => !skip.has(chat.sessionId))
  const only = (found: readonly T[]): T | null => (found.length === 1 ? found[0] : null)
  if (place.worktreeId) {
    const here = live.filter((chat) => chat.worktreeId === place.worktreeId)
    // Why stop at two here: the project has at least those two as well.
    if (here.length > 0) {
      return only(here)
    }
  }
  return place.project ? only(live.filter((chat) => chat.project === place.project)) : null
}
