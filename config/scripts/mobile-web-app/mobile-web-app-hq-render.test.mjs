import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { buildMobileWebAppBundle } from '../build/mobile-web-app/build-mobile-web-app-bundle.mjs'
import { mobileWebAppDependenciesPresent } from './mobile-web-app-bundle-dependencies.mjs'
import {
  createBundleServer,
  installShellDouble,
  readBridgeFaultGrant,
  readBridgeProtocolVersion,
  readShellCsp
} from './preview/mobile-web-app-render-harness.mjs'

/**
 * Custom build (hq-mobile): HQ's page route in a real browser. Custom build (hq-plus-phone): the route
 * is HQ+ now — it opens on the Board; the feed painted from the Mac's replies by the desktop's rules, the drawer, the link
 * sheet, and the verbs each button sends; an approval shows its text and offers no way to send it.
 * Custom build (hq-plus-phone-map): Feed | Map — the room's tiles, a project's screen with its cards,
 * and × on a working chat that asks first.
 * `ORCA_MOBILE_WEB_RENDER_SHOT` saves a screenshot of each state for a visual check.
 */

const HOST_ROUTE = '/h/render-check-host'
const HQ_ROUTE = `${HOST_ROUTE}/hq`
const PAGE_ROUTE_PATTERNS = ['/h/[hostId]', '/h/[hostId]/hq']
const HQ_GRANTS = [
  'navigate',
  'storage',
  'externalLink',
  'haptics',
  'native.clipboard.write',
  'native.audio.start',
  'native.audio.read',
  'native.audio.stop'
]
const SHELL_HOST = {
  id: 'render-check-host',
  name: 'Render Check Host',
  endpoint: 'ws://render-check',
  lastConnected: 1
}

const NOW = Date.now()
const entry = (fields) => ({
  workspace: 'acme',
  project: 'acme-app',
  address: null,
  sessionId: null,
  personId: null,
  body: null,
  needs: 'nobody',
  status: 'done',
  replyTo: null,
  refKind: null,
  refId: null,
  links: [],
  source: 'hq-plus',
  dedupeKey: null,
  ...fields
})
const bell = (fields) => ({
  urgency: 'normal',
  refKind: null,
  refId: null,
  dedupeKey: null,
  readAt: null,
  doneAt: null,
  doneAction: null,
  ...fields
})
const REPLIES = {
  'hq.feed': {
    now: NOW,
    sessions: [],
    entries: [
      entry({
        id: 'e-chat',
        at: NOW - 30 * 60_000,
        kind: 'chat.report',
        sessionId: 's-chat',
        title: 'Release notes drafted',
        body: 'Release notes drafted and checked against the changelog.'
      }),
      entry({
        id: 'e-move',
        at: NOW - 20 * 60_000,
        kind: 'chat.report',
        address: 'acme-app/billing',
        sessionId: 's-move',
        needs: 'owner:decide',
        status: 'open',
        title: 'Billing: which plan first?',
        body: 'Which plan goes first?\n- **(a) Monthly**\n- **(b) Yearly**'
      }),
      entry({
        id: 'e-approve',
        at: NOW - 10 * 60_000,
        kind: 'approve.request',
        needs: 'owner:approve',
        status: 'open',
        refKind: 'draft',
        refId: 'd1',
        title: 'Approve: Slack · #general',
        body: 'Ann, the billing page ships today.'
      })
    ],
    inbox: [
      bell({
        id: 'i-approve',
        kind: 'outgoing-approval',
        title: 'Approve an outgoing action',
        body: 'Slack · send message',
        urgency: 'high',
        refKind: 'draft',
        refId: 'd1',
        actions: [{ id: 'approve', label: 'Approve' }],
        createdAt: NOW - 10 * 60_000
      }),
      bell({
        id: 'i-reply',
        kind: 'hq-waiting-reply',
        title: 'Bob answered: access to the dashboard',
        body: 'Bob: yes, the same keys work, access by tonight.',
        refId: JSON.stringify({
          waitingId: 'w1',
          author: 'Bob',
          project: 'acme-app',
          link: 'https://acme.slack.com/archives/C1/p1'
        }),
        actions: [
          { id: 'reply-deliver', label: 'Pass to chat' },
          { id: 'reply-open', label: 'Open' },
          { id: 'reply-skip', label: 'Skip' }
        ],
        createdAt: NOW - 5 * 60_000
      })
    ]
  },
  'hqProjects.spaces': {
    ok: true,
    spaces: [
      {
        slug: 'personal',
        name: 'Personal',
        color: '#22c55e',
        repoIds: [],
        projects: ['notes'],
        isDefault: true
      },
      { slug: 'acme', name: 'Acme', color: '#3b82f6', repoIds: ['r1'], projects: ['acme-app'] }
    ]
  },
  'hqProjects.chatList': {
    publishedAt: NOW,
    items: [
      {
        key: 'wt1\u0000structured-agent-session-s-chat',
        group: 'working',
        worktreeId: 'wt1',
        paneKey: 'pane-chat',
        executionHostId: null,
        projectName: 'acme-app',
        worktreeName: 'main',
        title: 'Release notes',
        preview: 'Drafting the release notes',
        agentType: 'claude',
        unseen: false,
        sortAt: NOW - 60_000,
        color: '#4a2e54',
        repoId: 'r1'
      }
    ]
  },
  'pulse.snapshot': {
    people: [{ id: 'p1', name: 'Bob' }],
    waitings: [
      {
        id: 'w1',
        direction: 'on-them',
        title: 'Dashboard access',
        personId: 'p1',
        project: 'acme-app',
        dueAt: null,
        createdAt: NOW - 2 * 24 * 60 * 60_000,
        source: 'manual'
      }
    ],
    decisions: []
  },
  'settings.get': { settings: { hqPath: '/Users/me/HQ' } },
  'chat.send': { delivered: true },
  'pulse.markInboxDone': { id: 'i-reply' },
  'hqProjects.runBellActionOnDesktop': { ok: true },
  'hqProjects.askHqOnDesktop': { ok: true },
  'hqProjects.settings': { hqVoicePromptsEnabled: false },
  'session.tabs.close': { closed: true, retirementConfirmed: true }
}

