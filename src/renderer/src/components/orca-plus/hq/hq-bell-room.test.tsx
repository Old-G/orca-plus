// @vitest-environment happy-dom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', async (original) => {
  const { toast } = await original<{ toast: object }>()
  return {
    ...(await original<object>()),
    toast: Object.assign(() => {}, toast, { error: toastError })
  }
})
vi.mock('./use-hq-web-settings', () => ({ useHqWebSettings: () => {} }))
const ROOMS = vi.hoisted(() => [
  { slug: 'room-a', name: 'A', projects: ['acme-api'], repoIds: [], color: null },
  { slug: 'room-b', name: 'B', projects: ['beta-app'], repoIds: [], color: null }
])
vi.mock('./use-hq-spaces', async () => {
  const { useAppStore: store } = await import('@/store')
  const { hqSpaceShows } = await import('../../../../../shared/hq-spaces')
  const setActive = (slug: string | null) =>
    store.setState({ settings: { ...store.getState().settings, hqActiveSpace: slug } as never })
  return {
    useHqSpaces: () => {
      const slug = store((state) => state.settings?.hqActiveSpace ?? null)
      const spaces = ROOMS as never
      return {
        spaces: ROOMS,
        active: ROOMS.find((room) => room.slug === slug) ?? null,
        shows: (ref: object) => hqSpaceShows(spaces, slug, ref),
        stripeOf: () => null,
        usesSource: () => true,
        setActive
      }
    }
  }
})
vi.mock('./use-hq-chat-list', async (original) => {
  const list = { items: [] as never[] }
  return {
    ...(await original<object>()),
    useHqChatList: () => list,
    useHqProjectColor: () => () => '#888'
  }
})
vi.mock('../hq-plus/hq-plus-close-chat', async (original) => ({
  ...(await original<object>()),
  useHqPlusOpenChats: (items: unknown) => items
}))
const DATA = vi.hoisted(() => ({
  current: { feed: null as unknown, waits: [] as unknown[] },
  listeners: new Set<() => void>(),
  awaited: new Set<() => void>(),
  slow: false
}))
vi.mock('../hq-plus/use-hq-plus-data', async (original) => {
  const { useMemo, useSyncExternalStore } = await import('react')
  const data = {
    people: [],
    sessions: null,
    stats: null,
    upcoming: [],
    chatLinks: null,
    error: null,
    reload: () => {},
    afterRead: (run: () => void) => {
      if (DATA.slow) {
        DATA.awaited.add(run)
      } else {
        queueMicrotask(run)
      }
      return () => DATA.awaited.delete(run)
    }
  }
  return {
    ...(await original<object>()),
    useHqPlusData: () => {
      const read = useSyncExternalStore(
        (listener) => {
          DATA.listeners.add(listener)
          return () => DATA.listeners.delete(listener)
        },
        () => DATA.current
      )
      return useMemo(() => ({ ...data, ...read }), [read])
    }
  }
})
vi.mock('./HqNotesTab', () => ({ HqNotesTab: () => <p>notes page</p> }))
vi.mock('../hq-plus/HqPlusAgents', () => ({ HqPlusAgents: () => <p>agents page</p> }))
vi.mock('../hq-plus/HqPlusReportView', () => ({
  HqPlusReportView: ({ path }: { path: string | null }) => <p>report {path}</p>
}))
vi.mock('../hq-plus/HqPlusWork', () => ({ HqPlusWork: () => <p>chat tree</p> }))
vi.mock('../hq-plus/HqPlusMap', () => ({ HqPlusMap: () => <p>map</p> }))
vi.mock('../hq-plus/HeadquartersFeed', async (original) => ({
  ...(await original<object>()),
  HeadquartersFeed: () => <p>headquarters</p>
}))
vi.mock('../pulse-bell/PulseBellButton', () => ({ PulseBellButton: () => null }))
vi.mock('../theme/OrcaPlusThemeMenu', () => ({ OrcaPlusThemeMenu: () => null }))

