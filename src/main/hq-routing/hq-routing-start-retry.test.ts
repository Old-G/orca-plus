import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { hqFixerStartOf } from './hq-routing-start-retry'

const item = (sequence: number, body: unknown): AgentJournalRenderItem =>
  ({
    itemId: `i${sequence}`,
    revision: 0,
    sequence,
    observedAt: sequence,
    body
  }) as AgentJournalRenderItem
const prompt = (sequence: number, text: string) =>
  item(sequence, { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] })
// The row a chat got on 11.12 when Claude Code could not reach Anthropic.
const startFailed = (sequence: number) =>
  item(sequence, {
    kind: 'status',
    text: "Claude couldn't start. Send your message to try again.",
    tone: 'error',
    failure: { kind: 'startFailed', detail: { text: 'could not connect' } }
  })

describe('hqFixerStartOf', () => {
  it('a prompt followed only by a start failure is failed, with the prompt to resend', () => {
    expect(hqFixerStartOf([startFailed(5), prompt(4, 'the task')])).toEqual({
      state: 'failed',
      prompt: 'the task'
    })
  })

  it('a resent prompt not yet answered is pending; any agent row means started', () => {
    expect(
      hqFixerStartOf([prompt(4, 'the task'), startFailed(5), prompt(6, 'the task')]).state
    ).toBe('pending')
    const reply = item(7, {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'ok' }]
    })
    expect(
      hqFixerStartOf([prompt(4, 'the task'), startFailed(5), prompt(6, 'the task'), reply]).state
    ).toBe('started')
  })

  it('a provider exit during startup counts as a start failure', () => {
    const exited = item(5, {
      kind: 'status',
      text: 'stopped',
      tone: 'error',
      failure: { kind: 'providerStartFailed' }
    })
    expect(hqFixerStartOf([prompt(4, 'the task'), exited]).state).toBe('failed')
  })
})
