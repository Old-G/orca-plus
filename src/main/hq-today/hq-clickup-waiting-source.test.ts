import { expect, it, vi } from 'vitest'
import { readClickUpChat } from '../clickup/clickup-chat'
import type * as ClickUpRequestModule from '../clickup/clickup-request'
import { clickUpRequest } from '../clickup/clickup-request'
import { listWaitingReplies, listWaitingTaskComments } from '../clickup/clickup-waiting'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { HEADQUARTERS_SCHEMA } from '../orca-plus/pulse/pulse-headquarters-address'
import { clickUpChecks } from '../orca-plus/pulse/pulse-clickup-checks'
import {
  addWaiting,
  getWaiting,
  listWaitings,
  recordWaitingReply
} from '../orca-plus/pulse/pulse-waitings'
import { readWorkSnapshot } from '../orca-plus/pulse/pulse-headquarters-snapshot'
import { workBasis } from '../orca-plus/pulse/pulse-work-review'
import { hqWaitingReplyPrompt } from '../../shared/hq-waiting-replies'
import {
  pollHqClickUpWaitingReplies,
  type HqClickUpWaitingDeps
} from './hq-clickup-waiting-replies'

const now = 1_800_000_000_000
vi.mock('../clickup/clickup-client', () => ({
  withClickUpSession: <T>(run: (session: { token: string }) => Promise<T>) => run({ token: 'test' })
}))
vi.mock('../clickup/clickup-request', async (original) => ({
  ...(await original<typeof ClickUpRequestModule>()),
  clickUpRequest: vi.fn()
}))
const viewer = { workspaceId: '123', id: '1', username: 'Owner' }
const question = {
  id: 'q',
  parent_channel: 'dm-1',
  user_id: '1',
  date: now - 3000,
  content: 'Ready?'
}
const first = { ...question, id: 'a', user_id: '2', date: now - 2000, content: 'Ready' }

it('upgrades existing waitings idempotently without crediting an empty thread as a read', async () => {
  const { core, deps, ask, board } = setup()
  try {
    const { id } = ask('clickup:ACME-4:11')
    core.db.exec('DROP TABLE hq_clickup_checks')
    core.db.exec(HEADQUARTERS_SCHEMA)
    expect(await pollHqClickUpWaitingReplies(deps)).toBe(0)
    core.db.exec(HEADQUARTERS_SCHEMA)
    expect(getWaiting(core, id)?.sourceRef).toBe('clickup:ACME-4:11')
    expect(board()[0].questions[0].reading).toMatchObject({
      checkedAt: null,
      attemptedAt: expect.any(Number),
      reason: expect.any(String)
    })
  } finally {
    core.close()
  }
})

function setup() {
  const core = new PulseCore(':memory:', { now: () => now })
  core.db
    .prepare(`INSERT INTO people (id,name,clickup_user_id,created_at,updated_at)
    VALUES ('ann','Ann','2',1,1)`)
    .run()
  const deps: HqClickUpWaitingDeps = {
    listOpen: () => listWaitings(core),
    checks: () => clickUpChecks(core),
    clickUpUserId: () => '2',
    recipientName: () => 'Ann',
    taskId: async (id) => id,
    listComments: async () => [],
    listReplies: async () => [],
    viewer: async () => viewer,
    mechanical: () => true,
    recordReply: (id, reply) => recordWaitingReply(core, id, reply)
  }
  const ask = (sourceRef: string | null, source = 'agent', personId: string | null = 'ann') =>
    addWaiting(core, {
      source,
      sourceRef,
      direction: 'on-them',
      personId,
      title: 'Report',
      allowDuplicate: true
    })
  const board = () => readWorkSnapshot(core, null).cards
  return { core, deps, ask, board }
}

function dialog(
  messages: unknown[],
  replies: unknown[] = [],
  direct = true
): NonNullable<HqClickUpWaitingDeps['chat']> {
  return (ref, viewer, after) =>
    readClickUpChat(
      async (path) => {
        if (path === '/channels/dm-1') {
          return { data: { id: 'dm-1', workspace_id: '123', type: direct ? 'DM' : 'CHANNEL' } }
        }
        if (path === '/channels/dm-1/members') {
          return { data: [{ id: '1' }, { id: '2' }] }
        }
        if (path === '/messages/q') {
          return { data: question }
        }
        if (path.startsWith('/channels/dm-1/messages?')) {
          return { data: messages }
        }
        if (path.startsWith('/messages/q/replies?')) {
          return { data: replies }
        }
        throw new Error('Unknown chat endpoint')
      },
      ref,
      viewer,
      after
    )
}