import { useAppStore } from '@/store'
import { saveHqPlusViewState } from '../hq-plus/hq-plus-view-state'
import { setHqPlusLayout } from '../hq-plus/hq-plus-layout'
import { openPulseBellItemTarget, runPulseBellAction } from '../pulse-bell/pulse-bell-actions'
import { sendHqRoutePromptTo } from '../pulse-bell/hq-route-send'
import { legacyReplyAvailable } from '../pulse-bell/hq-waiting-reply-reservation'
import { scoutHandoff } from '../slack-requests/hq-legacy-scout'
import { editHqSlackRequest } from '../slack-requests/hq-slack-request-actions'
import { openHqScreen } from './hq-view'
import HqScreen from './HqScreen'

const item = (kind: string, refId: string | null = null, actionId = 'open'): PulseInboxItem => ({
  id: 'item-1',
  kind,
  title: 't',
  body: null,
  urgency: 'normal',
  refKind: null,
  refId,
  actions: [{ id: actionId, label: 'Open' }],
  dedupeKey: null,
  createdAt: 1,
  readAt: null,
  doneAt: null,
  doneAction: null
})

const review = (id: string, project: string | null): PulseInboxItem => ({
  ...item('hq-intake', JSON.stringify({ project }), 'hq-incoming-review'),
  id,
  createdAt: Date.now()
})
const request = (id: string, project: string): PulseInboxItem => ({
  ...item('slack-request', JSON.stringify({ id: `req-${id}`, kind: 'do', project })),
  id,
  createdAt: Date.now()
})
const answerRef = (project: string) => ({
  waitingId: 'wait-1',
  sessionId: null,
  worktreeId: null,
  project,
  question: 'The old price or the new one?',
  askedAt: 1,
  author: 'Ann',
  replyTs: '1799999000.000100',
  reply: 'The new one',
  link: null
})
const answer = (id: string, project: string): PulseInboxItem => ({
  ...item('hq-waiting-reply', JSON.stringify(answerRef(project))),
  id,
  createdAt: Date.now()
})
const note = (id: string, project: string) => ({
  id,
  project,
  title: 'Send it',
  direction: 'on-me'
})

const nothing = new Proxy(
  {},
  {
    get: (_, method) =>
      String(method).startsWith('on') ? () => () => {} : () => Promise.resolve(null)
  }
)

const bell = new Proxy(nothing, {
  get: (target, method) =>
    method === 'list' ? () => Promise.resolve([]) : Reflect.get(target, method)
})

function read(inbox: PulseInboxItem[], waits: unknown[] = []): void {
  DATA.current = { feed: { entries: [], inbox, waits: [], decisions: [] }, waits }
  DATA.listeners.forEach((listener) => listener())
  DATA.awaited.forEach((run) => run())
  DATA.awaited.clear()
}

const room = () => useAppStore.getState().settings?.hqActiveSpace ?? null
const onView = (id: string) => document.getElementById(`hqp-inbox:${id}`) !== null
const unfolded = (name: string) =>
  screen
    .queryByRole('region', { name })
    ?.querySelector('.hqb-fold-h')
    ?.getAttribute('aria-expanded') === 'true'

// Why: both screens load lazily, and the first load outlasts a wait.
beforeAll(async () => {
  await Promise.all([import('../hq-plus/HqPlusScreen'), import('../hq-plus/HeadquartersScreen')])
}, 120_000)

beforeEach(() => {
  DATA.slow = false
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: new Proxy(
      {},
      {
        get: (_, name) => (name === 'pulseBell' ? bell : nothing)
      }
    )
  })
  localStorage.clear()
  setHqPlusLayout('board')
  saveHqPlusViewState({
    tab: 'people',
    chatKey: null,
    chatFolded: true,
    reportPath: null,
    scope: null,
    wide: false
  })
  useAppStore.setState({
    activeView: 'hq',
    settings: { ...useAppStore.getState().settings, hqActiveSpace: 'room-a' } as never
  })
  read([])
})

afterEach(cleanup)

async function ask(open: () => unknown): Promise<void> {
  await act(async () => {
    await open()
  })
}

