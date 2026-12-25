// Custom build (hq-intake-light): which launches get the light-start mark.
import { getRepoMainWorktreeId } from '../../shared/worktree/id'
import { HQ_INTAKE_CHAT_SESSION_OPTION, hqIntakeStart } from '../../shared/hq-intake-light'
import type { Store } from '../persistence/loading-store/store'

/** The mark for an intake chat in the HQ workspace while the switch is on. A chat in a project's own
 *  workspace does the work itself, so it keeps every tool. */
export function hqIntakeLaunchMark(
  store: Pick<Store, 'getSettings' | 'getRepos'>,
  worktreeId: string
): Record<string, string> | undefined {
  const settings = store.getSettings()
  const hq = settings.hqPath
  if (hqIntakeStart(settings) !== 'light' || !hq) {
    return undefined
  }
  return store
    .getRepos()
    .some((repo) => repo.path === hq && getRepoMainWorktreeId(repo) === worktreeId)
    ? { [HQ_INTAKE_CHAT_SESSION_OPTION]: '1' }
    : undefined
}
