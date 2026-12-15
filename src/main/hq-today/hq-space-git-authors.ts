// Custom build (hq-space-git): each workspace's commit author — `git: { name, email }` in its
// workspace.yaml — kept in the local git config of its projects, so a company's commit carries its work
// address while the rest keep the global author. Only local repos; worktrees share it.
import type { HqSpace, HqSpaceGitAuthor } from '../../shared/hq-spaces'

// Why: workspace.yaml and the project list change rarely; ten minutes catches a new project soon.
const REFRESH_MS = 10 * 60_000
/** Why (pulse-main-stalls, 15.12): two `git config` reads per repo every ten minutes were ~400 git
 *  runs an hour; a repo found right is read again after six hours, or at once when its author changes. */
const CONFIRMED_MS = 6 * 60 * 60_000

export type HqSpaceGitRepo = { id: string; path: string; local: boolean }

export type HqSpaceGitDeps = {
  spaces: () => Promise<HqSpace[]>
  repos: () => HqSpaceGitRepo[]
  /** The repo's own `git config --local` value, or null when unset. */
  readLocal: (path: string, key: 'user.name' | 'user.email') => Promise<string | null>
  writeLocal: (path: string, key: 'user.name' | 'user.email', value: string) => Promise<void>
  /** Changes when the repo's git config file changes (re-clone, a hand edit); null = cannot tell,
   *  read the config. Absent = the six-hour skip leans on the author alone. */
  configStamp?: (path: string) => Promise<string | null>
}

export type HqSpaceGitChange = { path: string; space: string; from: string | null; to: string }

/** One pass: sets the author where a workspace names one and the repo's own config differs. */
export async function applyHqSpaceGitAuthors(
  deps: HqSpaceGitDeps,
  /** Per repo path: the author found or set there, and when. */
  confirmed = new Map<string, { author: string; at: number; stamp?: string }>(),
  now: number = Date.now()
): Promise<HqSpaceGitChange[]> {
  const spaces = await deps.spaces()
  const byRepo = new Map<string, { space: string; author: HqSpaceGitAuthor }>()
  for (const space of spaces) {
    if (space.git) {
      for (const repoId of space.repoIds) {
        byRepo.set(repoId, { space: space.slug, author: space.git })
      }
    }
  }
  const changes: HqSpaceGitChange[] = []
  for (const repo of deps.repos()) {
    const wanted = byRepo.get(repo.id)
    if (!wanted || !repo.local) {
      continue
    }
    const author = `${wanted.author.name}\n${wanted.author.email}`
    const known = confirmed.get(repo.path)
    // Why the stamp (Codex 15.12): a repo re-cloned at the same path, or its author overwritten,
    // must not keep a wrong identity for six hours.
    const stampOf = async (): Promise<string | null> =>
      deps.configStamp ? await deps.configStamp(repo.path).catch(() => null) : ''
    const stamp = await stampOf()
    if (
      known &&
      stamp !== null &&
      known.stamp === stamp &&
      known.author === author &&
      now - known.at < CONFIRMED_MS
    ) {
      continue
    }
    const [name, email] = await Promise.all([
      deps.readLocal(repo.path, 'user.name'),
      deps.readLocal(repo.path, 'user.email')
    ])
    if (name === wanted.author.name && email === wanted.author.email) {
      confirmed.set(repo.path, { author, at: now, stamp: stamp ?? undefined })
      continue
    }
    await deps.writeLocal(repo.path, 'user.name', wanted.author.name)
    await deps.writeLocal(repo.path, 'user.email', wanted.author.email)
    // Why not confirmed yet (Codex 15.12): another writer may have touched the config between our
    // write and a stamp taken now; the next pass reads it and stamps from before its read.
    confirmed.delete(repo.path)
    changes.push({ path: repo.path, space: wanted.space, from: email, to: wanted.author.email })
  }
  return changes
}

export function startHqSpaceGitAuthors(deps: HqSpaceGitDeps): () => void {
  const confirmed = new Map<string, { author: string; at: number; stamp?: string }>()
  const run = (): void =>
    void applyHqSpaceGitAuthors(deps, confirmed, Date.now())
      .then((changes) => {
        for (const change of changes) {
          console.info(
            `[hq-space-git] ${change.path}: ${change.from ?? 'global'} → ${change.to} (${change.space})`
          )
        }
      })
      .catch((error: unknown) =>
        console.warn('[hq-space-git] failed:', error instanceof Error ? error.message : error)
      )
  run()
  const timer = setInterval(run, REFRESH_MS)
  timer.unref?.()
  return () => clearInterval(timer)
}
