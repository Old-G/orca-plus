// Custom build (P7a): Progress on the phone over a Mac that answers late, refuses, or no longer has the chat.
import { createElement, useEffect } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import type { HqSpace } from '../../../src/shared/hq-spaces'
import type { HqBoardWire } from '../../../src/shared/hq-board-wire'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

const { opened, focus } = vi.hoisted(() => ({
  opened: vi.fn(),
  focus: { leave: () => {} }
}))
vi.mock('react-native', () => ({
  Platform: { OS: 'web' },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))
vi.mock('expo-router', () => ({
  useFocusEffect: (run: () => () => void) =>
    useEffect(() => {
      const leave = run()
      focus.leave = leave
      return leave
    }, [run])
}))
vi.mock('../theme/use-mobile-color-scheme', () => ({
  useMobileColorScheme: () => 'dark',
  useMobileColors: () => ({})
}))
vi.mock('../components/markdown/MobileMarkdown', () => ({
  MobileMarkdown: ({ content }: { content: string }) => createElement('Text', null, content)
}))
vi.mock('../hq/MobileHqChatList', () => ({
  hqChatSessionHref: (_host: string, chat: HqChatWireItem) => chat.paneKey && `/chat/${chat.key}`
}))
vi.mock('./reopen-hq-chat', () => ({ reopenHqChat: opened }))

import { MobileHqPlusTree } from './MobileHqPlusTree'

const NOW = 1_800_000_000_000
const row = (id: string, project: string) => ({
  id,
  task: `Task ${id}`,
  project,
  sessionId: null,
  status: 'going',
  done: false
})
type Answer = { result?: unknown; error?: { code: string; message: string } }
let answers: Record<string, (params: Record<string, unknown>) => Answer | Promise<Answer>>
let asked: { method: string; params: Record<string, unknown> }[]
let client: RpcClient
const newClient = () =>
  ({
    getState: () => 'connected',
    onStateChange: () => () => {},
    sendRequest: async (method: string, params: Record<string, unknown> = {}) => {
      asked.push({ method, params })
      const answer = await answers[method](params)
      return answer.error ? { id: '1', ok: false, ...answer } : { id: '1', ok: true, ...answer }
    }
  }) as unknown as RpcClient

const chat = (sessionId: string): HqChatWireItem => ({
  key: sessionId,
  group: 'working',
  worktreeId: 'w1',
  paneKey: `pane-${sessionId}`,
  executionHostId: null,
  projectName: 'store',
  worktreeName: 'store',
  title: `Chat ${sessionId}`,
  preview: '',
  agentType: 'claude',
  unseen: false,
  sortAt: NOW,
  color: null,
  sessionId
})
const spaces = [
  { slug: 'acme', name: 'Acme', projects: [], repoIds: ['r1'] },
  { slug: 'beta', name: 'Beta', projects: [], repoIds: ['r2'] }
] as unknown as HqSpace[]

let tree: ReactTestRenderer
const navigate = vi.fn()
const link = vi.fn()
type Over = {
  room?: string | null
  now?: number
  shown?: 'chats'
  chats?: HqChatWireItem[]
  wire?: HqBoardWire
}
const show = async (over: Over = {}) => {
  await act(async () => {
    const next = createElement(
      MobileHqPlusTree,
      {
        shown: true,
        tree: over.shown ?? 'progress',
        onTree: () => {},
        client,
        hostId: 'mac',
        chats: over.chats ?? [chat('open-1')],
        wire: over.wire ?? null,
        spaces,
        room: over.room ?? null,
        now: over.now ?? NOW,
        approves: 0,
        onNavigate: navigate,
        onLink: link
      },
      createElement('Board')
    )
    if (tree) {
      tree.update(next)
    } else {
      tree = create(next)
    }
  })
}
const words = (node: ReactTestInstance | string = tree.root): string =>
  typeof node === 'string' ? node : node.children.map(words).join(' ')
const press = (title: string) =>
  act(async () => {
    tree.root.find((node) => node.type === 'button' && words(node).trim() === title).props.onClick()
  })

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  asked = []
  client = newClient()
  opened.mockReset().mockResolvedValue('/reopened')
  navigate.mockReset()
  link.mockReset()
  const state = (task: string, sessionId: string, report: string | null = null) => {
    const current = {
      id: 1,
      work: 'plan',
      task,
      stage: 'doing',
      by: 'agent',
      sessionId,
      at: NOW - 1000,
      evidence: null,
      partial: null,
      report,
      ask: null,
      note: null
    }
    return { work: 'plan', task, current, stages: [current], report, ask: null }
  }
  answers = {
    'hq.workStages': () => ({
      result: {
        continues: [],
        plans: [
          {
            stamp: 'plan-1',
            work: {
              key: 'plan',
              title: 'Plan',
              planPath: '/hq/runs/plan.md',
              state: 'open',
              stateWhy: '',
              chats: [],
              leads: [],
              tasks: [
                row('T1', 'store'),
                row('T2', 'store'),
                row('T3', 'site'),
                row('T4', 'store'),
                row('T5', 'store')
              ]
            }
          }
        ],
        tasks: [
          state('T1', 'open-1'),
          state('T2', 'closed-1'),
          state('T3', 'open-1'),
          state('T4', 'open-1', 'https://acme.test/report'),
          state('T5', 'open-1', 'updates/T5.md')
        ]
      }
    }),
    'repo.list': () => ({
      result: {
        repos: [
          { id: 'r1', displayName: 'store', path: '/p/store' },
          { id: 'r2', displayName: 'site', path: '/p/site' }
        ]
      }
    }),
    'hq.liveChat': () => ({ result: { sessionId: null, open: [], worktreeId: 'w9' } }),
    'hqProjects.wikiPage': () => ({ result: { ok: true, markdown: '# Report text' } }),
    'hqProjects.runsPage': () => ({ result: { ok: true, markdown: '# Plan text' } })
  }
})
afterEach(() => {
  act(() => tree.unmount())
  tree = undefined as unknown as ReactTestRenderer
  vi.useRealTimers()
})

