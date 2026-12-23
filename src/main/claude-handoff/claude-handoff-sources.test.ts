import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { HQ_JOURNAL_KIND } from '../../shared/hq-journal'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import type { EnrichedAgentHookEventPayload } from '../agent-hooks/server/rows/status-row-types'
import { createClaudeHandoffOffers } from './claude-handoff-offers'
import { createClaudeHandoffSources } from './claude-handoff-sources'
import { readClaudeHandoffWorktreeFile } from './claude-handoff-worktree-files'

const SESSION = '4f04db91-1411-46e9-a162-c32939fec119'
const CHAT = 'claude_old'
const TAB = `structured-agent-session-${CHAT}`

let root: string
let db: PulseDb

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'handoff-sources-'))
  db = new PulseDb(':memory:')
})

afterEach(() => {
  db.close()
  rmSync(root, { recursive: true, force: true })
})

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString()

function put(path: string, workspace: string, created: string, prompt = 'Go on.'): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(
    path,
    [
      '---',
      'type: strata-handoff',
      `session: ${SESSION}`,
      `created: ${created}`,
      `workspace: ${workspace}`,
      '---',
      '## Prompt',
      '```text',
      prompt,
      '```',
      ''
    ].join('\n')
  )
}

function setup(repoOver: Record<string, unknown> = {}) {
  const main = join(root, 'acme')
  const home = join(root, 'home-a')
  mkdirSync(main, { recursive: true })
  const repo = { id: 'repo-1', path: main, displayName: 'acme', connectionId: null, ...repoOver }
  const feature = `repo-1::${join(root, 'acme-feature')}`
  const store = {
    getRepo: (id: string) => (id === repo.id ? repo : undefined),
    getAllWorktreeMeta: () => ({ [feature]: {} })
  } as unknown as Pick<Store, 'getRepo' | 'getAllWorktreeMeta'>
  const record = {
    provider: 'claude',
    location: { executionHostId: 'local', wslDistro: null },
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: home }
  }
  const runtime = {
    openedAgentSessionRecordStore: () => ({
      getRecord: (id: string) => (id === CHAT ? record : null)
    }),
    pulseChats: () => db.chats
  } as unknown as Pick<OrcaRuntimeService, 'openedAgentSessionRecordStore' | 'pulseChats'>
  const sources = createClaudeHandoffSources(store, runtime, () => undefined)
  const offers = createClaudeHandoffOffers({
    readWorktreeFile: (id, path) => readClaudeHandoffWorktreeFile(store, id, path),
    describeWorktree: () => 'acme',
    onOffersChanged: () => {},
    readProfileHandoffs: sources.readProfileHandoffs,
    successorStarted: sources.successorStarted,
    siblingWorktrees: sources.siblingWorktrees
  })
  const worktreeId = `repo-1::${main}`
  const done = (over: Partial<EnrichedAgentHookEventPayload> = {}) =>
    offers.onStatus({
      paneKey: `${TAB}:leaf`,
      tabId: TAB,
      connectionId: null,
      worktreeId,
      providerSession: { key: 'session_id', id: SESSION },
      receivedAt: Date.now(),
      stateStartedAt: Date.now(),
      payload: { state: 'done', prompt: '', agentType: 'claude' },
      ...over
    })
  return {
    main,
    feature,
    worktreeId,
    offers,
    done,
    inProfile: join(home, 'handoff', 'acme', `handoff-${SESSION}.md`),
    inOtherProfile: join(root, 'home-b', 'handoff', 'acme', `handoff-${SESSION}.md`),
    inWorkspace: join(main, '.claude', 'handoff', `handoff-${SESSION}.md`)
  }
}

function continueIn(next: string): void {
  db.recordJournal([
    {
      workspace: 'acme',
      kind: HQ_JOURNAL_KIND.sessionHandoff,
      at: Date.now(),
      project: null,
      address: null,
      sessionId: next,
      personId: null,
      title: 'Handed off',
      needs: 'nobody',
      status: 'done',
      replyTo: null,
      refKind: 'session',
      refId: CHAT,
      source: 'test',
      dedupeKey: `handoff:${next}`
    }
  ])
}

