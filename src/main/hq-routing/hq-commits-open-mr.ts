// Custom build (codex-fix-skip, owner 20.12): whether reviewed commits sit in an open MR, which Fixer fixes,
// or already on the default branch (or pushed nowhere), where only an Orca+ fixing chat takes them.
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { ghExecFileAsync } from '../git/command-runner/hosted-cli/gh-exec-file'
import { glabExecFileAsync } from '../git/command-runner/hosted-cli/glab-exec-file'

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

/** Whether origin's provider has an open PR/MR from this branch; null for an unknown provider or a failed read. */
export async function hqOpenReviewOnBranch(
  repoPath: string,
  branch: string
): Promise<boolean | null> {
  const [url] = (await lines(repoPath, ['remote', 'get-url', 'origin'])) ?? []
  const parts = url?.match(
    /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^:/]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/i
  )
  const host = parts?.[1]?.toLowerCase() ?? ''
  // Why: the CLI's cwd default may be another repo (gh repo set-default upstream); ask origin's own repo.
  const repo = parts ? `${host}/${parts[2]}` : ''
  try {
    const out = !repo
      ? null
      : host.includes('github')
        ? await ghExecFileAsync(
            ['pr', 'list', '-R', repo, '--head', branch, '--state', 'open', '--json', 'number'],
            { cwd: repoPath, timeout: GIT_TIMEOUT_MS }
          )
        : host.includes('gitlab')
          ? await glabExecFileAsync(
              [
                'mr',
                'list',
                '-R',
                `https://${repo}`,
                '--source-branch',
                branch,
                '--output',
                'json'
              ],
              { cwd: repoPath, timeout: GIT_TIMEOUT_MS }
            )
          : null
    if (!out) {
      return null
    }
    const reviews: unknown = JSON.parse(out.stdout.trim() || '[]')
    return Array.isArray(reviews) ? reviews.length > 0 : null
  } catch {
    return null
  }
}

/**
 * True when a commit not on the default branch is on a pushed branch with an open PR/MR at the provider; false
 * when every commit is on the default branch, on no remote branch, or on branches without an open review (pushed
 * before the MR, or the MR closed and the branch left); null when git or the provider cannot be read.
 */
export async function hqCommitsOnOpenMr(
  repoPath: string,
  commits: readonly string[],
  options: {
    fetch: boolean
    openReview?: (repoPath: string, branch: string) => Promise<boolean | null>
  } = { fetch: true }
): Promise<boolean | null> {
  const openReview = options.openReview ?? hqOpenReviewOnBranch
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
  const asked = new Map<string, Promise<boolean | null>>()
  let unknown = false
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
    for (const branch of branches) {
      if (!branch.startsWith('origin/') || branch === main || branch === 'origin/HEAD') {
        continue
      }
      const name = branch.slice('origin/'.length)
      const open = asked.get(name) ?? openReview(repoPath, name).catch(() => null)
      asked.set(name, open)
      const result = await open
      if (result === true) {
        return true
      }
      unknown ||= result === null
    }
  }
  return unknown ? null : false
}
