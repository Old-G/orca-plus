import { describe, expect, it, vi } from 'vitest'

vi.mock('../ipc/claude-handoff', () => ({ closeHqNativeChat: vi.fn() }))
vi.mock('../hq-journal/hq-lead-plan-line', () => ({ hqReadPlanLeadRefs: vi.fn(() => []) }))
vi.mock('../hq-journal/hq-lead-reassign', () => ({ getHqLeadReassign: vi.fn(() => null) }))

import type { HqChatLink } from '../../shared/hq-chat-links'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hqLeadHandoverDeps } from './register-hq-lead-handover'

function runtimeWith(links: HqChatLink[]) {
  // Why launch links only: the snapshot reads pulseChats().launchLinks(), which keeps list()'s order.
  const list = vi.fn(() => links.filter((link) => link.via === 'launch'))
  const runtime = { pulseChats: () => ({ launchLinks: list }) } as unknown as OrcaRuntimeService
  return { runtime, list, links }
}

describe('hqLeadHandoverDeps launchOf (P2: the sweep does not rebuild the chat tree per chat)', () => {
  it('reads the chat links once for a whole synchronous run of the cleanup', () => {
    const { runtime, list } = runtimeWith([
      { sessionId: 'a', parentSessionId: 'lead', via: 'launch', at: 10 },
      { sessionId: 'b', parentSessionId: 'lead', via: 'send', at: 20 }
    ])
    const deps = hqLeadHandoverDeps(runtime, () => null)
    const seen = ['a', 'b', 'c', 'a'].map((id) => deps.launchOf?.(id) ?? null)
    expect(seen).toEqual([{ by: 'lead', at: 10 }, null, null, { by: 'lead', at: 10 }])
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('takes the first launch link a chat has, as find() did', () => {
    const { runtime } = runtimeWith([
      { sessionId: 'a', parentSessionId: 'send-parent', via: 'send', at: 30 },
      { sessionId: 'a', parentSessionId: 'first', via: 'launch', at: 20 },
      { sessionId: 'a', parentSessionId: 'second', via: 'launch', at: 10 }
    ])
    expect(hqLeadHandoverDeps(runtime, () => null).launchOf?.('a')).toEqual({ by: 'first', at: 20 })
  })

  it('sees a link written after an await on the next run', async () => {
    const { runtime, list, links } = runtimeWith([])
    const deps = hqLeadHandoverDeps(runtime, () => null)
    expect(deps.launchOf?.('a')).toBeNull()
    links.push({ sessionId: 'a', parentSessionId: 'lead', via: 'launch', at: 5 })
    await Promise.resolve()
    expect(deps.launchOf?.('a')).toEqual({ by: 'lead', at: 5 })
    expect(list).toHaveBeenCalledTimes(2)
  })
})

describe('hqLeadHandoverDeps launchedBy (C6b: the Lead handover does not rebuild the chat tree per pair)', () => {
  it('answers from the launch snapshot, once per synchronous run', () => {
    const { runtime, list } = runtimeWith([
      { sessionId: 'new-lead', parentSessionId: 'old-lead', via: 'launch', at: 10 },
      { sessionId: 'worker', parentSessionId: 'old-lead', via: 'send', at: 20 }
    ])
    const deps = hqLeadHandoverDeps(runtime, () => null)
    const seen = ['new-lead', 'worker', 'none', 'new-lead'].map((id) => deps.launchedBy(id))
    expect(seen).toEqual(['old-lead', null, null, 'old-lead'])
    expect(list).toHaveBeenCalledTimes(1)
  })
})
