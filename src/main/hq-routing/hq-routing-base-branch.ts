import { gitExecFileAsync } from '../git/command-runner/git-exec-file'

async function git(cwd: string, args: string[]): Promise<string[]> {
  try {
    return (await gitExecFileAsync(args, { cwd })).stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

/** The branch holding the newest reviewed commit — the checked-out one when it is among them. */
export async function baseBranch(
  repoPath: string,
  commits: readonly string[]
): Promise<string | null> {
  const newest = commits.at(-1)
  if (!newest) {
    return null
  }
  const holding = await git(repoPath, ['branch', '--contains', newest, '--format=%(refname:short)'])
  const [current] = await git(repoPath, ['branch', '--show-current'])
  return current && holding.includes(current) ? current : (holding[0] ?? null)
}
