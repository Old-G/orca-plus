import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { HqJournalEntry } from '../../shared/hq-journal'
import { HQ_FIX_MORE_KEY, hqFixerStartOf, hqRetryStartFailed } from './hq-routing-start-retry'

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
      prompt: 'the task',
      answered: []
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

  it('findings handed to a chat later are tracked with its start, and an inconclusive recheck resends nothing', async () => {
    const entry = (over: Partial<HqJournalEntry>): HqJournalEntry =>
      ({
        status: 'open',
        at: 0,
        project: 'p',
        address: 'p/fix',
        sessionId: 's1',
        body: '',
        ...over
      }) as HqJournalEntry
    const rows = [
      entry({ dedupeKey: 'routing:codex-fix:s1', body: 'a', at: 1 }),
      entry({ dedupeKey: `${HQ_FIX_MORE_KEY}s1:2`, body: 'b', at: 2 })
    ]
    const states = ['failed', 'pending']
    const sent: string[] = []
    const out = await hqRetryStartFailed(
      {
        list: () => rows,
        record: () => {},
        findingsById: (ids) => ids.map((id) => entry({ id, status: 'open' })),
        fixerStart: async () => ({ state: states.shift() as 'failed' | 'pending', prompt: 'x' }),
        redeliver: async (_sid, prompt) => {
          sent.push(prompt)
          return true
        },
        buildPrompt: async () => ({ prompt: 'task' }),
        log: () => {}
      },
      10 * 60_000,
      500,
      false,
      true
    )
    expect(sent).toEqual([])
    expect(out).toMatchObject([{ findings: ['a', 'b'], state: 'unconfirmed' }])
  })

  it('a follow-up is unconfirmed until the agent wrote after the message that carries it', async () => {
    const entry = (over: Partial<HqJournalEntry>): HqJournalEntry =>
      ({
        status: 'open',
        at: 0,
        project: 'p',
        address: 'p/fix',
        sessionId: 's1',
        body: '',
        ...over
      }) as HqJournalEntry
    const rows = [
      entry({ dedupeKey: 'routing:codex-fix:s1', body: 'e-a', at: 1 }),
      entry({ dedupeKey: `${HQ_FIX_MORE_KEY}s1:50`, body: 'e-b', at: 50 })
    ]
    const reply = (sequence: number) =>
      item(sequence, { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'ok' }] })
    const tool = (sequence: number) => item(sequence, { kind: 'tool-call', name: 'Bash' })
    const run = (items: AgentJournalRenderItem[]) =>
      hqRetryStartFailed(
        {
          list: () => rows,
          record: () => {},
          findingsById: (ids) => ids.map((id) => entry({ id, status: 'open' })),
          fixerStart: async () => hqFixerStartOf(items),
          redeliver: async () => true,
          log: () => {}
        },
        100,
        500,
        true,
        true
      )
    const task = prompt(2, '- e-a · first')
    // Why (Codex 12.12): a busy chat queues the follow-up; the earlier turn keeps writing after it was handed.
    expect(await run([task, reply(3), tool(60), reply(70)])).toMatchObject([
      { findings: ['e-b'], state: 'unconfirmed' }
    ])
    // Taken from the queue but not answered yet.
    expect(await run([task, reply(3), tool(60), prompt(80, '- e-b · more')])).toMatchObject([
      { findings: ['e-b'], state: 'unconfirmed' }
    ])
    expect(await run([task, reply(3), tool(60), prompt(80, '- e-b · more'), tool(81)])).toEqual([])
  })
})
