// Custom build (agent-focus): the pure decisions of `orca agent focus` in the window.
import { describe, expect, it } from 'vitest'
import type { StructuredSessionOpenTarget } from '../../../../../shared/agent-session/view/structured-session-open-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { canShowChatInHq, chatTabOfSession, focusFailureOfReveal } from './agent-chat-focus-plan'

describe('chatTabOfSession', () => {
  const tabs = [
    { id: 'a', contentType: 'terminal', entityId: 'sess-1' },
    { id: 'b', contentType: 'agent-session', entityId: 'sess-2' },
    { id: 'c', contentType: 'agent-session', entityId: 'sess-1' }
  ]

  it('finds the chat tab of a session, never another kind of tab with that entity', () => {
    expect(chatTabOfSession(tabs, 'sess-1')?.id).toBe('c')
  })

  it('finds nothing for a closed chat or no tabs', () => {
    expect(chatTabOfSession(tabs, 'sess-9')).toBeUndefined()
    expect(chatTabOfSession(undefined, 'sess-1')).toBeUndefined()
  })
})

describe('focusFailureOfReveal', () => {
  it('has no failure once the host republished the tab', () => {
    const target: StructuredSessionOpenTarget = {
      sessionId: 's',
      worktreeId: 'w',
      agent: 'codex'
    }
    expect(focusFailureOfReveal(target)).toBeNull()
  })

  it('maps the outcomes that say why a chat cannot come back', () => {
    expect(focusFailureOfReveal('gone')).toBe('gone')
    expect(focusFailureOfReveal('host-cannot-open')).toBe('host-cannot-open')
    expect(focusFailureOfReveal('background-unsupported')).toBe('host-cannot-open')
    expect(focusFailureOfReveal('unreachable')).toBe('unavailable')
  })
})

describe('canShowChatInHq', () => {
  it('leaves the floating workspace to its own panel, which HQ cannot list', () => {
    expect(canShowChatInHq(FLOATING_TERMINAL_WORKTREE_ID)).toBe(false)
    expect(canShowChatInHq('/Users/me/acme/feature')).toBe(true)
  })
})
