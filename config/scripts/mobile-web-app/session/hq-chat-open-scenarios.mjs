import { createHash } from 'node:crypto'

// Custom build (hq-chat-open): a chat tapped in HQ+ opens alone over HQ+, in the built phone page.
const WORKTREE_ID = 'repo-1::/tmp/orca-mobile-repro/orca/worktrees/manta-1'
const LEAF = 'f47ac10b-58cc-4372-a567-0e02b2c3d479'
const CHAT_PANE = `chat-tab-1:${LEAF}`
const CHAT_TEXT = 'why is my deploy failing?'
const STRUCTURED_TEXT = 'The deploy waits for one missing variable.'
const NEIGHBOUR = 'neighbour-tab'
const AGENT_SESSION_ID = 'acme-chat'
const AGENT_PANE = chatPaneKey(AGENT_SESSION_ID)

// The address chat-pane-address.ts gives a structured chat.
function chatPaneKey(sessionId) {
  const hex = createHash('sha256').update(sessionId).digest('hex')
  return `structured-agent-session-${sessionId}:${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

const chatItem = (index, fields = {}) => ({
  key: `chat-${index}`,
  group: 'working',
  worktreeId: WORKTREE_ID,
  paneKey: `filler-${index}:${LEAF}`,
  executionHostId: null,
  projectName: 'acme-app',
  worktreeName: 'main',
  title: `Background job ${index}`,
  preview: 'Running',
  agentType: 'claude',
  unseen: false,
  sortAt: Date.now() - index * 60_000,
  color: '#4a2e54',
  repoId: 'repo-1',
  ...fields
})

const terminalTab = (id, title, isActive, fields = {}) => ({
  type: 'terminal',
  id: `${id}::${LEAF}`,
  title,
  parentTabId: id,
  leafId: LEAF,
  status: 'ready',
  terminal: `${id}-term`,
  isActive,
  ...fields
})

const chatTab = () =>
  terminalTab('chat-tab-1', 'Deploy check', false, {
    launchAgent: 'omp',
    viewMode: 'chat',
    agentStatus: {
      state: 'working',
      prompt: '',
      updatedAt: Date.now(),
      stateStartedAt: Date.now(),
      agentType: 'omp',
      paneKey: CHAT_PANE,
      terminalHandle: 'chat-tab-1-term',
      stateHistory: [],
      providerSession: { key: 'session_id', id: 'mock-chat-session' }
    }
  })

const continuableTab = () =>
  terminalTab('chat-tab-1', 'Deploy check', false, {
    launchAgent: 'pi',
    agentStatus: { ...chatTab().agentStatus, agentType: 'pi' }
  })

const agentTab = (sessionId = AGENT_SESSION_ID) => ({
  type: 'agent-session',
  id: 'slot-1',
  title: 'Deploy check',
  sessionId,
  agent: 'claude',
  isActive: false
})

const CONTINUING_MAC = {
  runtimeId: 'mock-runtime',
  protocolVersion: 3,
  minCompatibleMobileVersion: 2,
  capabilities: [
    'session-tabs.continue-terminal-in-chat.v1',
    'agent-session.structured.resume-history.v1'
  ],
  graphStatus: 'ready',
  windowCount: 1,
  tabCount: 2,
  terminalCount: 2
}

function transcript(sessionId) {
  const cursor = { epoch: 'hq-chat-open', sequence: 1 }
  const text = { type: 'text', text: STRUCTURED_TEXT }
  return {
    type: 'snapshot',
    sessionId,
    fence: 1,
    page: {
      sessionId,
      epoch: cursor.epoch,
      direction: 'before',
      items: [
        {
          itemId: 'item-1',
          revision: 1,
          sequence: 1,
          observedAt: Date.now(),
          body: { kind: 'message', role: 'assistant', state: 'completed', blocks: [text] }
        }
      ],
      removedItemIds: [],
      submissions: [],
      window: { oldest: cursor, newest: cursor, nextCursor: cursor },
      hasOlder: false,
      hasNewer: false
    }
  }
}

function tabsResult(tabs) {
  const ids = tabs.map((tab) => tab.parentTabId ?? tab.id)
  return {
    worktree: WORKTREE_ID,
    publicationEpoch: 'hq-chat-open',
    snapshotVersion: 1,
    activeGroupId: 'group-1',
    activeTabId: tabs[0].id,
    activeTabType: 'terminal',
    tabGroups: [{ id: 'group-1', activeTabId: ids[0], tabOrder: ids }],
    tabs
  }
}

/** HQ+ and one workspace: the Mac shows the neighbour, the chat is open beside it unless `closed`. */
const repliesWith = ({
  closed = false,
  structured = false,
  lostOpens = 0,
  continues = false
} = {}) => {
  // `lostOpens`: the Mac lists the chat only once the page asks again. `continues`: a chat replaces the terminal.
  let listed = !closed && lostOpens === 0
  let continuedAs = null
  return (frame) => {
    const terminal = continues ? continuableTab() : chatTab()
    const chat = structured || continuedAs ? agentTab(continuedAs ?? undefined) : terminal
    const tabs = [terminalTab('neighbour', NEIGHBOUR, true), ...(listed ? [chat] : [])]
    switch (frame.method) {
      case 'mobileWeb.bundle.manifest':
        return {}
      case 'native.audio.stop':
        return { stopped: true }
      case 'hq.boardReview':
        return {}
      case 'hq.feed':
        return { now: Date.now(), sessions: [], entries: [], inbox: [] }
      case 'hqProjects.spaces':
        return {
          ok: true,
          spaces: [
            {
              slug: 'acme',
              name: 'Acme',
              color: '#3b82f6',
              repoIds: ['repo-1'],
              projects: ['acme-app'],
              isDefault: true
            }
          ]
        }
      case 'hqProjects.chatList':
        return {
          publishedAt: Date.now(),
          items: [
            ...Array.from({ length: 24 }, (_, index) => chatItem(index + 1)),
            chatItem(30, {
              key: 'chat',
              paneKey: structured ? AGENT_PANE : CHAT_PANE,
              title: 'Deploy check'
            })
          ]
        }
      case 'pulse.snapshot':
        return { people: [], waitings: [], decisions: [] }
      case 'hqProjects.settings':
        return { hqVoicePromptsEnabled: false }
      case 'session.tabs.list':
        return tabsResult(tabs)
      case 'session.tabs.subscribe':
        return [
          { type: 'snapshot', ...tabsResult(tabs) },
          { type: 'updated', ...tabsResult(tabs) }
        ]
      case 'orchestration.partyLocation':
        lostOpens -= 1
        // An answer the page cannot read proves nothing about the chat, as a dropped link does.
        return lostOpens >= 0
          ? 'lost'
          : { location: { kind: 'chat', sessionId: AGENT_SESSION_ID, worktreeId: WORKTREE_ID } }
      case 'agentSession.reveal':
        listed = true
        return {
          ok: true,
          sessionId: AGENT_SESSION_ID,
          workspaceId: WORKTREE_ID,
          agent: 'claude',
          readable: true
        }
      case 'agentSession.subscribe':
        return [transcript(frame.params.sessionId)]
      case 'status.get':
        return continues ? CONTINUING_MAC : undefined
      case 'terminal.inspectProcess':
        return {
          process: {
            foregroundProcess: 'pi',
            hasChildProcesses: true,
            childProcessEvidence: 'children'
          }
        }
      case 'terminal.wait':
        return {}
      case 'agentSession.createSupport':
        return { supported: true }
      case 'agentSession.create':
        continuedAs = frame.params.envelope.sessionId
        listed = true
        return { ok: true, value: { sessionId: continuedAs } }
      case 'session.tabs.close':
        listed = false
        return { closed: true, retirementConfirmed: true }
      default:
        return undefined
    }
  }
}

// A chat's options, commands and workers, which this mock Mac does not offer.
const STRUCTURED_CHAT_PROBES = [
  'agentSession.commands',
  'agentSession.hold',
  'agentSession.modelCatalog',
  'agentSession.options',
  'agentSession.release',
  'orchestration.workerDockRead'
]

const HQ_ROUTE = '/h/mock-host/hq'
const header = (page) => page.getByTestId('mobile-hq-chat-header')

/** Records any moment the neighbour's name is painted, however short. */
async function watchForNeighbour(page) {
  await page.evaluate((name) => {
    globalThis.neighbourSeen = false
    const look = () => {
      globalThis.neighbourSeen ||= document.body.innerText.includes(name)
      requestAnimationFrame(look)
    }
    look()
  }, NEIGHBOUR)
}

async function assertNeighbourNeverShown(page) {
  if (await page.evaluate(() => globalThis.neighbourSeen)) {
    throw new Error("the workspace's other tab was shown")
  }
}

async function openFromDrawer(page) {
  await page.getByRole('button', { name: 'Menu: waiting on you, chats, views' }).click()
  const row = page.getByText('Deploy check').first()
  await row.scrollIntoViewIfNeeded()
  const place = await row.boundingBox()
  await row.click()
  return place
}

async function assertAtHq(page) {
  await page.waitForFunction((path) => location.pathname === path, HQ_ROUTE)
  await header(page).waitFor({ state: 'detached' })
}

const shared = {
  initialRoute: { pathname: HQ_ROUTE },
  initialStorage: { 'orca:defaultSessionView': 'chat' },
  mockOptions: { nativeChat: { enabled: true, chatAgent: 'omp' } }
}

const structuredChat = (id, options) => ({
  ...shared,
  id,
  routes: ['/h/[hostId]/hq', '/h/[hostId]/session/[worktreeId]'],
  allowedUnknownMethods: STRUCTURED_CHAT_PROBES,
  replies: repliesWith({ structured: true, ...options }),
  async run({ page, shot }) {
    await watchForNeighbour(page)
    await openFromDrawer(page)
    await page.getByText(STRUCTURED_TEXT).waitFor()
    await header(page).getByText('Deploy check').waitFor()
    await shot('structured')
    await assertNeighbourNeverShown(page)
    await header(page).getByRole('button', { name: 'Back to HQ+' }).click()
    await assertAtHq(page)
  }
})

export const HQ_CHAT_OPEN_SCENARIOS = [
  {
    ...shared,
    id: 'hq-chat-alone',
    routes: ['/h/[hostId]/hq', '/h/[hostId]/session/[worktreeId]'],
    replies: repliesWith(),
    async run({ page, shot }) {
      await watchForNeighbour(page)
      const place = await openFromDrawer(page)
      await page.getByText(CHAT_TEXT).waitFor()
      await header(page).getByText('Deploy check').waitFor()
      await shot('chat')
      await assertNeighbourNeverShown(page)
      await header(page).getByRole('button', { name: 'Back to HQ+' }).click()
      await assertAtHq(page)
      await shot('back')
      const after = await page.getByText('Deploy check').first().boundingBox()
      if (Math.abs((after?.y ?? 0) - place.y) > 1) {
        throw new Error(`HQ+ came back scrolled elsewhere: ${place.y} -> ${after?.y}`)
      }
    }
  },
  {
    ...shared,
    id: 'hq-chat-close',
    routes: ['/h/[hostId]/hq', '/h/[hostId]/session/[worktreeId]'],
    replies: repliesWith(),
    async run({ page, shot }) {
      await watchForNeighbour(page)
      await openFromDrawer(page)
      await page.getByText(CHAT_TEXT).waitFor()
      await header(page).getByRole('button', { name: 'More session actions' }).click()
      await shot('menu')
      await page.getByText('Close tab', { exact: true }).click()
      await shot('closing')
      await assertAtHq(page)
      await assertNeighbourNeverShown(page)
    }
  },
  {
    ...shared,
    id: 'hq-chat-restored',
    routes: ['/h/[hostId]', '/h/[hostId]/hq'],
    // What the shell reopens a dropped document with, from the location the page reported.
    initialRoute: {
      pathname: '/h/mock-host',
      params: {
        open: `/h/mock-host/session/${encodeURIComponent(WORKTREE_ID)}?paneKey=${encodeURIComponent(CHAT_PANE)}&from=hq&hqPane=${encodeURIComponent(CHAT_PANE)}`
      }
    },
    replies: repliesWith(),
    async run({ page }) {
      await page.getByText(CHAT_TEXT).waitFor()
      await header(page).getByRole('button', { name: 'Back to HQ+' }).click()
      await assertAtHq(page)
    }
  },
  structuredChat('hq-chat-structured'),
  // The first open is lost: the page asks again instead of waiting forever or calling the chat closed.
  structuredChat('hq-chat-reopened', { lostOpens: 1 }),
  {
    ...shared,
    id: 'hq-chat-continued',
    routes: ['/h/[hostId]/hq', '/h/[hostId]/session/[worktreeId]'],
    allowedUnknownMethods: STRUCTURED_CHAT_PROBES,
    replies: repliesWith({ continues: true }),
    async run({ page, shot, post, calls, subscriptions }) {
      await watchForNeighbour(page)
      await openFromDrawer(page)
      await header(page).getByRole('button', { name: 'More session actions' }).click()
      await page.getByText('Continue in chat', { exact: true }).click()
      await page.getByText(STRUCTURED_TEXT).waitFor()
      await shot('continued')
      calls.on('agentSession.reveal', () => {
        throw new Error('a chat closed on the Mac was opened there again')
      })
      const tabs = subscriptions.get('session.tabs.subscribe')
      const neighbourOnly = tabsResult([terminalTab('neighbour', NEIGHBOUR, true)])
      await post({
        type: 'event',
        id: tabs.id,
        seq: tabs.nextSeq(),
        payload: { type: 'updated', ...neighbourOnly, snapshotVersion: 2 }
      })
      await page.getByText('This chat is closed').waitFor()
      await assertNeighbourNeverShown(page)
      await page.getByRole('button', { name: 'Back to HQ+' }).last().click()
      await assertAtHq(page)
    }
  },
  {
    ...shared,
    id: 'hq-chat-closed',
    routes: ['/h/[hostId]/hq'],
    replies: repliesWith({ closed: true }),
    async run({ page, shot }) {
      await watchForNeighbour(page)
      await openFromDrawer(page)
      await page.getByText('This chat is closed').waitFor()
      await shot('closed')
      await assertNeighbourNeverShown(page)
      await page.getByRole('button', { name: 'Back to HQ+' }).last().click()
      await assertAtHq(page)
    }
  },
  {
    ...shared,
    id: 'hq-chat-outside',
    routes: ['/h/[hostId]/session/[worktreeId]'],
    initialRoute: {
      pathname: `/h/mock-host/session/${encodeURIComponent(WORKTREE_ID)}`,
      params: { name: 'manta-1', paneKey: CHAT_PANE }
    },
    replies: repliesWith(),
    async run({ page, shot }) {
      await page.getByText(CHAT_TEXT).waitFor()
      await shot('outside')
      if ((await header(page).count()) !== 0) {
        throw new Error('a chat opened outside HQ+ lost the workspace header')
      }
    }
  }
]
