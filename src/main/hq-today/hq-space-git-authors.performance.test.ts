// Perf contract for #224 (pulse-main-stalls, 15.12): `git config --local` for every repo every ten
// minutes was ~400 git runs an hour; a repo whose author was found right is read again after six hours.
import { describe, expect, it } from 'vitest'
import type { HqSpace } from '../../shared/hq-spaces'
import { applyHqSpaceGitAuthors } from './hq-space-git-authors'

const LH: HqSpace = {
  slug: 'acme',
  name: 'Acme',
  color: '#3b82f6',
  repoIds: ['r-fb'],
  projects: ['acme-api'],
  git: { name: 'Alex Owner', email: 'owner@acme.example' }
}

describe('applyHqSpaceGitAuthors git reads', () => {
  it('reads a repo found right again only after six hours or when its author changes', async () => {
    const reads: string[] = []
    const deps = {
      spaces: async () => [LH],
      repos: () => [{ id: 'r-fb', path: '/fb', local: true }],
      readLocal: async (path: string, key: 'user.name' | 'user.email') => {
        reads.push(`${path} ${key}`)
        return key === 'user.name' ? 'Alex Owner' : 'owner@acme.example'
      },
      writeLocal: async () => {}
    }
    const confirmed = new Map<string, { author: string; at: number }>()
    const t0 = 1_792_184_200_000
    await applyHqSpaceGitAuthors(deps, confirmed, t0)
    expect(reads).toHaveLength(2)
    await applyHqSpaceGitAuthors(deps, confirmed, t0 + 10 * 60_000)
    expect(reads).toHaveLength(2)
    await applyHqSpaceGitAuthors(deps, confirmed, t0 + 6 * 60 * 60_000)
    expect(reads).toHaveLength(4)
    confirmed.set('/fb', { author: 'Someone Else\nold@acme.example', at: t0 + 6 * 60 * 60_000 })
    await applyHqSpaceGitAuthors(deps, confirmed, t0 + 6 * 60 * 60_000 + 60_000)
    expect(reads).toHaveLength(6)
  })
})