it('the chats ask for no stages, and stay mounted under Progress', async () => {
  await show({ shown: 'chats' })
  expect(asked).toEqual([])
  const board = () => tree.root.find((node) => String(node.type) === 'Board')
  const before = board()
  await show()
  expect(board()).toBe(before)
  expect(words()).toContain('Task T1')
  expect(asked.map(({ method }) => method)).not.toContain('hq.sessions')
})

it('a room shows only its own projects', async () => {
  await show({ room: 'acme' })
  expect(words()).toContain('Task T1')
  expect(words()).not.toContain('Task T3')
})

it('an open chat opens at once; a closed one comes back as itself, once', async () => {
  await show()
  await press('Task T1')
  expect(navigate.mock.calls).toEqual([['/chat/open-1']])
  let come: (href: string) => void = () => {}
  opened.mockReturnValue(new Promise<string>((resolve) => (come = resolve)))
  await press('Task T2')
  await press('Task T2')
  expect(opened).toHaveBeenCalledTimes(1)
  expect(opened.mock.calls[0][0]).toMatchObject({ sessionId: 'closed-1', worktreeId: 'w9' })
  await act(async () => come('/reopened'))
  expect(navigate.mock.calls.at(-1)).toEqual(['/reopened'])
})

it.each([
  ['another press', () => press('Task T5')],
  ['leaving the screen', () => act(async () => focus.leave())]
])('a chat still on its way does not open after %s', async (_name, go) => {
  await show()
  let come: (href: string) => void = () => {}
  opened.mockReturnValue(new Promise<string>((resolve) => (come = resolve)))
  await press('Task T2')
  await go()
  await act(async () => come('/reopened'))
  expect(navigate).not.toHaveBeenCalled()
})

it('a closed chat with no place on record says it did not open', async () => {
  answers['hq.liveChat'] = () => ({ result: { sessionId: null, open: [], worktreeId: null } })
  await show()
  await press('Task T2')
  expect(opened).not.toHaveBeenCalled()
  expect(words()).toContain('Couldn’t open “Task T2”')
})

