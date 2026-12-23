// Custom build (codex-fix-skip, owner 20.12): whether a commit sits in an open MR, which Fixer fixes,
// or already on the default branch (or pushed nowhere), where only an Orca+ fixing chat takes it.
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { ghExecFileAsync } from '../git/command-runner/hosted-cli/gh-exec-file'
import { glabExecFileAsync } from '../git/command-runner/hosted-cli/glab-exec-file'
import { fetchGitHubForkParent } from '../github/client/fetch/repo-slug-upstream'
import { resolveGitHubApiRepositoryCandidates } from '../github/repositories/github-api-repository'
import { resolveSshConfigHostname } from '../github/repositories/github-ssh-host-alias-resolution'
import {
  isUnresolvedSshHostAlias,
  normalizeGitLabRemoteHost
} from '../../shared/git/remotes/git-remote-host-alias'

const GIT_TIMEOUT_MS = 40_000

/** Git's output lines as they are (a blamed line keeps its leading tab); null when the command failed. */
export async function hqGitLines(cwd: string, args: string[]): Promise<string[] | null> {
  try {
    // Why: a hung remote is killed, not left running past the router's deadline.
    return (await gitExecFileAsync(args, { cwd, timeout: GIT_TIMEOUT_MS })).stdout
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
  } catch {
    return null
  }
}
const lines = hqGitLines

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

function headOwner(review: unknown): string | null {
  if (typeof review !== 'object' || review === null || !('headRepositoryOwner' in review)) {
    return null
  }
  const owner = review.headRepositoryOwner
  return typeof owner === 'object' &&
    owner !== null &&
    'login' in owner &&
    typeof owner.login === 'string'
    ? owner.login.toLowerCase()
    : null
}

async function jsonList(run: Promise<{ stdout: string }>): Promise<unknown[] | null> {
  const parsed: unknown = JSON.parse((await run).stdout.trim() || '[]')
  return Array.isArray(parsed) ? parsed : null
}

/** Why: `git@work-gitlab:…` names an ssh config entry; the provider's CLI needs the real host. */
async function webHost(repoPath: string, host: string): Promise<string> {
  const real =
    host && isUnresolvedSshHostAlias(host)
      ? (await resolveSshConfigHostname(host, { repoPath })).hostname
      : null
  return normalizeGitLabRemoteHost(real ?? host)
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
  const host = await webHost(repoPath, parts?.[1]?.toLowerCase() ?? '')
  const options = { cwd: repoPath, timeout: GIT_TIMEOUT_MS }
  try {
    if (parts && host.includes('gitlab')) {
      // Why: the CLI's cwd default may be another repo; ask origin's own project.
      const reviews = await jsonList(
        glabExecFileAsync(
          [
            'mr',
            'list',
            '-R',
            `https://${host}/${parts[2]}`,
            '--source-branch',
            branch,
            '--output',
            'json'
          ],
          options
        )
      )
      return reviews ? reviews.length > 0 : null
    }
    // Why: a fork's PR may target upstream; count only PRs whose head is origin's branch.
    const { candidates, headRepo } = await resolveGitHubApiRepositoryCandidates(repoPath)
    if (!headRepo) {
      return null
    }
    // Why: a plain clone of a fork has no upstream remote, yet its PRs usually target the parent.
    const parent = await fetchGitHubForkParent(repoPath)
    const key = (repo: { owner: string; repo: string }) =>
      `${repo.owner}/${repo.repo}`.toLowerCase()
    const targets =
      parent && !candidates.some((target) => key(target) === key(parent))
        ? [...candidates, { ...parent, host: headRepo.host }]
        : candidates
    for (const target of targets) {
      const reviews = await jsonList(
        ghExecFileAsync(
          [
            'pr',
            'list',
            '-R',
            `${target.host ? `${target.host}/` : ''}${target.owner}/${target.repo}`,
            '--head',
            branch,
            '--state',
            'open',
            '--json',
            'headRepositoryOwner'
          ],
          options
        )
      )
      if (!reviews) {
        return null
      }
      if (reviews.some((review) => headOwner(review) === headRepo.owner.toLowerCase())) {
        return true
      }
    }
    return false
  } catch {
    return null
  }
}

/** Where a commit lives: in an open PR/MR, on the default branch, or in neither; null when it cannot be read. */
export type HqCommitPlace = 'mr' | 'landed' | 'free'

export type HqRepoCommits = {
  /** Null once the repo can be read; otherwise why not. */
  unready: () => Promise<string | null>
  /** The full sha; null for a commit the repo does not have. */
  sha: (commit: string) => Promise<string | null>
  place: (sha: string) => Promise<HqCommitPlace | null>
}

function once<T>(read: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const asked = new Map<string, Promise<T>>()
  return (key) => {
    const answer = asked.get(key) ?? read(key)
    asked.set(key, answer)
    return answer
  }
}

/** One repo for one routing pass: fetched once, every commit and branch asked about once. */
export function createHqRepoCommits(
  repoPath: string,
  options: {
    fetch: boolean
    openReview?: (repoPath: string, branch: string) => Promise<boolean | null>
  }
): HqRepoCommits {
  const ask = options.openReview ?? hqOpenReviewOnBranch
  const openReview = once((branch) => ask(repoPath, branch).catch(() => null))
  const start = once(async () => {
    // Why: stale refs may miss an MR opened elsewhere; unfetched, «outside an MR» is not known (a preview never fetches).
    if (options.fetch && !(await lines(repoPath, ['fetch', '--quiet', '--prune', 'origin']))) {
      return { main: '', why: 'git fetch failed' }
    }
    const main = await defaultBranch(repoPath)
    return main ? { main, why: null } : { main: '', why: 'origin has no default branch here' }
  })
  // Why: a branch rebased after the review holds the same commits under new shas; a rebase keeps author and author date.
  const pushedByAuthor = once(async (main) => {
    const shas = new Map<string, string[]>()
    const args = ['log', '--remotes=origin', '--not', main, '--format=%H %at %ae']
    const pushed = await lines(repoPath, args)
    for (const line of pushed ?? []) {
      const [sha = '', ...author] = line.split(' ')
      const key = author.join(' ')
      shas.set(key, [...(shas.get(key) ?? []), sha])
    }
    return pushed && shas
  })
  const place = once(async (sha): Promise<HqCommitPlace | null> => {
    const { main, why } = await start('')
    if (why) {
      return null
    }
    const onMain = await lines(repoPath, ['branch', '-r', '--contains', sha, '--list', main])
    if (onMain === null) {
      return null
    }
    if (onMain.length > 0) {
      return 'landed'
    }
    const [author = ''] = (await lines(repoPath, ['log', '-1', '--format=%at %ae', sha])) ?? []
    const pushed = await pushedByAuthor(main)
    const branches = await lines(repoPath, [
      'branch',
      '-r',
      '--format=%(refname:short)',
      ...[sha, ...(pushed?.get(author) ?? [])].flatMap((copy) => ['--contains', copy])
    ])
    if (!author || !pushed || !branches) {
      return null
    }
    let unknown = false
    for (const branch of branches) {
      if (!branch.startsWith('origin/') || branch === main || branch === 'origin/HEAD') {
        continue
      }
      const open = await openReview(branch.slice('origin/'.length))
      if (open === true) {
        return 'mr'
      }
      unknown ||= open === null
    }
    return unknown ? null : 'free'
  })
  return {
    unready: async () => (await start('')).why,
    sha: once(
      async (commit) =>
        (
          await lines(repoPath, ['rev-parse', '--verify', '--quiet', `${commit}^{commit}`])
        )?.[0]?.trim() ?? null
    ),
    place
  }
}
