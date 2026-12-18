// Perf contract for #224 (pulse-main-stalls, 15.12): the ledger reader read every watched task's
// comments every five minutes (~400 ClickUp requests an hour); now only after the task or its mail moved.
import { describe, expect, it } from 'vitest'
import type { ClickUpComment, ClickUpTask } from '../../shared/clickup-types'
import { runHqClickUpLedgerReader, type HqClickUpLedgerDeps } from './hq-clickup-ledger-reader'

const OWNER = { id: 'u-owner', username: 'owner', workspaceId: '123' }
const ANN = { id: 'u-ann', username: 'Ann', email: null, color: null, initials: 'A' }

function task(overrides: Partial<ClickUpTask> = {}): ClickUpTask {
  return {
    id: 't1',
    customId: 'DEV-100',
    identifier: 'DEV-100',
    title: 'Shop export',
    url: 'https://app.clickup.com/t/t1',
    status: { status: 'in progress', type: 'custom', color: null },
    priority: null,
    assignees: [],
    dueDate: null,
    updatedAt: 9_905_000,
    listId: 'l1',
    listName: 'AI',
    spaceId: null,
    workspaceId: OWNER.workspaceId,
    description: '',
    tags: [],
    creator: null,
    createdAt: 1_000,
    ...overrides
  } as ClickUpTask
}

const comment = (id: string, body: string, at: number, author = ANN): ClickUpComment =>
  ({ id, body, author, createdAt: at }) as ClickUpComment

describe('ClickUp ledger reader requests', () => {
  it("reads a known task's comments again only after it or its mail moved", async () => {
    const calls: string[] = []
    let updatedAt = 9_100_000
    let mailAt = 9_000_000
    const other = task({ id: 't2', customId: null, url: 'https://app.clickup.com/t/t2' })
    const deps: HqClickUpLedgerDeps = {
      current: () => true,
      listMyTasks: async () => [],
      watchedTasks: () => ['t2'],
      watchedSince: () => mailAt,
      getTask: async () => {
        calls.push('task')
        return { ...other, updatedAt }
      },
      listComments: async () => {
        calls.push('comments')
        return [comment('c9', '@owner yes for all 3', 9_100_000)]
      },
      listReplies: async () => [],
      viewer: async () => OWNER,
      ownAccounts: async () => new Set(),
      projectForList: () => null,
      projectOfLinks: async () => null,
      ingest: () => ({ conversationId: 'c', step: 'new', added: true, waitingIds: [] }),
      now: () => 10_000_000
    }
    const talked = new Map<string, string>()
    const pass = () => runHqClickUpLedgerReader(deps, { lastLookAt: 9_900_000 }, talked)
    await pass()
    await pass()
    expect(calls).toEqual(['task', 'comments', 'task'])
    updatedAt = 9_950_000
    await pass()
    mailAt = 9_960_000
    await pass()
    expect(calls).toEqual(['task', 'comments', 'task', 'task', 'comments', 'task', 'comments'])
  })
})
