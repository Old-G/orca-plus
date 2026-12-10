// Custom build (aux-transcripts)
import { describe, expect, it } from 'vitest'
import { conversationNameAgentArgs } from './conversation-name-generation-request'

describe('conversationNameAgentArgs', () => {
  it('tells Claude not to keep the naming run, once', () => {
    expect(conversationNameAgentArgs({ agentId: 'claude' })).toBe('--no-session-persistence')
    expect(conversationNameAgentArgs({ agentId: 'claude', agentArgs: '--model haiku' })).toBe(
      '--model haiku --no-session-persistence'
    )
    expect(
      conversationNameAgentArgs({ agentId: 'claude', agentArgs: '--no-session-persistence' })
    ).toBe('--no-session-persistence')
  })

  it('leaves other agents as they are', () => {
    expect(conversationNameAgentArgs({ agentId: 'codex', agentArgs: '-c x=1' })).toBe('-c x=1')
    expect(conversationNameAgentArgs({ agentId: 'codex' })).toBeUndefined()
  })
})
