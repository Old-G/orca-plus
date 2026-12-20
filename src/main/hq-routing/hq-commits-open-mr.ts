// Custom build (codex-fix-skip, owner 20.12): whether reviewed commits sit in an open MR, which Fixer fixes,
// or already on the default branch (or pushed nowhere), where only an Orca+ fixing chat takes them.
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'

const GIT_TIMEOUT_MS = 40_000

async function lines(cwd: string, args: string[]): Promise<string[] | null> {
  try {
    // Why: a hung remote is killed, not left running past the router's deadline.
    return (await gitExecFileAsync(args, { cwd, timeout: GIT_TIMEOUT_MS })).stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
  } catch {
    return null
  }
}

async function defaultBranch(repoPath: string): Promise<string | null> {
  const [head] =
    (await lines(repoPath, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])) ?? []
  if (head) {
    return head
  }
  for (const name of ['origin/main', 'origin/master']) {
    if ((await lines(repoPath, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`]))?.length) {
      return name
    }
  }
  return null
}

/**
 * True when a commit is on a pushed branch but not on the default branch yet — an open MR; false when every
 * commit is on the default branch or on no remote branch; null when that cannot be read. A merged branch the
 * remote deleted drops out with the prune; a squash-merged branch left on the remote still reads as open.
 */
export async function hqCommitsOnOpenMr(
  repoPath: string,
  commits: readonly string[],
  options: { fetch: boolean } = { fetch: true }
): Promise<boolean | null> {
  if (commits.length === 0) {
    return null
  }
  // Why: stale refs may miss an MR opened elsewhere; unfetched, «outside an MR» is not known (a preview never fetches).
  const fetched =
    options.fetch && (await lines(repoPath, ['fetch', '--quiet', '--prune', 'origin']))
  if (options.fetch && !fetched) {
    return null
  }
  const main = await defaultBranch(repoPath)
  if (!main) {
    return null
  }
  for (const commit of commits) {
    const [sha] =
      (await lines(repoPath, ['rev-parse', '--verify', '--quiet', `${commit}^{commit}`])) ?? []
    if (!sha) {
      return null
    }
    if ((await lines(repoPath, ['merge-base', '--is-ancestor', sha, main])) !== null) {
      continue
    }
    const branches = await lines(repoPath, [
      'branch',
      '-r',
      '--contains',
      sha,
      '--format=%(refname:short)'
    ])
    if (branches === null) {
      return null
    }
    if (branches.some((branch) => branch.startsWith('origin/') && branch !== main)) {
      return true
    }
  }
  return false
}