describe('a card asked for from another room', () => {
  const held = review('held', 'beta-app')
  const slack = request('slack', 'beta-app')
  const replied = answer('replied', 'beta-app')
  const ways: Record<string, [PulseInboxItem, () => unknown]> = {
    'the bell on a held message': [held, () => runPulseBellAction(held, 'hq-incoming-review')],
    'a push on a held message': [held, () => openPulseBellItemTarget(held)],
    'a push on a Slack request': [slack, () => openPulseBellItemTarget(slack)],
    'a push on an answer no chat waits for': [replied, () => openPulseBellItemTarget(replied)],
    'Edit on a Slack request': [slack, () => editHqSlackRequest('req-slack')]
  }
  for (const [name, [target, open]] of Object.entries(ways)) {
    it(`${name} opens its room with the card on view`, async () => {
      localStorage.setItem('orca-plus.hq-plus-fold.asks', 'closed')
      read([target])
      render(<HqScreen />)
      await waitFor(() => expect(document.querySelector('.hq-plus')).toBeTruthy())
      expect(onView(target.id)).toBe(false)
      await ask(open)
      await waitFor(() => expect([room(), onView(target.id)]).toEqual(['room-b', true]))
    }, 30_000)

    it(`${name} does so when HQ was closed`, async () => {
      read([target])
      await ask(open)
      render(<HqScreen />)
      await waitFor(() => expect([room(), onView(target.id)]).toEqual(['room-b', true]))
    }, 30_000)
  }

  for (const kind of ['hq-remind', 'hq-promise-due']) {
    it(`${kind} opens the room its note is in`, async () => {
      read([], [note('note-1', 'beta-app')])
      render(<HqScreen />)
      await ask(() => openPulseBellItemTarget(item(kind, 'note-1')))
      await waitFor(() => expect(room()).toBe('room-b'))
    }, 30_000)
  }

  const toasts: Record<string, [PulseInboxItem, () => Promise<unknown>]> = {
    'a send that was refused': [
      held,
      () =>
        sendHqRoutePromptTo(
          { kind: 'chat', chat: { sessionId: 'gone' } } as never,
          'go',
          { id: 'held', refId: held.refId ?? '' },
          async () => false
        )
    ],
    'an answer that changed': [replied, () => legacyReplyAvailable(answerRef('beta-app'))],
    'a Slack request that changed': [slack, () => scoutHandoff('req-slack')]
  }
  for (const [name, [target, refuse]] of Object.entries(toasts)) {
    it(`Open on the toast of ${name} opens its room`, async () => {
      toastError.mockClear()
      read([target])
      render(<HqScreen />)
      await ask(refuse)
      expect(toastError).toHaveBeenCalledTimes(1)
      await ask(() => toastError.mock.calls[0]?.[1].action.onClick())
      await waitFor(() => expect([room(), onView(target.id)]).toEqual(['room-b', true]))
    }, 30_000)
  }

  it('stays in the room when the card already shows there', async () => {
    const here = review('here', 'acme-api')
    const nowhere = review('nowhere', null)
    read([here, nowhere])
    render(<HqScreen />)
    for (const target of [here, nowhere]) {
      await ask(() => openPulseBellItemTarget(target))
      await waitFor(() => expect(onView(target.id)).toBe(true))
      expect(room()).toBe('room-a')
    }
  }, 30_000)

  it('shows every room when no room or no card is known', async () => {
    const lost = request('lost', 'gone-project')
    read([lost])
    render(<HqScreen />)
    await ask(() => openPulseBellItemTarget(lost))
    await waitFor(() => expect([room(), onView('lost')]).toEqual([null, true]))
    await ask(() =>
      useAppStore.setState({
        settings: { ...useAppStore.getState().settings, hqActiveSpace: 'room-a' } as never
      })
    )
    await ask(() => openPulseBellItemTarget(review('closed-long-ago', 'beta-app')))
    await waitFor(() => expect(room()).toBe(null))
  }, 30_000)

  it('waits for a read begun after the ask before it takes the card for gone', async () => {
    DATA.slow = true
    const mine = review('mine', 'acme-api')
    render(<HqScreen />)
    await waitFor(() => expect(document.querySelector('.hq-plus')).toBeTruthy())
    await ask(() => openPulseBellItemTarget(mine))
    expect(room()).toBe('room-a')
    await act(async () => read([mine]))
    await waitFor(() => expect(onView('mine')).toBe(true))
    expect(room()).toBe('room-a')
    await ask(() => openPulseBellItemTarget(held))
    await act(async () => read([mine, held]))
    await waitFor(() => expect([room(), onView('held')]).toEqual(['room-b', true]))
  }, 30_000)

  it('a push on an answer left to the owner opens its card in the web client', async () => {
    vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
    try {
      const byHand = {
        ...replied,
        refId: JSON.stringify({ ...answerRef('beta-app'), byHand: true })
      }
      read([byHand])
      render(<HqScreen />)
      await ask(() => openPulseBellItemTarget(byHand))
      await waitFor(() => expect([room(), onView('replied')]).toEqual(['room-b', true]))
    } finally {
      vi.unstubAllGlobals()
    }
  }, 30_000)

  it('finds a request folded under a newer one of the same task', async () => {
    const comment = (n: number): PulseInboxItem => ({
      ...item(
        'slack-request',
        JSON.stringify({
          id: `clickup:abc123:${n}`,
          kind: 'answer',
          project: 'acme-api',
          link: 'https://app.clickup.com/t/abc123'
        }),
        'slack-answer'
      ),
      id: `comment-${n}`,
      refKind: 'slack-request',
      createdAt: Date.now() - 60_000 * (3 - n)
    })
    read([comment(1), comment(2)])
    render(<HqScreen />)
    await waitFor(() => expect(document.querySelector('.hq-plus')).toBeTruthy())
    await ask(() => openPulseBellItemTarget(comment(1)))
    await waitFor(() => expect(document.querySelector('[data-flash="true"]')).toBeTruthy())
    expect(room()).toBe('room-a')
  }, 30_000)

  it('leaves a room that no longer exists', async () => {
    useAppStore.setState({
      settings: { ...useAppStore.getState().settings, hqActiveSpace: 'removed' } as never
    })
    read([held])
    render(<HqScreen />)
    await ask(() => openPulseBellItemTarget(held))
    await waitFor(() => expect(onView('held')).toBe(true))
  }, 30_000)

  it('acts once: a room picked by hand afterwards stays', async () => {
    read([held])
    render(<HqScreen />)
    await ask(() => openPulseBellItemTarget(held))
    await waitFor(() => expect(room()).toBe('room-b'))
    await ask(() =>
      useAppStore.setState({
        settings: { ...useAppStore.getState().settings, hqActiveSpace: 'room-a' } as never
      })
    )
    await act(async () => read([held, review('next', 'beta-app')]))
    expect(room()).toBe('room-a')
  }, 30_000)
})

describe('an ask to unfold a block that is not there', () => {
  it('is dropped, so a block folded by the owner stays folded', async () => {
    localStorage.setItem('orca-plus.hq-plus-fold.asks', 'closed')
    render(<HqScreen />)
    await waitFor(() => expect(document.querySelector('.hq-plus')).toBeTruthy())
    expect(screen.queryByRole('region', { name: 'Your move' })).toBeNull()
    await ask(() => openHqScreen('today'))
    await act(async () => read([request('later', 'acme-api')]))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Your move' })).toBeTruthy())
    expect(unfolded('Your move')).toBe(false)
  }, 30_000)

  it('waits for the first read of the feed', async () => {
    localStorage.setItem('orca-plus.hq-plus-fold.asks', 'closed')
    DATA.current = { feed: null, waits: [] }
    openHqScreen('today')
    render(<HqScreen />)
    await waitFor(() => expect(document.querySelector('.hq-plus')).toBeTruthy())
    await act(async () => read([request('first', 'acme-api')]))
    await waitFor(() => expect(unfolded('Your move')).toBe(true))
  }, 30_000)
})
