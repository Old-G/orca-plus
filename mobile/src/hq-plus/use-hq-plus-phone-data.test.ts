import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HqBoardWire } from '../../../src/shared/hq-board-wire'
import type { HqChatWireItem, HqChatWireList } from '../../../src/shared/hq-chat-wire'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useHqPlusPhoneData, type HqPlusPhoneData } from './use-hq-plus-phone-data'
import { useHqPlusPhoneMap, type HqPlusPhoneMap } from './use-hq-plus-phone-map'

const chat = (id: string, extra: Partial<HqChatWireItem> = {}): HqChatWireItem => ({
  key: `wt1:${id}`,
  group: 'working',
  worktreeId: 'wt1',
  paneKey: null,
  sessionId: id,
  executionHostId: null,
  projectName: 'acme-app',
  worktreeName: 'main',
  title: `Chat ${id}`,
  preview: '',
  agentType: 'claude',
  unseen: false,
  sortAt: 1,
  color: null,
  repoId: 'r1',
  ...extra
})
const SPACES = [{ slug: 'acme', name: 'Acme', color: '#3b82f6', repoIds: ['r1'], projects: [] }]
const CLOSED = { ok: true, result: { closed: true, retirementConfirmed: true } }

function boardOf(chats: HqChatWireItem[]): HqBoardWire {
  const rows = chats.map((item) => ({
    key: item.key,
    lead: false,
    depth: 0,
    name: item.title,
    project: item.projectName,
    letters: 'AA',
    color: null,
    status: null,
    last: '',
    summary: null,
    newer: null,
    wait: null,
    ask: null,
    mr: null,
    at: 1
  }))
  const runs = rows.map((row) => ({ key: row.key, title: row.name, count: '1', rows: [row] }))
  return {
    computedAt: 1,
    rooms: [
      {
        room: null,
        active: [{ key: 'p', slug: 'acme-app', name: 'acme-app', runs }],
        other: [],
        loose: rows
      }
    ]
  }
}

let renderer: ReactTestRenderer | null = null
beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }))
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  vi.useRealTimers()
})

async function phone(first: HqChatWireItem[]) {
  let list: HqChatWireList = { items: first, publishedAt: 1, board: boardOf(first) }
  let answer: (reply: object) => void = () => {}
  let lose: (error: Error) => void = () => {}
  const closes: unknown[] = []
  const notices: string[] = []
  const sendRequest = (method: string, params: unknown): Promise<object> => {
    if (method === 'session.tabs.close') {
      closes.push(params)
      return new Promise((resolve, reject) => {
        answer = resolve
        lose = reject
      })
    }
    return Promise.resolve(
      method === 'hqProjects.chatList'
        ? { id: 'list', ok: true, result: list }
        : { id: method, ok: false, error: { code: 'unavailable', message: 'not in this test' } }
    )
  }
  // SAFETY: the hooks reach the Mac through sendRequest alone.
  const client = { sendRequest, onStateChange: () => () => {} } as unknown as RpcClient
  let data!: HqPlusPhoneData
  let map!: HqPlusPhoneMap
  function Probe(): null {
    data = useHqPlusPhoneData(client, null, true)
    map = useHqPlusPhoneMap({
      shown: true,
      client,
      hostId: 'h1',
      spaces: SPACES,
      room: null,
      items: [],
      waits: [],
      chats: data.chats,
      push: () => {},
      onNotice: (text) => notices.push(text),
      closing: data.closing
    })
    return null
  }
  const pass = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  await act(async () => {
    renderer = create(createElement(Probe))
  })
  await pass(0)
  return {
    closes,
    notices,
    pass,
    /** The chats each view draws: every view's list, the Map, and the Board's two places. */
    views: () => {
      const room = data.board!.rooms[0]
      const ids = (keys: string[]) => keys.map((key) => key.replace('wt1:', '')).sort()
      return [
        ids(data.chats.map((item) => item.key)),
        ids(map.chats.map((item) => item.key)),
        ids(
          room.active.flatMap((entry) => entry.runs.flatMap((run) => run.rows.map((r) => r.key)))
        ),
        ids(room.loose.map((row) => row.key))
      ]
    },
    publish: (items: HqChatWireItem[]) => {
      list = { items, publishedAt: list.publishedAt + 1, board: boardOf(items) }
    },
    press: (item: HqChatWireItem) => act(async () => map.closeChat!(item)),
    reply: async (value: object) => {
      await act(async () => answer({ id: 'close', ...value }))
      await pass(0)
    },
    drop: async () => {
      await act(async () => lose(new Error('socket closed')))
      await pass(0)
    }
  }
}

