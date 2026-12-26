import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { HQ_MR_HOST } from '../../shared/hq-mr-watch'
import type { HqRoute } from '../../shared/hq-router'
import { hqIntakeBellItem, readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { intakeTurns } from '../orca-plus/pulse/pulse-intake-turns'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { hqExternalIntake } from './hq-external-card'
import { runIntakeTurn } from './hq-intake-turn'
import { applyNoChat } from './hq-router-fallback'
import { bindHqRouterMode } from './hq-router-mode'
import { pollHqSlackIntake } from './hq-slack-intake'
import { setHqRouterMode } from './register-hq-router-mode'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  ipcMain: { handle: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

afterEach(async () => {
  bindHqRouterMode(null)
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

const TEXT = 'Please check the Acme invoice'
const route: HqRoute = {
  target: 'new',
  targetTitle: null,
  repoId: null,
  project: null,
  level: 'new',
  how: 'model',
  why: 'no open chat fits',
  auto: false,
  alternatives: [],
  confidence: null,
  model: null
}

async function slackCard(): Promise<HqIntake> {
  const at = Date.now()
  const refs: (string | null)[] = []
  const draft = {
    channel: 'D1',
    ts: (at / 1000).toFixed(6),
    threadTs: null,
    author: 'Ann',
    authorSlackId: 'U1',
    venue: 'dm' as const,
    text: TEXT,
    links: [],
    files: [],
    permalink: null,
    at
  }
  await pollHqSlackIntake({
    read: async (run) =>
      run({
        marked: async () => ({ drafts: [draft], complete: true }),
        mentioned: async () => []
      }),
    raised: () => new Map(),
    guess: async () => ({ repoId: 'r1', project: 'store', summary: 'Invoice' }),
    sync: (_kind, items) => void refs.push(...items.map((item) => item.refId ?? null)),
    now: () => at
  })
  return saved(refs[0] ?? null)
}

const externalCard = (link: string) => async (): Promise<HqIntake> => {
  const made = hqExternalIntake({ link, author: 'Ann', text: TEXT, label: null, at: Date.now() })
  return saved(made && (hqIntakeBellItem(made).refId ?? null))
}

function saved(refId: string | null): HqIntake {
  const card = readHqIntake(refId)
  if (!card) {
    throw new Error('no card was raised')
  }
  return card
}

/** Both ways the router acts by itself: a new chat for the card, and a turn in a chat already open. */
function router() {
  const core = new PulseCore(':memory:')
  const done: string[] = []
  const turn = (card: HqIntake, owner: boolean) =>
    runIntakeTurn(
      intakeTurns(() => core),
      { card, scope: 'work', owner, prompt: TEXT, validate: () => {}, target: 'chat-1' },
      {
        recover: async () => undefined,
        submit: async (_chat, _prompt, _operation, validate) => {
          validate()
          done.push(owner ? 'pressed' : 'sent')
          return {
            clientMessageId: 'm',
            submission: {
              clientMessageId: 'm',
              fence: 1,
              payloadFingerprint: 'abc',
              dispatchState: 'accepted',
              providerItemId: null,
              reason: null,
              submittedAt: 1,
              resolvedAt: 2
            }
          }
        }
      }
    )
  const byItself = async (card: HqIntake): Promise<void> => {
    await applyNoChat(new Map([['k', { ...card, route }]]), new Map(), new Set(), {
      autoOn: () => true,
      hqRepoId: () => 'hq',
      gone: () => false,
      freePercent: () => 90,
      minFree: () => 10,
      start: async () => {
        done.push('started')
        return { sessionId: 'chat-new', title: 'New chat' }
      },
      sends: () => [],
      recordSend: () => undefined,
      markAuto: () => undefined,
      rewriteOutcome: () => undefined,
      now: Date.now
    })
    await turn(card, false).catch(() => undefined)
  }
  return { done, byItself, press: (card: HqIntake) => turn(card, true) }
}

it.each([
  ['Slack', slackCard],
  ['ClickUp', externalCard('https://app.clickup.com/t/abc123?comment=100')],
  ['mail', externalCard('https://mail.google.com/mail/u/0/#inbox/18c0ffee')],
  ['GitLab', externalCard(`https://${HQ_MR_HOST}/acme/api/-/merge_requests/12#note_77`)]
] as const)(
  'manual mode: a message from %s starts no chat and goes to none without a press, also after a restart',
  async (_source, arrive) => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-router-manual-'))
    const store = createStore()
    bindHqRouterMode(() => store.getSettings())

    const auto = router()
    await auto.byItself(await arrive())
    expect(auto.done).toEqual(['started', 'sent'])

    await setHqRouterMode(store, 'manual')
    const manual = router()
    const held = await arrive()
    expect(held.byHand).toBe(true)
    await manual.byItself(held)
    expect(manual.done).toEqual([])

    await closeTestStores()
    const next = createStore()
    bindHqRouterMode(() => next.getSettings())
    await manual.byItself(held)
    await manual.byItself(await arrive())
    expect(manual.done).toEqual([])

    await setHqRouterMode(next, 'auto')
    await manual.byItself(held)
    expect(manual.done).toEqual([])
    await manual.press(held)
    expect(manual.done).toEqual(['pressed'])
  }
)