it('a report is read here, one on the web goes to the link sheet, a refusal is said', async () => {
  await show()
  await press('Task T4')
  expect(link.mock.calls).toEqual([['https://acme.test/report']])
  await press('Task T5')
  expect(asked.at(-1)).toEqual({ method: 'hqProjects.wikiPage', params: { path: 'updates/T5.md' } })
  expect(words()).toContain('# Report text')
  answers['hqProjects.wikiPage'] = () => ({ result: { ok: false, error: 'not a page' } })
  await press('Task T5')
  expect(words()).toContain('Couldn’t open the report: not a page')
})

it('a task without a chat opens its plan by the whole path the Mac gave', async () => {
  const { result } = await answers['hq.workStages']({})
  answers['hq.workStages'] = () => ({ result: { ...(result as object), tasks: [] } })
  await show()
  await press('Task T1')
  expect(asked.at(-1)).toEqual({
    method: 'hqProjects.runsPage',
    params: { path: '/hq/runs/plan.md' }
  })
  expect(words()).toContain('# Plan text')
})

it('a Mac without Progress is named so; a lost link keeps the lines and says since when', async () => {
  const works = answers['hq.workStages']
  answers['hq.workStages'] = () => ({ error: { code: 'forbidden', message: 'forbidden' } })
  await show()
  expect(words()).toContain('it needs an update')
  answers['hq.workStages'] = works
  await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)))
  expect(words()).not.toContain('it needs an update')
  answers['hq.workStages'] = () => ({ error: { code: 'failed', message: 'link lost' } })
  await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)))
  expect(words()).toContain('Task T1')
  expect(words()).toMatch(/Not updated since .*: link lost/)
})

it('a read that never comes back is said too', async () => {
  await show()
  answers['hq.workStages'] = () => new Promise<Answer>(() => {})
  await act(async () => void (await vi.advanceTimersByTimeAsync(90_000)))
  await show({ now: NOW + 90_000 })
  expect(words()).toContain('Task T1')
  expect(words()).toContain('no answer from your computer')
})

it('a plan the Mac does not send again stays; a changed one is replaced, a gone one goes', async () => {
  type Plan = { stamp: string; work?: { tasks: object[] } }
  const { result } = await answers['hq.workStages']({})
  const { tasks, plans } = result as { tasks: object[]; plans: Plan[] }
  const reply = (next: Plan[]) => () => ({ result: { plans: next, tasks, continues: [] } })
  const again = () => act(async () => void (await vi.advanceTimersByTimeAsync(30_000)))
  await show()
  answers['hq.workStages'] = reply([{ stamp: 'plan-1' }])
  await again()
  expect(words()).toContain('Task T1')
  expect(words()).not.toContain('Not updated')
  const work = { ...plans[0].work, tasks: [{ ...row('T1', 'store'), task: 'Task renamed' }] }
  answers['hq.workStages'] = reply([{ stamp: 'plan-2', work }])
  await again()
  expect(words()).toContain('Task renamed')
  answers['hq.workStages'] = reply([])
  await again()
  expect(words()).not.toContain('Task renamed')
  const chats = ['open-1']
  expect(
    asked.filter(({ method }) => method === 'hq.workStages').map(({ params }) => params.since)
  ).toEqual([
    { known: [], chats },
    { known: ['plan-1'], chats },
    { known: ['plan-1'], chats },
    { known: ['plan-2'], chats }
  ])
})

it('a new plan joins the ones held, and a Mac back from a restart leaves no line it did not name', async () => {
  const { result } = await answers['hq.workStages']({})
  const facts = result as { tasks: object[]; plans: { stamp: string; work: object }[] }
  const plan = (key: string, task: string) => ({
    stamp: key,
    work: { ...facts.plans[0].work, key, title: key, tasks: [{ ...row('N1', 'store'), task }] }
  })
  const reply = (plans: object[]) => () => ({ result: { ...facts, plans } })
  const again = () => act(async () => void (await vi.advanceTimersByTimeAsync(30_000)))
  await show()
  answers['hq.workStages'] = reply([{ stamp: 'plan-1' }, plan('plan-new', 'Task new')])
  await again()
  expect(words()).toContain('Task T1')
  expect(words()).toContain('Task new')
  answers['hq.workStages'] = () => ({ error: { code: 'failed', message: 'restarting' } })
  await again()
  answers['hq.workStages'] = reply([{ stamp: 'plan-new' }, plan('plan-after', 'Task after')])
  await again()
  expect(words()).not.toContain('Task T1')
  expect(words()).toContain('Task new')
  expect(words()).toContain('Task after')
  expect(words()).not.toContain('Not updated')
  client = newClient()
  answers['hq.workStages'] = reply([plan('plan-last', 'Task last')])
  await show()
  expect(asked.findLast(({ method }) => method === 'hq.workStages')?.params.since).toEqual({
    known: [],
    chats: ['open-1']
  })
  expect(words()).toContain('Task last')
  expect(words()).not.toContain('Task new')
})