describe('a handoff in the Claude folder of its chat', () => {
  it("a handoff written to the chat's profile folder starts the next chat", async () => {
    const { main, inProfile, offers, done, worktreeId } = setup()
    put(inProfile, main, minutesAgo(1))
    await done()
    expect(offers.list()).toMatchObject([{ id: SESSION, worktreeId, tabId: TAB }])
    expect((await offers.resolve(SESSION))?.file.prompt).toBe('Go on.')
  })

  it('a handoff in a profile folder of another workspace is ignored', async () => {
    const { inProfile, offers, done, worktreeId } = setup()
    put(inProfile, join(root, 'kite'), minutesAgo(1))
    await done()
    await offers.recheck(worktreeId, SESSION, TAB)
    expect(await offers.checkStoppedSession(worktreeId, SESSION, Date.now(), TAB)).toBe(false)
    expect(offers.list()).toEqual([])
  })

  it('a chat that started its own successor gets no second one from a profile handoff', async () => {
    const { main, inProfile, offers, done, worktreeId } = setup()
    put(inProfile, main, minutesAgo(1))
    continueIn('claude_next')
    await done()
    await offers.recheck(worktreeId, SESSION, TAB)
    expect(offers.list()).toEqual([])
  })

  it('never reads the Claude folder of an account the chat did not run in', async () => {
    const { main, inOtherProfile, offers, done } = setup()
    put(inOtherProfile, main, minutesAgo(1))
    await done()
    expect(offers.list()).toEqual([])
  })

  it('reads no Claude folder for a workspace on another host', async () => {
    const { main, inProfile, offers, done } = setup({ connectionId: 'ssh-1' })
    put(inProfile, main, minutesAgo(1))
    await done()
    expect(offers.list()).toEqual([])
  })

  it('offers a mirrored handoff once, and never again after its start', async () => {
    const { main, inProfile, inWorkspace, offers, done, worktreeId } = setup()
    const created = minutesAgo(1)
    put(inProfile, main, created)
    put(inWorkspace, main, created)
    await done()
    await offers.recheck(worktreeId, SESSION, TAB)
    expect(offers.list()).toHaveLength(1)
    offers.dismiss(SESSION)
    await offers.recheck(worktreeId, SESSION, TAB)
    expect(offers.list()).toEqual([])
  })

  it('takes the fresh one over an old handoff left in the workspace', async () => {
    const { main, inProfile, inWorkspace, offers, done } = setup()
    put(inWorkspace, main, minutesAgo(300), 'Old.')
    put(inProfile, main, minutesAgo(1), 'New.')
    await done()
    expect((await offers.resolve(SESSION))?.file.prompt).toBe('New.')
  })

  it('starts where the chat worked, another workspace of its repo', async () => {
    const { feature, inProfile, offers, done, worktreeId } = setup()
    put(inProfile, join(root, 'acme-feature'), minutesAgo(1))
    await done()
    expect(offers.list()).toMatchObject([{ worktreeId: feature, tabWorktreeId: worktreeId }])
  })

  it('the sweep finds it when the end of the turn was missed', async () => {
    const { main, inProfile, offers, worktreeId } = setup()
    put(inProfile, main, minutesAgo(1))
    await offers.recheck(worktreeId, SESSION, TAB)
    expect(offers.list()).toHaveLength(1)
  })

  it('keeps a card for a new chat that opened without a confirmed prompt', async () => {
    const { main, inProfile, offers, done, worktreeId } = setup()
    put(inProfile, main, minutesAgo(1))
    await done()
    const offer = offers.list()[0]!
    offers.dismiss(SESSION)
    offers.markOpened(offer, 'not confirmed')
    await offers.recheck(worktreeId, SESSION, TAB)
    expect(offers.list()).toMatchObject([{ opened: true, autoStartError: 'not confirmed' }])
  })

  it('opens no second chat when the file is rewritten after an unconfirmed start', async () => {
    const { main, inProfile, offers, done, worktreeId } = setup()
    put(inProfile, main, minutesAgo(2))
    await done()
    const offer = offers.list()[0]!
    offers.dismiss(SESSION)
    offers.markOpened(offer, 'not confirmed')
    put(inProfile, main, minutesAgo(1))
    await done()
    await offers.recheck(worktreeId, SESSION, TAB)
    expect(offers.list()).toMatchObject([{ opened: true, created: offer.created }])
  })

  it('finds a terminal chat’s handoff by the folder of its transcript', async () => {
    const { main, inProfile, offers, done } = setup()
    put(inProfile, main, minutesAgo(1))
    const transcriptPath = join(root, 'home-a', 'projects', 'acme', `${SESSION}.jsonl`)
    await done({
      paneKey: 'tab-1:leaf-1',
      tabId: 'tab-1',
      providerSession: { key: 'session_id', id: SESSION, transcriptPath }
    })
    expect(offers.list()).toHaveLength(1)
  })
})