it('captures a fast direct answer once, then its edit with separate question and answer permalinks', async () => {
  const { core, deps, ask, board } = setup()
  try {
    const { id } = ask('clickup:chat:dm-1:q')
    expect(board()[0].questions[0].reading?.checkedAt).toBeNull()
    deps.chat = dialog([first, question, first])
    expect(await pollHqClickUpWaitingReplies(deps)).toBe(1)
    expect(await pollHqClickUpWaitingReplies(deps)).toBe(0)
    const result = getWaiting(core, id)!
    expect(result).toMatchObject({
      reply: 'Ready',
      replyAuthor: 'Ann',
      replyAuthorId: '2',
      replyLink: 'https://app.clickup.com/123/chat/r/dm-1/t/a',
      questionLink: 'https://app.clickup.com/123/chat/r/dm-1/t/q'
    })
    const prompt = hqWaitingReplyPrompt(result, { forwarded: true })
    expect(prompt).toContain('https://app.clickup.com/123/chat/r/dm-1/t/q')
    expect(prompt).toContain('https://app.clickup.com/123/chat/r/dm-1/t/a')
    deps.chat = dialog([{ ...first, date_updated: now + 100 }])
    expect(await pollHqClickUpWaitingReplies(deps)).toBe(0)
    deps.chat = dialog([{ ...first, content: 'Correction', date_updated: now + 500 }])
    expect(await pollHqClickUpWaitingReplies(deps)).toBe(1)
    expect(getWaiting(core, id)?.replyNext?.text).toBe('Correction')
    expect(await pollHqClickUpWaitingReplies(deps)).toBe(0)
  } finally {
    core.close()
  }
})

it('scopes a shared Chat link to its question and refuses replies from a different channel', async () => {
  const { core, deps, ask, board } = setup()
  try {
    const { id } = ask('https://app.clickup.com/123/v/cn/dm-1/t/q')
    deps.chat = dialog(
      [first],
      [{ ...first, parent_channel: 'elsewhere', parent_message: 'q' }],
      false
    )
    expect(await pollHqClickUpWaitingReplies(deps)).toBe(0)
    expect(board()[0].questions[0].reading).toMatchObject({
      checkedAt: null,
      reason: expect.any(String)
    })
    deps.chat = dialog(
      [first],
      [{ ...first, id: 'b', content: 'In thread', parent_message: 'q' }],
      false
    )
    expect(await pollHqClickUpWaitingReplies(deps)).toBe(1)
    expect(getWaiting(core, id)?.reply).toBe('In thread')
  } finally {
    core.close()
  }
})

it.each([1, 5, 6])('verifies a compact reply whose parent is on page %i', async (page) => {
  const { core, deps, ask, board } = setup()
  try {
    const { id } = ask('clickup:ACME-4:11')
    const owner = { id: '1', username: 'Owner' }
    deps.listComments = listWaitingTaskComments
    deps.listReplies = listWaitingReplies
    vi.mocked(clickUpRequest).mockImplementation(async (_token, path) => {
      if (path === '/comment/10/reply') {
        return {
          comments: [
            { id: '11', user: owner, date: now - 2000, comment_text: 'Ready?' },
            {
              id: '12',
              user: { id: '2', username: 'Ann' },
              date: now - 1000,
              comment_text: 'Ready'
            }
          ]
        }
      }
      const cursor = new URLSearchParams(path.split('?')[1]).get('start_id')
      const start = cursor ? Number(cursor.slice(1)) + 1 : 0
      if (start >= page * 25) {
        throw new Error('Older history unavailable')
      }
      return {
        comments: Array.from({ length: 25 }, (_, i) => {
          const parent = start === (page - 1) * 25 && i === 0
          return {
            id: parent ? '10' : `c${start + i}`,
            date: now - 3000 - start - i,
            user: owner,
            reply_count: parent ? 2 : 0
          }
        })
      }
    })
    if (page > 5) {
      expect(await pollHqClickUpWaitingReplies(deps)).toBe(0)
      expect(board()[0].questions[0].reading?.checkedAt).toBeNull()
      return
    }
    expect(await pollHqClickUpWaitingReplies(deps)).toBe(1)
    expect(getWaiting(core, id)).toMatchObject({
      questionLink: 'https://app.clickup.com/t/ACME-4?comment=10&threadedComment=11',
      replyLink: 'https://app.clickup.com/t/ACME-4?comment=10&threadedComment=12',
      reply: 'Ready'
    })
  } finally {
    core.close()
  }
})

