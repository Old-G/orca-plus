// Router v3 T11 (owner 04.12): a 👾 on an alert in a channel whose project has no live chat. The model's
// weak pick (a help-desk chat of another project) is not sent — the card waits for «Send»; a «nothing
// fits» answer gives a card with «New chat in <the channel's project>» and two near chats, and no chat
// starts by itself. The channel's project comes from HQ's slack-channels.yaml, not from the code.
import { describe, expect, it, vi } from 'vitest'
import type { HqRouterChat } from '../../shared/hq-router'
import type { HqIntake } from '../../shared/hq-slack-intake'
import { parseHqSlackChannels } from '../../shared/hq-slack-channels'
import type { HqProjectPage } from '../../shared/hq-project-pages'
import { gateAndLogRoute } from './hq-router-auto-gate'
import { routeHqIntake, type HqRouterDeps } from './hq-router'
import { applyNoChat, type HqRouterNoChatDeps } from './hq-router-fallback'
import { hqRouterNoChatDeps } from './hq-router-fallback-deps'
import { sendFirstCard } from './hq-router-send-first'
import type { HqRouterSendFirstDeps } from './hq-router-send-first'
import { guessHqIntake, type HqIntakeDraft } from './hq-slack-intake-suggest'

const NOW = 1_792_700_000_000
const ALERTS = 'C0ALERTS00'

const page = (slug: string, repoId: string): HqProjectPage => ({
  repoId,
  slug,
  title: slug,
  status: 'active',
  group: null,
  relations: []
})
const PAGES = [page('acme-support', 'repo-support'), page('acme-agents', 'repo-agents')]

const chat = (id: string, title: string, project: string, repoId: string): HqRouterChat => ({
  sessionId: id,
  title,
  project,
  repoId,
  role: 'worker',
  leadId: null,
  taskRef: null,
  lastReport: null,
  waitsOnAuthor: [],
  lastActivityAt: NOW - 60_000
})
// No chat of acme-support is open; the nearest is a help-desk chat of another project.
const CHATS = [
  chat('help', 'Help Desk: defer boundary client/internal', 'acme-agents', 'repo-agents'),
  chat('pay', 'Pay: retry window', 'acme-pay', 'repo-pay'),
  chat('site', 'Site: banner', 'acme-site', 'repo-site')
]

const draft: HqIntakeDraft = {
  channel: ALERTS,
  ts: '1792700000.000100',
  threadTs: null,
  author: 'Alert Bot',
  authorSlackId: 'B1',
  venue: 'channel',
  text: '🛑 Repeat-cancel hold did not apply — an agent is needed. https://desk.acme.example/tickets/42',
  links: ['https://desk.acme.example/tickets/42'],
  files: [],
  permalink: null,
  at: NOW
}

function routerDeps(jevChoice: string): HqRouterDeps {
  return {
    chats: () => CHATS,
    crumb: () => null,
    boundChat: () => null,
    history: () => [],
    waitsOn: () => new Map(),
    jev: async () => ({
      answers: { target: { choice: jevChoice, probabilities: { [jevChoice]: 0.55 } } }
    }),
    fallback: async () => ({ ok: false, error: 'off' }),
    now: () => NOW
  }
}

const gateDeps = {
  settings: {},
  router: { autoRecords: () => new Map(), logRoute: vi.fn() },
  key: `slack-intake:${ALERTS}:${draft.ts}`
}

async function cardFor(jevChoice: string): Promise<HqIntake> {
  const guess = await guessHqIntake(draft, {
    pages: async () => PAGES,
    channelProject: async (channel) =>
      parseHqSlackChannels(`channels:\n  ${ALERTS}: acme-support  # alerts\n`)[channel] ?? null,
    authorProjects: () => [],
    generate: async () => ({ ok: true, text: '{"project": "acme-agents", "summary": "Alert"}' })
  })
  const routed = await routeHqIntake(draft, routerDeps(jevChoice))
  const route = gateAndLogRoute(routed, { mark: true, ...gateDeps }, NOW)
  return { ...draft, ...guess, route }
}

describe('router T11: no weak guesses', () => {
  it('the channel map is read from the file; comments and junk lines do not count', () => {
    expect(
      parseHqSlackChannels(
        '# map\nchannels:\n  C0ALERTS00: acme-support   # alerts\n  "C0OTHER000": acme-site\n  bad line\nother:\n  C0NOPE0000: x\n'
      )
    ).toEqual({ C0ALERTS00: 'acme-support', C0OTHER000: 'acme-site' })
    expect(parseHqSlackChannels(null)).toEqual({})
  })

  it('a weak model pick is not sent: the card waits for «Send» and names the channel’s project', async () => {
    const card = await cardFor('1')
    expect(card.route).toMatchObject({ target: 'help', how: 'model', auto: false })
    expect(card.route?.sendFirst).toBeUndefined()
    expect(card).toMatchObject({ project: 'acme-support', repoId: 'repo-support' })
    const deliver = vi.fn(async () => true)
    const out = await sendFirstCard(card, { deliver } as unknown as HqRouterSendFirstDeps)
    expect(out).toBe(card)
    expect(deliver).not.toHaveBeenCalled()
  })

  it('«nothing fits»: «New chat in acme-support» plus two near chats, and no chat starts by itself', async () => {
    const card = await cardFor('new')
    expect(card.route).toMatchObject({ target: 'new', how: 'model', auto: false })
    expect(card.route?.sendFirst).toBeUndefined()
    expect(card.route?.alternatives).toHaveLength(2)

    const settings = {}
    const store = { getSettings: () => settings, getRepos: () => [] }
    const wired = hqRouterNoChatDeps(store as never, {} as never, {} as never)
    expect(wired.autoOn()).toBe(false)
    const start = vi.fn(async () => ({ sessionId: 'n', title: 'New' }))
    const deps: HqRouterNoChatDeps = {
      autoOn: wired.autoOn,
      hqRepoId: () => null,
      gone: () => false,
      freePercent: () => 90,
      minFree: () => 40,
      start,
      sends: () => [],
      recordSend: vi.fn(),
      markAuto: vi.fn(),
      rewriteOutcome: vi.fn(),
      now: () => NOW
    }
    const cards = new Map([['k', card]])
    await applyNoChat(cards, new Map(), new Set(), deps)
    expect(start).not.toHaveBeenCalled()
    const placed = cards.get('k')
    expect(placed?.sent).toBeUndefined()
    expect(placed?.noChat).toMatchObject({
      pick: 'project',
      project: { repoId: 'repo-support', name: 'acme-support' }
    })

    // A guessed chat that is gone: the channel's project still names the new chat.
    const gone = new Map([['g', await cardFor('1')]])
    await applyNoChat(gone, new Map(), new Set(), { ...deps, gone: () => true })
    expect(gone.get('g')?.noChat).toMatchObject({ pick: 'project', project: { name: 'acme-support' } })
    expect(start).not.toHaveBeenCalled()

    // The owner's explicit setting brings T4's start back.
    Object.assign(settings, { hqRouterNoChatAuto: true })
    expect(wired.autoOn()).toBe(true)
  })
})