const everywhere = (...ids: string[]) => [ids, ids, ids, ids]

it('a chat closed on the phone leaves every HQ+ view at once', async () => {
  const [a, b] = [chat('a'), chat('b')]
  const p = await phone([a, b])
  expect(p.views()).toEqual(everywhere('a', 'b'))

  await p.press(a)
  expect(p.closes).toEqual([{ worktree: 'id:wt1', tabId: 'agent-session:a', reason: 'user' }])
  expect(p.views()).toEqual(everywhere('b'))

  // The Mac confirms, but its list is still the one from before the close.
  await p.reply(CLOSED)
  expect(p.views()).toEqual(everywhere('b'))
  p.publish([b])
  await p.pass(3_000)
  expect(p.views()).toEqual(everywhere('b'))

  // Opened again: the first read that lists it shows it.
  p.publish([a, b])
  await p.pass(30_000)
  expect(p.views()).toEqual(everywhere('a', 'b'))
})

it('a failed close brings the chat back with its reason', async () => {
  const a = chat('a')
  const p = await phone([a])
  const endings: [() => Promise<void>, string][] = [
    [
      () => p.reply({ ok: false, error: { code: 'runtime_error', message: 'tab_not_found' } }),
      'The Mac did not close «Chat a»: it is not open there.'
    ],
    [
      () => p.reply({ ok: true, result: { closed: true, refused: true } }),
      'The Mac did not close «Chat a»: it refused the close.'
    ],
    [
      () => p.reply({ ok: true, result: { closed: true } }),
      'Asked the Mac to close «Chat a»; it has not confirmed yet.'
    ],
    [() => p.drop(), 'Could not reach the Mac to close «Chat a».']
  ]
  for (const [end, reason] of endings) {
    await p.press(a)
    expect(p.views()).toEqual(everywhere())
    await end()
    expect(p.views()).toEqual(everywhere('a'))
    expect(p.notices.at(-1)).toBe(reason)
  }
})

it('a chat reopened before any read missed it shows once the Mac publishes again', async () => {
  const a = chat('a')
  const p = await phone([a])
  await p.press(a)
  await p.reply(CLOSED)
  await p.pass(3_000)
  await p.pass(30_000)
  // A Mac whose window publishes nothing new proves nothing.
  expect(p.views()).toEqual(everywhere())
  p.publish([a])
  await p.pass(30_000)
  expect(p.views()).toEqual(everywhere('a'))
})

it('a chat reopened before any read missed it shows within two minutes on an idle Mac', async () => {
  const a = chat('a')
  const p = await phone([a])
  await p.press(a)
  await p.reply(CLOSED)
  p.publish([a])
  await p.pass(3_000)
  expect(p.views()).toEqual(everywhere())
  await p.pass(90_000)
  expect(p.views()).toEqual(everywhere('a'))
})

it('× on a terminal hides the split panes that close with it, and no other tab', async () => {
  const pane = (tab: string, leaf: string) =>
    chat(`${tab}-${leaf}`, { sessionId: null, paneKey: `${tab}:${leaf}` })
  const p = await phone([pane('t1', 'x'), pane('t1', 'y'), pane('t10', 'x')])
  await p.press(pane('t1', 'x'))
  expect(p.closes).toEqual([{ worktree: 'id:wt1', tabId: 't1', reason: 'user' }])
  expect(p.views()).toEqual(everywhere('t10-x'))
})
