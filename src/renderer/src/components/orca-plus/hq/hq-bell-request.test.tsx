// @vitest-environment happy-dom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'

const CHAT = vi.hoisted(() => ({
  kind: 'chat',
  key: 'wt-1\u0000tab-1',
  repoId: 'repo-1',
  projectName: 'acme-api',
  worktreeId: 'wt-1',
  worktreeName: 'main',
  group: 'needs',
  sortAt: 1,
  hostKind: 'local',
  tab: { id: 'tab-1', entityId: 'claude_s1', label: 'Fix login' }
}))

vi.mock('./use-hq-web-settings', () => ({ useHqWebSettings: () => {} }))
vi.mock('./use-hq-spaces', () => {
  const spaces = { spaces: [], active: null, shows: () => true, setActive: () => {} }
  return { useHqSpaces: () => spaces }
})
vi.mock('./use-hq-chat-list', async (original) => {
  const list = { items: [CHAT] }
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
vi.mock('../hq-plus/use-hq-plus-data', async (original) => {
  const data = {
    feed: { entries: [], inbox: [], waits: [], decisions: [] },
    waits: [],
    people: [],
    sessions: null,
    stats: null,
    upcoming: [],
    chatLinks: null,
    error: null,
    reload: () => {},
    afterRead: () => () => {}
  }
  return { ...(await original<object>()), useHqPlusData: () => data }
})
vi.mock('./HqNotesTab', () => ({ HqNotesTab: () => <p>notes page</p> }))
vi.mock('../hq-plus/HqPlusAgents', () => ({ HqPlusAgents: () => <p>agents page</p> }))
vi.mock('../hq-plus/HqPlusReportView', () => ({
  HqPlusReportView: ({ path }: { path: string | null }) => <p>report {path}</p>
}))
vi.mock('../hq-plus/HqPlusChatSession', () => ({
  HqPlusChatSession: ({ item }: { item: typeof CHAT }) => <p>chat {item.tab.label}</p>,
  HqPlusChatBar: () => null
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
import { readHqPlusMapView, saveHqPlusMapView } from '../hq-plus/hq-plus-map-view'
import { saveHqPlusViewState } from '../hq-plus/hq-plus-view-state'
import { setHqPlusLayout, type HqPlusMode } from '../hq-plus/hq-plus-layout'
import { openPulseBellItemTarget } from '../pulse-bell/pulse-bell-actions'
import { openHqChat } from './hq-chat-open'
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

// Why: a widened panel covers the blocks, and a thread on view leaves its rows out of them.
const block = (name: string) =>
  !document.querySelector('[data-wide]') &&
  screen.queryByText('whole log') === null &&
  screen
    .queryByRole('region', { name })
    ?.querySelector('.hqb-fold-h')
    ?.getAttribute('aria-expanded') === 'true'
const page = (name: string, text: string) =>
  screen.queryByRole('tab', { name })?.getAttribute('aria-selected') === 'true' &&
  screen.queryByText(text) !== null

/** What the owner clicked, and whether the screen shows it. */
const REQUESTS: Record<string, [PulseInboxItem | 'chat', () => boolean]> = {
  'a chat': ['chat', () => screen.queryByText('chat Fix login') !== null],
  'a report': [item('hq-report', 'daily/a.md'), () => page('Reports', 'report daily/a.md')],
  'a promise due': [item('hq-promise-due'), () => page('Notes', 'notes page')],
  'a reminder': [item('hq-remind'), () => page('Notes', 'notes page')],
  'deferred chats': [item('hq-deferred'), () => page('Agents', 'agents page')],
  'a Slack request': [item('slack-request', '{}'), () => block('Approve') && block('Your move')],
  'the Slack digest': [item('slack-digest'), () => block('Approve') && block('Your move')],
  'the briefing': [item('hq-briefing'), () => block('Approve') && block('Your move')],
  'a held message': [item('hq-intake', null, 'hq-incoming-review'), () => block('Approve')]
}

const nothing = new Proxy(
  {},
  {
    get: (_, method) =>
      String(method).startsWith('on') ? () => () => {} : () => Promise.resolve(null)
  }
)

// Why: both screens load lazily, and the first load outlasts a wait.
beforeAll(async () => {
  await Promise.all([import('../hq-plus/HqPlusScreen'), import('../hq-plus/HeadquartersScreen')])
}, 120_000)

beforeEach(() => {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: new Proxy({}, { get: () => nothing })
  })
})

afterEach(cleanup)

/** Every page starts hidden the way the owner can leave it, so only the request can bring it out. */
function leave(saved: HqPlusMode, opened: boolean): void {
  setHqPlusLayout(saved)
  saveHqPlusMapView({ dockFolded: true })
  saveHqPlusViewState({
    tab: 'people',
    chatKey: null,
    chatFolded: true,
    reportPath: null,
    scope: 'thread-1',
    wide: true
  })
  localStorage.setItem('orca-plus.hq-plus-fold.approve', 'closed')
  localStorage.setItem('orca-plus.hq-plus-fold.asks', 'closed')
  useAppStore.setState({ activeView: opened ? 'hq' : 'terminal' })
}

async function shows(saved: HqPlusMode, name: string, opened: boolean): Promise<boolean> {
  leave(saved, opened)
  const [target, seen] = REQUESTS[name] ?? ['chat', () => false]
  const ask = (): void => {
    if (target === 'chat') {
      openHqChat(CHAT.key)
    } else {
      openPulseBellItemTarget(target)
    }
  }
  if (opened) {
    render(<HqScreen />)
    await waitFor(() => expect(document.querySelector('.hq-plus')).toBeTruthy())
    await act(async () => ask())
  } else {
    ask()
    render(<HqScreen />)
  }
  const ok = await waitFor(() => expect(seen()).toBe(true), { timeout: 400 }).then(
    () => true,
    () => false
  )
  cleanup()
  // Why: only a page shown over the Map may open the panel the owner folded there.
  return ok && (saved === 'map' || readHqPlusMapView().dockFolded)
}

describe('requests from the bell', () => {
  it('every bell request opens what it names, whatever screen was saved', async () => {
    const lost: string[] = []
    for (const saved of ['headquarters', 'board', 'map'] as const) {
      for (const opened of [true, false]) {
        for (const name of Object.keys(REQUESTS)) {
          if (!(await shows(saved, name, opened))) {
            lost.push(`${name} · ${saved} · HQ+ ${opened ? 'open' : 'closed'}`)
          }
        }
      }
    }
    expect(lost).toEqual([])
  }, 240_000)
})