/** These replies carry no Board, so the Board says so. */
const BOARD_READY = 'the mac has not sent this board yet'

const QUESTION = 'Billing: which plan first?'
const ANSWER = 'Bob answered: access to the dashboard'

const bundles = mobileWebAppDependenciesPresent()
const describeRender = bundles ? describe : describe.skip

let scratch
let server
let browser
let origin
let cspHeader = null
let bridgeVersion = null
let faultGrant = null

beforeAll(async () => {
  if (!bundles) {
    return
  }
  cspHeader = await readShellCsp()
  bridgeVersion = await readBridgeProtocolVersion()
  faultGrant = await readBridgeFaultGrant()
  scratch = await mkdtemp(join(tmpdir(), 'orca-mobile-web-app-hq-plus-'))
  const built = await buildMobileWebAppBundle({ outDir: join(scratch, 'bundle') })
  const served = await createBundleServer({ outDir: built.outDir, cspHeader })
  server = served.server
  origin = served.origin
  const executablePath = process.env.ORCA_MOBILE_WEB_RENDER_BROWSER
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) })
}, 180_000)

afterAll(async () => {
  await browser?.close()
  server?.close()
  if (scratch) {
    await rm(scratch, { recursive: true, force: true })
  }
})

const waitForText = (page, text) =>
  page.waitForFunction((words) => document.body.innerText.toLowerCase().includes(words), text, {
    timeout: 30_000,
    polling: 250
  })

/** The Board has blocks named as the modes are. */
const pickMode = (page, name) =>
  page.getByRole('group', { name: 'Layout' }).getByRole('button', { name, exact: true }).click()

/** One of the Board's folding blocks: approve, asks, notes, feed. */
const block = (page, id) => page.locator(`[data-fold="${id}"]`)

/** HQ+ on its Board, with one of Your move's lines unfolded. */
async function openBoard(line = null) {
  const opened = await openHq()
  await waitForText(opened.page, 'review outgoing action')
  if (line) {
    await block(opened.page, 'asks').getByRole('button', { name: line }).click()
  }
  return opened
}

