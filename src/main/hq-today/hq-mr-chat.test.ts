import { describe, expect, it, vi } from 'vitest'
import { hqMrChatOfBranch, hqMrChatsOfBranch } from './hq-mr-chat'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

vi.mock('../hq-project-pages/hq-project-pages', () => ({
  listHqProjectPages: async () => [{ slug: 'acme', repoId: 'repo-1' }]
}))

function setup(worktrees: { id: string; repoId: string; branch: string }[]) {
  const store = {
    getSettings: () => ({ hqPath: '/Users/me/HQ' }),
    // An SSH-hosted repo: its path exists only on the remote host, never on this desktop.
    getRepo: (id: string) =>
      id === 'repo-1'
        ? { id, path: '/home/me/acme', connectionId: 'ssh-box', executionHostId: 'ssh:ssh-box' }
        : undefined
  }
  const runtime = {
    listManagedWorktrees: vi.fn(async () => ({
      worktrees,
      totalCount: worktrees.length,
      truncated: false
    })),
    pulseListWorktreeSessions: (worktreeId: string) =>
      [
        { sessionId: 'other', worktreeId: 'repo-1::/home/me/acme', lastActivityAt: 3 },
        { sessionId: 'new', worktreeId: 'repo-1::/home/me/acme/fix-import', lastActivityAt: 2 },
        { sessionId: 'old', worktreeId: 'repo-1::/home/me/acme/fix-import', lastActivityAt: 1 }
      ].filter((session) => session.worktreeId === worktreeId),
    pulseLiveSessionOf: (sessionId: string) => `${sessionId}-live`
  }
  // SAFETY: the lookup reads only the members stubbed above.
  return hqMrChatOfBranch(store as unknown as Store, runtime as unknown as OrcaRuntimeService)
}

function setupAll(
  worktrees: { id: string; repoId: string; branch: string }[],
  canTakeTurn?: (sessionId: string) => boolean
) {
  const store = {
    getSettings: () => ({ hqPath: '/Users/me/HQ' }),
    getRepo: (id: string) => (id === 'repo-1' ? { id, path: '/home/me/acme' } : undefined)
  }
  const runtime = {
    listManagedWorktrees: async () => ({
      worktrees,
      totalCount: worktrees.length,
      truncated: false
    }),
    // Codex 02.12: the worktree's own sessions — a cap over every worktree could hide its second chat.
    pulseListWorktreeSessions: (worktreeId: string) =>
      worktreeId === 'repo-1::/home/me/acme/fix-import'
        ? [
            { sessionId: 'next', worktreeId, lastActivityAt: 3 },
            { sessionId: 'new', worktreeId, lastActivityAt: 2 },
            { sessionId: 'old', worktreeId, lastActivityAt: 1 }
          ]
        : [],
    // A handoff: «next» continues «new».
    pulseLiveSessionOf: (sessionId: string) => (sessionId === 'new' ? 'next' : sessionId)
  }
  // SAFETY: the lookup reads only the members stubbed above.
  return hqMrChatsOfBranch(
    store as unknown as Store,
    runtime as unknown as OrcaRuntimeService,
    canTakeTurn
  )
}

describe('hqMrChatOfBranch', () => {
  it('finds the chat of an SSH-hosted repo through the worktrees its host lists', async () => {
    const chatOf = setup([
      { id: 'repo-1::/home/me/acme', repoId: 'repo-1', branch: 'refs/heads/main' },
      {
        id: 'repo-1::/home/me/acme/fix-import',
        repoId: 'repo-1',
        branch: 'refs/heads/fix-import'
      },
      { id: 'repo-2::/Users/me/other', repoId: 'repo-2', branch: 'refs/heads/fix-import' }
    ])
    expect(await chatOf('acme', 'fix-import')).toBe('new-live')
  })

  it('has no chat for a branch no worktree holds, or a project with no page', async () => {
    const chatOf = setup([
      { id: 'repo-1::/home/me/acme', repoId: 'repo-1', branch: 'refs/heads/main' }
    ])
    expect(await chatOf('acme', 'fix')).toBeNull()
    expect(await chatOf('unknown', 'main')).toBeNull()
  })

  // Codex 02.12: every chat of the branch, so a caller can tell one chat from a guess between several.
  it('lists every live chat of the branch once, newest first', async () => {
    const chatsOf = setupAll([
      { id: 'repo-1::/home/me/acme/fix-import', repoId: 'repo-1', branch: 'refs/heads/fix-import' }
    ])
    expect(await chatsOf('acme', 'fix-import')).toEqual(['next', 'old'])
    expect(await chatsOf('acme', 'other')).toEqual([])
  })

  // Codex 02.12: an archived older chat in the worktree must not turn the one live chat into a guess.
  it('with several chats keeps only the ones that can take a turn', async () => {
    const worktrees = [
      { id: 'repo-1::/home/me/acme/fix-import', repoId: 'repo-1', branch: 'refs/heads/fix-import' }
    ]
    expect(await setupAll(worktrees, (id) => id === 'next')('acme', 'fix-import')).toEqual(['next'])
    expect(await setupAll(worktrees, () => false)('acme', 'fix-import')).toEqual([])
  })
})
