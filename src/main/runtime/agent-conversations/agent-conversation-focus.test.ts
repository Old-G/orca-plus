// Custom build (agent-focus): `orca agent focus` in the host.
import { describe, expect, it, vi } from 'vitest'
import type { AgentChatFocusOutcome } from '../../../shared/agent-conversations/agent-chat-focus'
import type { ResolvedAgentConversation } from './agent-conversation-address'
import { focusAgentConversation } from './agent-conversation-focus'

const ID = '11111111-2222-3333-4444-555555555555'
const NEXT = '66666666-7777-8888-9999-000000000000'

function record(sessionId: string, executionHostId = 'local', clearedTo?: string) {
  return {
    sessionId,
    provider: 'codex',
    location: { executionHostId, wslDistro: null, workspaceId: 'wt-acme', workspaceKind: 'git' },
    conversationCommand: clearedTo
      ? { command: 'clear', phase: 'committed', replacementSessionId: clearedTo }
      : null,
    lineage: {}
  }
}

function chat(records: Record<string, ReturnType<typeof record>>): ResolvedAgentConversation {
  const first = Object.values(records)[0]!
  return {
    kind: 'chat',
    orcaSessionId: ID,
    record: first,
    store: { getRecord: (id: string) => records[id] ?? null }
  } as unknown as ResolvedAgentConversation
}

function runtime(outcome: AgentChatFocusOutcome | Error) {
  return {
    focusAgentChatInHostWindow: vi.fn(async () => {
      if (outcome instanceof Error) {
        throw outcome
      }
      return outcome
    }),
    getWorkspaceLabel: vi.fn(() => ({ workspace: 'Acme main' }))
  }
}

describe('focusAgentConversation', () => {
  it('shows an open chat and reports where, with the workspace name', async () => {
    const rt = runtime({ ok: true, where: 'workspace', tabId: 'tab-1', reopened: false })
    const result = await focusAgentConversation(rt, chat({ [ID]: record(ID) }))
    expect(rt.focusAgentChatInHostWindow).toHaveBeenCalledWith('wt-acme', ID)
    expect(result).toEqual({
      orcaSessionId: ID,
      worktreeId: 'wt-acme',
      workspace: 'Acme main',
      tabId: 'tab-1',
      where: 'workspace',
      reopened: false,
      confirmed: true
    })
  })

  it('shows the session that runs the conversation after /clear', async () => {
    const rt = runtime({ ok: true, where: 'hq', tabId: 'tab-2', reopened: false })
    await focusAgentConversation(
      rt,
      chat({ [ID]: record(ID, 'local', NEXT), [NEXT]: record(NEXT) })
    )
    expect(rt.focusAgentChatInHostWindow).toHaveBeenCalledWith('wt-acme', NEXT)
  })

  it('says a chat came back from History', async () => {
    const rt = runtime({ ok: true, where: 'workspace', tabId: 'tab-3', reopened: true })
    expect((await focusAgentConversation(rt, chat({ [ID]: record(ID) }))).reopened).toBe(true)
  })

  it('points a terminal agent at orca terminal switch', async () => {
    const rt = runtime({ ok: true, where: 'workspace', tabId: 't', reopened: false })
    await expect(
      focusAgentConversation(rt, {
        kind: 'terminal',
        orcaSessionId: ID
      } as ResolvedAgentConversation)
    ).rejects.toThrow(/orca terminal switch --terminal <handle>/)
    expect(rt.focusAgentChatInHostWindow).not.toHaveBeenCalled()
  })

  it('refuses a chat on another host without asking the window', async () => {
    const rt = runtime({ ok: true, where: 'workspace', tabId: 't', reopened: false })
    await expect(
      focusAgentConversation(rt, chat({ [ID]: record(ID, 'runtime:env-1') }))
    ).rejects.toThrow(/another host/)
    expect(rt.focusAgentChatInHostWindow).not.toHaveBeenCalled()
  })

  it.each([
    ['gone', /gone/],
    ['host-cannot-open', /can't open/],
    ['unavailable', /couldn't show/]
  ] as const)('maps a failed %s reveal to a clear message', async (failure, message) => {
    const rt = runtime({ ok: false, failure })
    await expect(focusAgentConversation(rt, chat({ [ID]: record(ID) }))).rejects.toThrow(message)
  })

  it('fails clearly with no window open', async () => {
    const rt = runtime(new Error('renderer_unavailable'))
    await expect(focusAgentConversation(rt, chat({ [ID]: record(ID) }))).rejects.toThrow(
      /No Orca window is open/
    )
  })

  it('does not claim success when the window does not answer in time', async () => {
    const rt = runtime(new Error('agent_chat_focus_timeout'))
    await expect(focusAgentConversation(rt, chat({ [ID]: record(ID) }))).rejects.toThrow(
      /did not answer in time/
    )
  })
})