const FACTS = 'hq.workStages'
const again = () => act(async () => void (await vi.advanceTimersByTimeAsync(30_000)))
const sent = (method: string) =>
  asked.filter((one) => one.method === method).map(({ params }) => params)
const button = (label: RegExp) =>
  tree.root.find((node) => node.type === 'button' && label.test(node.props['aria-label'] ?? ''))
const tap = (label: RegExp) => act(async () => button(label).props.onClick())
const never = () => new Promise<Answer>(() => {})
/** The same plans with these tasks accepted, or closed in the plan. */
const facts = async (change: { accepted?: string[]; closed?: string[] }): Promise<Answer> => {
  const { result } = await answers[FACTS]({})
  type State = { task: string; current: object }
  type Plan = { stamp: string; work: { tasks: { id: string }[] } }
  const { tasks, plans, ...rest } = result as { tasks: State[]; plans: Plan[] }
  const [{ work }] = plans
  return {
    result: {
      ...rest,
      plans: [
        {
          stamp: `plan-${JSON.stringify(change)}`,
          work: {
            ...work,
            tasks: work.tasks.map((one) =>
              change.closed?.includes(one.id) ? { ...one, done: true, status: 'DONE' } : one
            )
          }
        }
      ],
      tasks: tasks.map((one, at) => {
        const current = change.accepted?.includes(one.task)
          ? { ...one.current, id: 70 + at, stage: 'accepted', by: 'owner', at: NOW }
          : { ...one.current, id: 50 + at }
        return { ...one, current, stages: [current] }
      })
    }
  }
}

it('two presses of Done send one; the task goes only with the next read', async () => {
  const before = await facts({})
  const after = await facts({ accepted: ['T1'] })
  answers[FACTS] = () => before
  let answer: (value: Answer) => void = () => {}
  answers['hq.workDone'] = () => new Promise<Answer>((resolve) => (answer = resolve))
  await show()
  const { onClick } = button(/^Done.*Task T1$/).props
  await act(async () => {
    onClick()
    onClick()
  })
  expect(sent('hq.workDone')).toEqual([
    { tasks: [expect.objectContaining({ work: 'plan', task: 'T1', seen: 50 })] }
  ])
  expect(button(/^Done.*Task T1$/).props.disabled).toBe(true)
  let read: (value: Answer) => void = () => {}
  answers[FACTS] = () => new Promise<Answer>((resolve) => (read = resolve))
  await act(async () => answer({ result: { accepted: 1, changed: 0 } }))
  expect(button(/^Done.*Task T1$/).props.disabled).toBe(true)
  await act(async () => read(after))
  expect(words()).not.toContain('Task T1')
  expect(words()).toContain('Accepted: 1')
})

it('a lost answer is never sent again by itself; only a good read frees the button', async () => {
  const before = await facts({})
  answers[FACTS] = () => before
  await show()
  answers['hq.workDone'] = () => Promise.reject(new Error('Request timed out'))
  answers[FACTS] = () => ({ error: { code: 'failed', message: 'link lost' } })
  await tap(/^Done.*Task T1$/)
  expect(words()).toContain('No answer came back')
  await again()
  expect(button(/^Done.*Task T1$/).props.disabled).toBe(true)
  answers[FACTS] = () => before
  await again()
  expect(button(/^Done.*Task T1$/).props.disabled).toBe(false)
  expect(words()).not.toContain('No answer came back')
  expect(sent('hq.workDone')).toHaveLength(1)
})