it('keeps reading older ClickUp threads when another parent lookup fails on the same task', async () => {
  const { core, deps, ask, board } = setup()
  try {
    const failed = ask('clickup:ACME-4:11')
    const readable = ask('clickup:ACME-4:21')
    const owner = { id: '1', username: 'Owner' }
    deps.listComments = listWaitingTaskComments
    deps.listReplies = listWaitingReplies
    vi.mocked(clickUpRequest).mockImplementation(async (_token, path) => {
      if (path === '/comment/10/reply') {
        throw new Error('Thread unavailable')
      }
      if (path === '/comment/20/reply') {
        return {
          comments: [
            { id: '21', user: owner, date: now - 2000, comment_text: 'Ready?' },
            {
              id: '22',
              user: { id: '2', username: 'Ann' },
              date: now - 1000,
              comment_text: 'Ready'
            }
          ]
        }
      }
      if (path.includes('?start=')) {
        return { comments: [{ id: '20', user: owner, date: now - 4000, reply_count: 2 }] }
      }
      return {
        comments: Array.from({ length: 25 }, (_, i) => ({
          id: i ? `c${i}` : '10',
          date: now - 3000 - i,
          user: owner,
          reply_count: i ? 0 : 1
        }))
      }
    })
    expect(await pollHqClickUpWaitingReplies(deps)).toBe(1)
    expect(getWaiting(core, readable.id)).toMatchObject({
      questionLink: 'https://app.clickup.com/t/ACME-4?comment=20&threadedComment=21',
      replyLink: 'https://app.clickup.com/t/ACME-4?comment=20&threadedComment=22',
      reply: 'Ready'
    })
    const questions = board().flatMap((card) => card.questions)
    expect(questions.find((q) => q.id === failed.id)?.reading).toMatchObject({
      checkedAt: null,
      reason: expect.any(String)
    })
  } finally {
    core.close()
  }
})

it('links a question and a fast answer within the same original task thread', async () => {
  const { core, deps, ask } = setup()
  try {
    const { id } = ask('https://app.clickup.com/t/123/ACME-4?comment=10&threadedComment=11')
    const owner = { id: '1', username: 'Owner', color: null, initials: null }
    deps.taskId = async () => 'acme1x'
    deps.listComments = async () => [
      { id: '10', author: owner, body: 'Start', createdAt: now - 3000 }
    ]
    deps.listReplies = async () => [
      { id: '11', author: owner, body: 'Ready?', createdAt: now - 2000 },
      {
        id: '12',
        author: { ...owner, id: '2', username: 'Ann' },
        body: 'Ready',
        createdAt: now - 1000
      }
    ]
    expect(await pollHqClickUpWaitingReplies(deps)).toBe(1)
    expect(await pollHqClickUpWaitingReplies(deps)).toBe(0)
    expect(getWaiting(core, id)).toMatchObject({
      questionLink: 'https://app.clickup.com/t/acme1x?comment=10&threadedComment=11',
      replyLink: 'https://app.clickup.com/t/acme1x?comment=10&threadedComment=12'
    })
  } finally {
    core.close()
  }
})

it('keeps pre-upgrade history out of delivery and preserves the last confirmed read on account changes', async () => {
  const { core, deps, ask, board } = setup()
  try {
    ask('clickup:chat:dm-1:q')
    deps.startedAt = now + 3000
    deps.chat = dialog([
      first,
      { ...question, id: 'later', date: now + 1000 },
      { ...first, id: 'last', date: now + 5000 }
    ])
    const basis = workBasis(board()[0])
    expect(
      await pollHqClickUpWaitingReplies(
        deps,
        undefined,
        undefined,
        undefined,
        undefined,
        now + 6000
      )
    ).toBe(0)
    expect(board()[0].questions[0].reading).toMatchObject({ checkedAt: now + 6000, reason: null })
    deps.viewer = async () => ({ ...viewer, id: '3' })
    expect(
      await pollHqClickUpWaitingReplies(
        deps,
        undefined,
        undefined,
        undefined,
        undefined,
        now + 8000
      )
    ).toBe(0)
    expect(board()[0].questions[0].reading).toMatchObject({
      checkedAt: now + 6000,
      attemptedAt: now + 8000,
      reason: expect.any(String)
    })
    expect(workBasis(board()[0])).toBe(basis)
  } finally {
    core.close()
  }
})

it('reads task links only for the linked recipient and never broadens a mismatched workspace', async () => {
  const { core, deps, ask, board } = setup()
  try {
    const reference = ask('https://app.clickup.com/t/acme1x', 'agent', null)
    const known = ask(null, 'https://app.clickup.com/t/123/ACME-4')
    const foreign = ask('https://app.clickup.com/456/t/ACME-4')
    deps.listComments = async (task) => [
      {
        id: 'b',
        body: '@Owner unrelated',
        createdAt: now + 10,
        author: { id: '3', username: 'Guest', initials: null, color: null }
      },
      {
        id: 'a',
        body: task,
        createdAt: now + 20,
        author: { id: '2', username: 'Ann', initials: null, color: null }
      }
    ]
    expect(await pollHqClickUpWaitingReplies(deps)).toBe(1)
    expect(getWaiting(core, known.id)?.reply).toBe('ACME-4')
    expect(getWaiting(core, foreign.id)?.reply).toBeNull()
    expect(getWaiting(core, reference.id)?.reply).toBeNull()
    const questions = board().flatMap((card) => card.questions)
    expect(questions.find((q) => q.id === reference.id)).toMatchObject({
      source: 'clickup',
      reading: { checkedAt: null, reason: expect.any(String) }
    })
    expect(questions.find((q) => q.id === known.id)?.reading?.checkedAt).toEqual(expect.any(Number))
  } finally {
    core.close()
  }
})