async function openHq(
  pathname = HQ_ROUTE,
  ready = BOARD_READY,
  replies = REPLIES,
  safeAreaInsets = null
) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  await page.addInitScript(installShellDouble, {
    version: bridgeVersion,
    sessionId: 'render-check-session',
    buildId: 'render-check-build',
    route: { pathname },
    host: SHELL_HOST,
    storage: {},
    faultGrant,
    grants: [faultGrant, ...HQ_GRANTS],
    pageRoutes: PAGE_ROUTE_PATTERNS,
    replies,
    ...(safeAreaInsets === null ? {} : { safeAreaInsets })
  })
  const errors = []
  page.on('pageerror', (error) => errors.push(`${error.name}: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(`console.error: ${message.text()}`)
    }
  })
  await page.goto(`${origin}/`, { waitUntil: 'load' })
  await waitForText(page, ready)
  return { page, errors }
}

async function shot(page, name) {
  const path = process.env.ORCA_MOBILE_WEB_RENDER_SHOT
  if (path) {
    await page.screenshot({ path: path.replace(/\.png$/, `${name}.png`), fullPage: true })
  }
}

const sent = (page, method) =>
  page.evaluate(
    (name) => globalThis.__orcaRenderCheckRequests.filter((request) => request.method === name),
    method
  )

describeRender('HQ+ on the phone in a real browser', () => {
  it('opens HQ+ from the worktree list header without leaving the document', async () => {
    const { page, errors } = await openHq(HOST_ROUTE, SHELL_HOST.name.toLowerCase())
    await page.getByRole('button', { name: 'HQ+' }).click()
    await waitForText(page, BOARD_READY)
    await waitForText(page, 'review outgoing action')
    expect(await page.evaluate(() => location.pathname)).toBe(HQ_ROUTE)
    expect(errors).toEqual([])
    await page.close()
  }, 60_000)

  it('paints the Board by the desktop rules, with the approval read only', async () => {
    const { page, errors } = await openBoard(QUESTION)
    const feed = block(page, 'asks')
    await feed.getByRole('button', { name: '(a) Monthly' }).waitFor()
    const asked = await feed.innerText()
    await feed.getByRole('button', { name: ANSWER }).click()
    await feed.getByRole('button', { name: 'Send answer to chat' }).waitFor()
    const text = `${asked}\n${await page.evaluate(() => document.body.innerText)}`
    expect(text).toContain('Which plan goes first?')
    expect(text).toContain('Ann, the billing page ships today.')
    expect(text).toContain('YOUR MOVE')
    expect(text).toContain('Send answer to chat')
    expect(text).toContain('→ All')
    for (const room of ['All', 'Personal', 'Acme']) {
      expect(await page.getByRole('button', { name: room, exact: true }).count()).toBe(1)
    }
    // The drawer's line about the draft only leads to its card.
    expect(await feed.getByRole('button', { name: /^Approve/ }).count()).toBe(0)
    expect(await page.getByRole('button', { name: 'Approve', exact: true }).count()).toBe(0)
    expect(await page.getByRole('button', { name: 'Reject' }).count()).toBe(0)
    await shot(page, '')
    expect(errors).toEqual([])
    await page.close()
  }, 60_000)

  it("answers the agent's question into its thread, as the desktop card does", async () => {
    const { page } = await openBoard(QUESTION)
    await page.getByRole('button', { name: '(a) Monthly' }).click()
    await page.waitForFunction(() =>
      globalThis.__orcaRenderCheckRequests.some((r) => r.method === 'chat.send')
    )
    expect(await sent(page, 'chat.send')).toEqual([
      {
        method: 'chat.send',
        params: {
          address: 'acme-app/billing',
          text: '(a) Monthly',
          replyTo: 'e-move',
          callerCwd: '/Users/me/HQ'
        }
      }
    ])
    await page.close()
  }, 60_000)

  it("passes a person's answer on in the Mac's window", async () => {
    const { page } = await openBoard(ANSWER)
    await page.getByRole('button', { name: 'Send answer to chat' }).click()
    await page.waitForFunction(() =>
      globalThis.__orcaRenderCheckRequests.some(
        (r) => r.method === 'hqProjects.runBellActionOnDesktop'
      )
    )
    expect(await sent(page, 'hqProjects.runBellActionOnDesktop')).toEqual([
      {
        method: 'hqProjects.runBellActionOnDesktop',
        params: { itemId: 'i-reply', actionId: 'reply-deliver' }
      }
    ])
    await page.close()
  }, 60_000)

  it('keeps the rest in the drawer and flashes a picked card on the Board', async () => {
    const { page, errors } = await openBoard()
    await page.getByRole('button', { name: 'Menu: waiting on you, chats, views' }).click()
    await page.waitForFunction(() => /WAITING ON YOU · 3/i.test(document.body.innerText))
    // Why: the waits are read once the drawer opens.
    await page.waitForFunction(() => document.body.innerText.includes('Bob · Dashboard access'))
    const text = await page.evaluate(() => document.body.innerText)
    expect(text).toMatch(/WE WAIT · 1/i)
    expect(text).toContain('Bob · Dashboard access')
    expect(text).toContain('Release notes')
    await shot(page, '-drawer')
    await page.getByRole('button', { name: 'Which plan goes first?' }).click()
    const drawer = page.getByTestId('hq-plus-drawer')
    await page.waitForTimeout(400)
    expect((await drawer.boundingBox())?.x ?? 0).toBeLessThan(0)
    expect(errors).toEqual([])
    await page.close()
  }, 60_000)

  it('opens a picked card in its folded Board block, each held message once', async () => {
    const { page, errors } = await openHq(HQ_ROUTE, 'the invoice for ann', {
      ...REPLIES,
      'hq.boardReview': {
        kind: 'list',
        items: [
          { draftId: 'd1', room: null, title: 'Slack · #general' },
          { draftId: 'd2', room: null, title: 'The invoice for Ann' }
        ]
      }
    })
    const block = (id) => page.locator(`[data-fold="${id}"]`)
    const review = block('approve').getByRole('button', { name: 'Review outgoing action' })
    expect(await review.count()).toBe(2)
    expect(await block('approve').locator('.hqb-fold-h').innerText()).toMatch(/2$/)
    const head = block('asks').locator('.hqb-fold-h')
    await head.click()
    const option = block('asks').getByRole('button', { name: '(a) Monthly' })
    expect(await option.isVisible()).toBe(false)
    await page.getByRole('button', { name: 'Menu: waiting on you, chats, views' }).click()
    await page.getByRole('button', { name: 'Which plan goes first?' }).click()
    await option.waitFor()
    expect(await head.getAttribute('aria-expanded')).toBe('true')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    await shot(page, '-board')
    expect(errors).toEqual([])
    await page.close()
  }, 60_000)

  it('shows the day on the Board, and keeps what was typed for a held message when its card goes', async () => {
    const day = REPLIES['hq.feed']
    const title = 'Ann: the export runs nightly now → chat (acme-app)'
    const routed = entry({ id: 'e-out', at: NOW - 60_000, kind: 'router.outcome', title })
    const { page, errors } = await openHq(HQ_ROUTE, 'the export runs nightly now', {
      ...REPLIES,
      // The Board's own read holds only what is open.
      'hq.feed#headquarters': day,
      'hq.feed': { ...day, entries: [...day.entries, routed] },
      'hq.boardReview': { kind: 'list', items: [{ draftId: 'd1', room: null, title: 'Held d1' }] },
      'hq.boardReview#preview': {
        kind: 'preview',
        preview: {
          draftId: 'd1',
          token: 'a'.repeat(64),
          expires: NOW + 600_000,
          title: 'Slack',
          target: '#general',
          thread: null,
          room: null,
          work: null,
          body: 'Ann, the billing page ships today.',
          editable: true
        }
      }
    })
    const block = page.locator('[data-fold="approve"]')
    const write = async () => {
      await block.getByRole('button', { name: 'Review outgoing action' }).click()
      await block.getByRole('button', { name: 'Request changes' }).click()
      return block.getByPlaceholder('What should the agent change?')
    }
    await (await write()).fill('Say Monday')
    await page.getByRole('button', { name: 'Search the feed' }).click()
    await page.getByRole('textbox', { name: 'Search the feed' }).fill('no such card')
    await waitForText(page, 'held d1')
    expect(await (await write()).inputValue()).toBe('Say Monday')
    expect(errors).toEqual([])
    await page.close()
  }, 60_000)

  it('asks where a link opens: Orca browser, Safari or copied', async () => {
    const { page } = await openBoard(ANSWER)
    await page.getByRole('link', { name: 'Slack ↗' }).click()
    const sheet = page.getByTestId('hq-plus-link-sheet')
    await page.waitForTimeout(400)
    const text = await sheet.innerText()
    expect(text).toContain('https://acme.slack.com/archives/C1/p1')
    expect(text).toContain('Orca Browser')
    expect(text).toContain('Safari')
    expect(text).toContain('Copy link')
    await shot(page, '-link')
    await page.close()
  }, 60_000)

  it('sends «Write to HQ» to the Ask HQ chat on the Mac', async () => {
    const { page } = await openBoard()
    await page.getByLabel('Write to HQ').fill('What did we decide about billing?')
    await page.getByRole('button', { name: 'Send' }).last().click()
    await page.waitForFunction(() => document.body.innerText.includes('Sent to Ask HQ on the Mac'))
    expect(await sent(page, 'hqProjects.askHqOnDesktop')).toEqual([
      {
        method: 'hqProjects.askHqOnDesktop',
        params: { text: 'What did we decide about billing?' }
      }
    ])
    await page.close()
  }, 60_000)

  it('HQ+ offers only Headquarters, Board and Map, and an old choice opens Board', async () => {
    const { page, errors } = await openBoard()
    const modes = page.getByRole('group', { name: 'Layout' }).getByRole('button')
    expect(await modes.allInnerTexts()).toEqual(['Headquarters', 'Board', 'Map'])
    const pressed = () => modes.evaluateAll((all) => all.map((mode) => mode.ariaPressed))
    expect(await pressed()).toEqual(['false', 'true', 'false'])
    await pickMode(page, 'Headquarters')
    expect(await pressed()).toEqual(['true', 'false', 'false'])
    await pickMode(page, 'Board')
    await waitForText(page, 'review outgoing action')
    await page.getByRole('button', { name: 'Agents and views' }).click()
    await page.waitForTimeout(400)
    const names = await page.getByRole('tab').allInnerTexts()
    expect(names).toContain('Agents')
    expect(names.filter((name) => /River|Graph/.test(name))).toEqual([])
    expect(errors).toEqual([])
    await page.close()
  }, 60_000)

  it('closes a working chat from its project card on the Board, after asking', async () => {
    const { page, errors } = await openBoard()
    const feed = block(page, 'feed')
    await feed.getByRole('tab', { name: 'Projects' }).click()
    await shot(page, '-projects')
    expect(await feed.innerText()).toContain('Release notes drafted')
    await feed.getByRole('button', { name: 'Close chat Release notes' }).click()
    expect(await feed.innerText()).toContain('Chat is working — close?')
    expect(await sent(page, 'session.tabs.close')).toEqual([])
    await feed.getByRole('button', { name: 'Close', exact: true }).click()
    await page.waitForFunction(() =>
      globalThis.__orcaRenderCheckRequests.some((r) => r.method === 'session.tabs.close')
    )
    expect(await sent(page, 'session.tabs.close')).toEqual([
      {
        method: 'session.tabs.close',
        params: { worktree: 'id:wt1', tabId: 'agent-session:s-chat', reason: 'user' }
      }
    ])
    expect(errors).toEqual([])
    await page.close()
  }, 60_000)

  it('shows the Map: room → tiles → project → its card, × on a working chat asks', async () => {
    const { page, errors } = await openBoard()
    await pickMode(page, 'Map')
    await page.getByRole('button', { name: 'Acme', exact: true }).click()
    await page.waitForFunction(() => /acme · from outside/i.test(document.body.innerText))
    const map = page.getByTestId('hq-plus-map')
    await page.waitForFunction(() => /\d+\s*YOUR MOVE/.test(document.body.innerText))
    expect(await map.innerText()).toMatch(/acme-\u200b?app/)
    expect(await page.getByRole('button', { name: 'Open chats' }).innerText()).toContain('1')
    await shot(page, '-map')
    await page.getByRole('button', { name: 'Project acme-app' }).click()
    const project = page.getByTestId('hq-plus-project')
    await page.waitForTimeout(400)
    await project.getByRole('button', { name: QUESTION }).click()
    await project.getByRole('button', { name: '(a) Monthly' }).waitFor()
    const text = await project.innerText()
    expect(text).toContain('Which plan goes first?')
    expect(text).toMatch(/We wait · 1/i)
    expect(text).toContain('Bob')
    expect(text).toContain('Release notes')
    await shot(page, '-project')
    await project.getByRole('button', { name: 'Close chat Release notes' }).click()
    expect(await project.innerText()).toContain('Chat is working — close?')
    expect(await sent(page, 'session.tabs.close')).toEqual([])
    await shot(page, '-close')
    await project.getByRole('button', { name: 'Close', exact: true }).click()
    await page.waitForFunction(() =>
      globalThis.__orcaRenderCheckRequests.some((r) => r.method === 'session.tabs.close')
    )
    expect(await sent(page, 'session.tabs.close')).toEqual([
      {
        method: 'session.tabs.close',
        params: { worktree: 'id:wt1', tabId: 'agent-session:s-chat', reason: 'user' }
      }
    ])
    await project.getByRole('button', { name: 'Back to the Map' }).click()
    await page.getByRole('button', { name: 'Your move on the Board' }).click()
    await waitForText(page, 'review outgoing action')
    expect(errors).toEqual([])
    await page.close()
  }, 90_000)
})
