import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HqRoute } from '../../shared/hq-router'
import type { HqIntake } from '../../shared/hq-slack-intake'
import { intakeTurn } from './hq-intake-turn'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hqRouterSendFirstDeps } from './hq-router-send-first-deps'
import { sendFirstCard, type HqRouterSendFirstDeps } from './hq-router-send-first'

// Why: the send now goes through the intake turn store; the test reads the prompt it is given.
vi.mock('./hq-intake-turn', () => ({
  intakeTurn: vi.fn(async () => ({ state: 'accepted' }))
}))
vi.mock('./hq-router-guard', () => ({
  hqRouterAdmission: vi.fn(async () => ({ scope: {} })),
  requireCurrentRoute: vi.fn()
}))

const LINK = 'https://acme.slack.com/archives/D0ANN/p1000001'
const CONTEXT = ['Me: Sent you the Acme draft yesterday', 'Ann: Thanks, looking now']
const BURST = 'Can you check the Acme invoice?\nAnd the March one too'

const route = (extra: Partial<HqRoute> = {}): HqRoute => ({
  target: 'new',
  targetTitle: null,
  repoId: null,
  project: null,
  level: 'new',
  how: 'model',
  why: 'Haiku: no open chat fits',
  auto: false,
  alternatives: [],
  confidence: null,
  model: 'Haiku',
  dmContext: CONTEXT,
  ...extra
})

const burst = (extra: Partial<HqIntake> = {}): HqIntake => ({
  channel: 'D0ANN',
  ts: '1.000001',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U0ANN',
  venue: 'dm',
  via: 'mention',
  directRequest: true,
  text: BURST,
  links: [],
  files: [],
  permalink: LINK,
  at: 1_000,
  repoId: null,
  project: null,
  summary: 'Choose a chat or mark this message in Slack.',
  route: route(),
  ...extra
})

describe('T4: routed into an open chat, the burst goes as one message', () => {
  beforeEach(() => vi.mocked(intakeTurn).mockClear())

  it('one send with the burst lines, the DM context marked as context and the link', async () => {
    const real = hqRouterSendFirstDeps({} as OrcaRuntimeService)
    const recorded: string[] = []
    const deps = {
      deliver: real.deliver,
      candidate: () => true,
      ownerClosed: () => false,
      sentBefore: () => null,
      sends: () => [],
      recordSend: (key: string) => recorded.push(key),
      rewriteOutcome: vi.fn(),
      unmarkAuto: vi.fn(),
      now: () => 5_000
    } as unknown as HqRouterSendFirstDeps
    const card = burst({
      route: route({ target: 'chat-open', level: 'worker', how: 'ref', sendFirst: true })
    })
    const out = await sendFirstCard(card, deps)
    expect(out.sent?.chat).toBe('chat-open')
    expect(intakeTurn).toHaveBeenCalledTimes(1)
    const request = vi.mocked(intakeTurn).mock.calls[0][1]
    const text = request.prompt
    expect(request.target).toBe('chat-open')
    expect(text).toContain('Can you check the Acme invoice?')
    expect(text).toContain('And the March one too')
    expect(text).toContain('Context only')
    expect(text).toContain('Ann: Thanks, looking now')
    expect(text).toContain(LINK)
    // The message is the last quote: the Send dedupe and the added lines count on it (S28).
    expect(text.indexOf('Context only')).toBeLessThan(text.indexOf('And the March one too'))
    expect(recorded).toHaveLength(1)
  })
})
