import { describe, expect, it } from 'vitest'
import type { HqLiveSession } from '../../shared/hq-sessions'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { hqHandoffRecheckChats, recheckHqHandoffs } from './hq-session-handoff-recheck'

const NOW = 1_800_000_000_000
const MIN = 60_000

function chat(over: Partial<HqLiveSession> = {}): HqLiveSession {
  return {
    sessionId: 'claude_old',
    address: 'acme/refunds',
    project: 'acme',
    workspace: 'acme',
    worktreeId: 'repo-1::/w/acme',
    name: null,
    state: 'done',
    midTurn: false,
    lastActivityAt: NOW - 5 * MIN,
    contextPct: null,
    ownerAt: null,
    onScreen: false,
    tabOpen: true,
    role: null,
    ...over
  }
}

describe('the sweep’s look for a missed handoff', () => {
  it('looks only at open chats whose turn just ended and that no chat continues', () => {
    const picked = hqHandoffRecheckChats(
      [
        chat({ sessionId: 'ended' }),
        chat({ sessionId: 'working', state: 'working', midTurn: true }),
        chat({ sessionId: 'continued', handedOffTo: 'claude_next' }),
        chat({ sessionId: 'closed', state: 'closed' }),
        chat({ sessionId: 'no-tab', tabOpen: false }),
        chat({ sessionId: 'long-quiet', lastActivityAt: NOW - 31 * MIN })
      ],
      NOW
    )
    expect(picked.map((session) => session.sessionId)).toEqual(['ended'])
  })

  it('asks by Claude’s session id, and never for a chat of another agent', async () => {
    const handles: Record<string, unknown> = {
      claude_old: { agent: 'claude', nativeId: 'native-2' },
      codex_old: { agent: 'codex', nativeId: 'thread-1' }
    }
    const record = (id: string) =>
      ({
        providerHandleChain: [
          { handle: { agent: 'claude', nativeId: 'native-1' } },
          { handle: handles[id] }
        ]
      }) as unknown as AgentSessionRecord
    const asked: string[][] = []
    await recheckHqHandoffs(
      [chat(), chat({ sessionId: 'codex_old' })],
      record,
      async (...args) => void asked.push(args)
    )
    expect(asked).toEqual([['repo-1::/w/acme', 'native-2', 'structured-agent-session-claude_old']])
  })
})
