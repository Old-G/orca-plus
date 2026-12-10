// Custom build (aux-transcripts)
import { describe, expect, it } from 'vitest'
import type { CommitMessageGenerationTarget } from '../source-control-text-generation-types'
import { refusedNoSessionPersistence } from '../failures/no-session-persistence'
import {
  conversationNameAgentArgs,
  generateConversationName
} from './conversation-name-generation-request'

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

describe('refusedNoSessionPersistence', () => {
  it('spots a CLI that has no --no-session-persistence', () => {
    const refusal = "error: unknown option '--no-session-persistence'"
    expect(
      refusedNoSessionPersistence({
        success: false,
        error: 'Claude failed',
        failureOutput: { label: 'Claude', exitCode: 1, stdout: '', stderr: refusal }
      })
    ).toBe(true)
    expect(refusedNoSessionPersistence({ success: false, error: refusal })).toBe(true)
    expect(refusedNoSessionPersistence({ success: false, error: 'timed out' })).toBe(false)
    expect(refusedNoSessionPersistence({ success: true, rawOutput: 'x' })).toBe(false)
  })
})

describe('generateConversationName on a CLI without --no-session-persistence', () => {
  it('names the chat with one retry without the flag', async () => {
    const calls: string[][] = []
    const target: CommitMessageGenerationTarget = {
      kind: 'remote',
      cwd: '/repo',
      missingBinaryLocation: 'remote host',
      execute: async (plan) => {
        calls.push(plan.args)
        return plan.args.includes('--no-session-persistence')
          ? {
              stdout: '',
              stderr: "error: unknown option '--no-session-persistence'",
              exitCode: 1,
              timedOut: false
            }
          : { stdout: 'Fix the build', stderr: '', exitCode: 0, timedOut: false }
      }
    }
    const result = await generateConversationName({
      context: { firstPrompt: 'Fix the build please' },
      params: { agentId: 'claude', model: 'haiku' },
      target,
      spawnAgent: () => {
        throw new Error('remote targets never spawn locally')
      }
    })
    expect(result).toMatchObject({ success: true, name: 'Fix the build' })
    expect(calls.map((args) => args.includes('--no-session-persistence'))).toEqual([true, false])
  })
})
