// Perf contract (clickup-waiting-cadence, 15.12): every open question cost a task-comments read and a
// thread read every three minutes, ~200 ClickUp calls an hour. Questions on one task share one read of
// its comments, and an old one is read every half hour; an answer between passes is still taken.
import { describe, expect, it } from 'vitest'
import type { ClickUpComment } from '../../shared/clickup-types'
import type { PulseWaiting, PulseWaitingReply } from '../../shared/pulse-types'
import { pollHqClickUpWaitingReplies } from './hq-clickup-waiting-replies'

const NOW = 1_792_184_200_000
const MIN = 60_000
const DAY = 24 * 60 * MIN

function waiting(id: string, task: string, commentId: string, createdAt: number): PulseWaiting {
  return {
    id,
    direction: 'on-them',
    personId: null,
    source: 'clickup',
    sourceRef: `clickup:${task}:${commentId}`,
    status: 'open',
    createdAt,
    repliedAt: null,
    replyTs: null
  } as PulseWaiting
}

function setup(open: PulseWaiting[]) {
  const calls = { taskId: 0, comments: 0, replies: 0 }
  let comments: ClickUpComment[] = []
  const recorded: string[] = []
  const deps = {
    listOpen: () => open,
    taskId: async (ref: string) => {
      calls.taskId += 1
      return `id-${ref}`
    },
    listComments: async () => {
      calls.comments += 1
      return comments
    },
    listReplies: async () => {
      calls.replies += 1
      return []
    },
    viewer: async () => ({ id: 'me', username: 'Owner' }),
    clickUpUserId: () => null,
    recordReply: (id: string, reply: PulseWaitingReply): PulseWaiting | null => {
      recorded.push(`${id}:${reply.text}`)
      return open.find((w) => w.id === id) ?? null
    }
  }
  return {
    deps,
    calls,
    recorded,
    setComments: (list: ClickUpComment[]) => {
      comments = list
    }
  }
}

describe('pollHqClickUpWaitingReplies ClickUp calls', () => {
  it('lists a task’s comments once for every question waiting on it', async () => {
    const open = Array.from({ length: 10 }, (_, i) =>
      waiting(`w${i}`, 'DEV-1', `c${i}`, NOW - 2 * DAY)
    )
    const { deps, calls } = setup(open)
    await pollHqClickUpWaitingReplies(deps, undefined, undefined, undefined, new Map(), NOW)
    expect(calls.comments).toBe(1)
    expect(calls.replies).toBe(10)
  })

  it('reads old questions every half hour and fresh ones on every pass', async () => {
    const open = [
      waiting('old', 'DEV-1', 'c1', NOW - 5 * DAY),
      waiting('fresh', 'DEV-2', 'c2', NOW - 10 * MIN)
    ]
    const { deps, calls } = setup(open)
    const lastRead = new Map<string, number>()
    // One hour of three-minute passes; the fresh one ages past its first hour only at the end.
    for (let t = 0; t < 60 * MIN; t += 3 * MIN) {
      await pollHqClickUpWaitingReplies(deps, undefined, undefined, undefined, lastRead, NOW + t)
    }
    // Fresh: ~17 passes in its first hour (then every 9 min); old: 2 reads.
    expect(calls.comments).toBeLessThan(24)
    const old = await (async () => {
      const only = setup([open[0]])
      const reads = new Map<string, number>()
      for (let t = 0; t < 60 * MIN; t += 3 * MIN) {
        await pollHqClickUpWaitingReplies(
          only.deps,
          undefined,
          undefined,
          undefined,
          reads,
          NOW + t
        )
      }
      return only.calls.comments
    })()
    expect(old).toBe(2)
  })

  it('takes an answer that landed between passes at the next read', async () => {
    const open = [waiting('old', 'DEV-1', 'c1', NOW - 5 * DAY)]
    const { deps, setComments, recorded } = setup(open)
    const lastRead = new Map<string, number>()
    await pollHqClickUpWaitingReplies(deps, undefined, undefined, undefined, lastRead, NOW)
    setComments([
      {
        id: 'a1',
        body: '@Owner готово',
        author: { id: 'petya', username: 'Петя', initials: null, color: null },
        createdAt: NOW + 4 * MIN
      }
    ])
    expect(
      await pollHqClickUpWaitingReplies(
        deps,
        undefined,
        undefined,
        undefined,
        lastRead,
        NOW + 6 * MIN
      )
    ).toBe(0)
    expect(
      await pollHqClickUpWaitingReplies(
        deps,
        undefined,
        undefined,
        undefined,
        lastRead,
        NOW + 31 * MIN
      )
    ).toBe(1)
    expect(recorded).toEqual(['old:@Owner готово'])
  })

  it('is not kept busy by an unrelated waiting on the task or a thread that fails', async () => {
    const mine = waiting('mine', 'DEV-1', 'c1', NOW - 5 * DAY)
    const onMe = {
      ...waiting('on-me', 'DEV-1', 'c2', NOW - 5 * DAY),
      direction: 'on-me'
    } as PulseWaiting
    const gone = waiting('gone', 'DEV-2', 'c3', NOW - 5 * DAY)
    const { deps, calls } = setup([mine, onMe, gone])
    const failing = {
      ...deps,
      listReplies: async (id: string) => {
        if (id === 'c3') {
          throw new Error('HTTP 404')
        }
        return []
      }
    }
    const lastRead = new Map<string, number>()
    for (let t = 0; t < 30 * MIN; t += 3 * MIN) {
      await pollHqClickUpWaitingReplies(failing, undefined, undefined, undefined, lastRead, NOW + t)
    }
    expect(calls.comments).toBe(2)
  })
})