it.each([
  [
    'a refusal',
    async () => ({ error: { code: 'failed', message: 'Only the owner' } }),
    'Only the owner'
  ],
  [
    'no link',
    () => Promise.reject(new Error('Not connected: nothing was sent.')),
    'nothing was sent'
  ],
  ['news in the task', async () => ({ result: { accepted: 0, changed: 1 } }), 'something new came']
])('%s leaves the task where it was, says why, and Done works again', async (_name, reply, why) => {
  answers['hq.workDone'] = reply
  await show()
  await tap(/^Done.*Task T1$/)
  expect(words()).toContain(why)
  expect(words()).toContain('Task T1')
  expect(button(/^Done.*Task T1$/).props.disabled).toBe(false)
})

it('Done on a closed line takes the tasks it counts; Return gives back what was pressed', async () => {
  const closed = await facts({ closed: ['T2', 'T4'] })
  const accepted = await facts({ closed: ['T2', 'T4'], accepted: ['T2', 'T4'] })
  answers[FACTS] = () => closed
  answers['hq.workDone'] = () => ({ result: { accepted: 2, changed: 0 } })
  answers['hq.workReturn'] = () => ({ result: { returned: 1 } })
  await show()
  await tap(/^Done for every task of this line: 2$/)
  const [{ tasks }] = sent('hq.workDone') as { tasks: { task: string }[] }[]
  expect(tasks.map(({ task }) => task).toSorted()).toEqual(['T2', 'T4'])
  answers[FACTS] = () => accepted
  await again()
  await press('Accepted: 2')
  await tap(/^Return to Progress: Task T2$/)
  await again()
  await tap(/^Return all: 2$/)
  expect(
    sent('hq.workReturn').map(({ acceptedIds }) => (acceptedIds as number[]).toSorted())
  ).toEqual([[71], [71, 73]])
})

it('an answer of the computer he left says nothing on the next one', async () => {
  let answer: (value: Answer) => void = () => {}
  answers['hq.workDone'] = () => new Promise<Answer>((resolve) => (answer = resolve))
  await show()
  await tap(/^Done.*Task T1$/)
  client = newClient()
  await show()
  expect(button(/^Done.*Task T1$/).props.disabled).toBe(false)
  await act(async () => answer({ error: { code: 'failed', message: 'old one' } }))
  expect(words()).not.toContain('old one')
})

it('names the chat the work went on in, also after coming back; another press takes that away', async () => {
  answers['hq.liveChat'] = ({ next }) => ({
    result: {
      worktreeId: 'w9',
      ...(next ? { next: { sessionId: 'next-1', name: 'Chat two' } } : {})
    }
  })
  await show()
  await press('Task T1')
  expect(navigate.mock.calls).toEqual([['/chat/open-1']])
  await act(async () => focus.leave())
  expect(words()).toContain('“Chat open-1” passed its work on to “Chat two”')
  await act(async () =>
    tree.root
      .find((node) => String(node.type) === 'Pressable' && words(node) === 'Open “Chat two”')
      .props.onPress()
  )
  expect(opened.mock.calls.at(-1)?.[0]).toMatchObject({ sessionId: 'next-1' })
  await press('Task T4')
  expect(words()).not.toContain('passed its work on')
})

it('a chat still opens when the one after it is not known', async () => {
  answers['hq.liveChat'] = ({ next }) => (next ? never() : { result: { worktreeId: 'w9' } })
  await show()
  await press('Task T2')
  expect(navigate.mock.calls).toEqual([['/reopened']])
})

it('counts the chats without a task as the room’s feed on the Mac holds them', async () => {
  const chats = ['open-1', 'free-1', 'free-2', 'free-3'].map((id) => ({
    ...chat(id),
    repoId: id === 'free-3' ? 'r2' : 'r1'
  }))
  const wire = {
    computedAt: NOW,
    rooms: [
      {
        room: 'acme',
        active: [{ runs: [{ rows: [{ key: 'free-1' }] }] }],
        other: [],
        loose: [{ key: 'open-1' }]
      }
    ]
  } as unknown as HqBoardWire
  await show({ room: 'acme', chats, wire })
  expect(words()).toContain('1 more chat')
  await show({ room: 'acme', chats })
  expect(words()).toContain('2 more chat')
})
