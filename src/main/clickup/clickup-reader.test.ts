import { expect, it, vi } from 'vitest'
import { connectClickUp, selectClickUpWorkspace } from './clickup-client'
import type { saveClickUpCredential, ClickUpStoredMetadata } from './clickup-credential-store'
import { clickUpRequest } from './clickup-request'
import { clickUpTaskReader } from './clickup-tasks'
import { hqClickUpWatchedTasks, noteHqClickUpWatchedTask } from '../hq-today/hq-clickup-mail-watch'
import type * as ClickUpRequestModule from './clickup-request'
import {
  runHqClickUpLedgerReader,
  type HqClickUpLedgerDeps
} from '../hq-today/hq-clickup-ledger-reader'
import { sameClickUpAccount } from '../hq-today/hq-router-scope'

vi.mock('./clickup-credential-store', () => {
  let metadata: ClickUpStoredMetadata | null = null
  let token = ''
  return {
    getStoredClickUpMetadata: () => metadata,
    hasStoredClickUpCredential: () => !!token,
    getClickUpCredentialError: () => null,
    setClickUpCredentialError: () => {},
    loadStoredClickUpToken: () => token,
    saveClickUpCredential: async (input: Parameters<typeof saveClickUpCredential>[0]) => {
      token = input.token
      metadata = { ...input, version: 1, updatedAt: 'today' }
    },
    writeClickUpMetadata: async (next: ClickUpStoredMetadata) => {
      metadata = next
    }
  }
})
vi.mock('./clickup-request', async (original) => ({
  ...(await original<typeof ClickUpRequestModule>()),
  clickUpRequest: vi.fn()
}))

it('discards a pass across reconnects, including a return to the same workspace and account', async () => {
  const now = 1_800_000_000_000
  const task = { id: 'task', team_id: '123', name: 'Acme', date_updated: now }
  const comment = {
    id: 'q',
    date: now,
    user: { id: 'ann', username: 'Ann' },
    comment_text: 'Ready?'
  }
  let switchDuringRead = true
  vi.mocked(clickUpRequest).mockImplementation(async (token, path) => {
    if (path === '/user') {
      return { user: { id: token === 'first' ? '1' : '2', username: 'Owner' } }
    }
    if (path === '/team') {
      return { teams: [{ id: '123' }, { id: '456' }] }
    }
    if (path.startsWith('/team/123/task?')) {
      return { tasks: [task] }
    }
    if (path.startsWith('/task/task?')) {
      return task
    }
    if (path === '/task/task/comment') {
      return { comments: [{ ...comment, reply_count: 1 }] }
    }
    if (path === '/comment/q/reply') {
      if (switchDuringRead) {
        switchDuringRead = false
        await connectClickUp('second')
        await connectClickUp('first')
      }
      return { comments: [{ ...comment, id: 'r' }] }
    }
    throw new Error('Unexpected request')
  })
  const cache = new Map<string, string>()
  const saved: string[] = []
  const deps = (): HqClickUpLedgerDeps => ({
    ...clickUpTaskReader(),
    watchedTasks: () => hqClickUpWatchedTasks(now),
    ownAccounts: async () => new Set(),
    projectForList: () => null,
    projectOfLinks: async () => null,
    now: () => now,
    ingest: (signal, _parent, sourceAccount) => {
      saved.push(sourceAccount)
      return { conversationId: signal.key, step: 'new', added: true, waitingIds: [] }
    }
  })
  const run = () => runHqClickUpLedgerReader(deps(), { lastLookAt: null }, cache)
  await connectClickUp('first')
  noteHqClickUpWatchedTask('task', now)
  await expect(run()).rejects.toThrow(/connection changed/i)
  expect(hqClickUpWatchedTasks(now)).toEqual([])
  expect(saved).toEqual([])
  expect(cache.size).toBe(0)
  expect((await run()).added).toBe(2)
  expect((await run()).added).toBe(0)
  await connectClickUp('second')
  expect((await run()).added).toBe(2)
  expect(
    saved.map((sourceAccount) =>
      sameClickUpAccount({ sourceAccount }, { workspaceId: '123', id: '1' })
    )
  ).toEqual([true, true, false, false])
  const old = deps()
  await selectClickUpWorkspace('456')
  await selectClickUpWorkspace('123')
  await expect(old.listComments('task')).rejects.toThrow()
})

it('refuses to observe tasks when the saved metadata identifies a different token owner', async () => {
  vi.mocked(clickUpRequest).mockImplementation(async (_token, path) =>
    path === '/team' ? { teams: [{ id: '123' }] } : { user: { id: '1' } }
  )
  await connectClickUp('first')
  vi.mocked(clickUpRequest).mockImplementation(async () => ({ user: { id: '2' } }))
  await expect(clickUpTaskReader().viewer()).rejects.toThrow(/verify the saved ClickUp account/)
})
