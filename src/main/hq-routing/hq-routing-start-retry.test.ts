import { describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission,
  AgentJournalTurnItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { HqJournalEntry } from '../../shared/hq-journal'
import { hqFixNowSummary } from '../../shared/hq-fix-now'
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
/** The journal's turn record for the turn the message `opener` opened; its item id is the rows' turnItemId. */
const opened = (sequence: number, opener: number | string): AgentJournalRenderItem => ({
  ...item(sequence, {
    kind: 'turn',
    turnId: `t${sequence}`,
    state: 'running',
    startedAt: sequence,
    userItemId: typeof opener === 'number' ? `i${opener}` : opener
  }),
  turnScope: { kind: 'thread' }
})
/** A row the journal wrote inside the turn whose record is row `turn`. */
const inTurn = (row: AgentJournalRenderItem, turn: number): AgentJournalRenderItem => ({
  ...row,
  turnScope: { kind: 'turn', turnItemId: `i${turn}` }
})
// The row a chat got on 11.12 when Claude Code could not reach Anthropic.
const startFailed = (sequence: number) =>
  item(sequence, {
    kind: 'status',
    text: "Claude couldn't start. Send your message to try again.",
    tone: 'error',
    failure: { kind: 'startFailed', detail: { text: 'could not connect' } }
  })

describe('hqFixerStartOf', () => {
  it('the task is answered only by its own turn, not by the reply to a later message', () => {
    const agent = item(5, {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'x' }]
    })
    const rows = [prompt(1, 'the task'), opened(2, 1), prompt(3, 'unrelated'), opened(4, 3)]
    expect(hqFixerStartOf([...rows, inTurn(agent, 4)]).firstAnswered).toBe(false)
    expect(hqFixerStartOf([...rows, inTurn(agent, 2)]).firstAnswered).toBe(true)
  })

  it('a follow-up is answered only by an agent row after that very message', () => {
    const agent = (sequence: number) =>
      item(sequence, {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'on it' }]
      })
    const queued = hqFixerStartOf([prompt(1, 'the task'), agent(2), prompt(3, '- b · title')])
    expect(queued.followUps).toEqual([{ text: '- b · title', answered: false }])
    const seen = hqFixerStartOf([
      prompt(1, 'the task'),
      agent(2),
      prompt(3, '- b · title'),
      opened(4, 3),
      inTurn(agent(5), 4)
    ])
    expect(seen.followUps).toEqual([{ text: '- b · title', answered: true }])
    // Why (Codex 12.12): the turn row a send echo opens is not agent work — a login error right after it is not an answer.
    const echoOnly = hqFixerStartOf([
      prompt(1, 'the task'),
      agent(2),
      prompt(3, '- b · title'),
      item(4, { kind: 'turn' })
    ])
    expect(echoOnly.followUps).toEqual([{ text: '- b · title', answered: false }])
    const worked = hqFixerStartOf([
      prompt(1, 'the task'),
      prompt(3, '- b · title'),
      opened(4, 3),
      inTurn(item(5, { kind: 'tool-call' }), 4)
    ])
    expect(worked.followUps).toEqual([{ text: '- b · title', answered: true }])
  })

  it('a prompt followed only by a start failure is failed, with the prompt to resend', () => {
    expect(hqFixerStartOf([startFailed(5), prompt(4, 'the task')])).toEqual({
      state: 'failed',
      prompt: 'the task',
      lastAgentAt: null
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
        findingsById: (ids) => ids.map((id) => entry({ id, status: 'open', address: 'p/fix' })),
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

  it('a follow-up is unconfirmed until the agent wrote after it, even in a chat that started', async () => {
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
      entry({ dedupeKey: `${HQ_FIX_MORE_KEY}s1:50`, body: 'b', at: 50 })
    ]
    const run = (answered: boolean | null) =>
      hqRetryStartFailed(
        {
          list: () => rows,
          record: () => {},
          findingsById: (ids) =>
            ids.map((id) => entry({ id, status: id === 'a' ? 'done' : 'open' })),
          fixerStart: async () => ({
            state: 'started',
            prompt: 'x',
            lastAgentAt: 99,
            followUps: answered === null ? [] : [{ text: '- b · title', answered }]
          }),
          redeliver: async () => true,
          log: () => {}
        },
        100,
        500,
        true,
        true
      )
    // Why: an unrelated agent row (lastAgentAt 99, after the hand-over) is not the follow-up's answer.
    expect(await run(null)).toMatchObject([{ findings: ['b'], state: 'unconfirmed' }])
    expect(await run(false)).toMatchObject([{ findings: ['b'], state: 'unconfirmed' }])
    expect(await run(true)).toEqual([])
  })

  // Why (Codex 12.12, 4th round): only the agent's own output answers a follow-up. Each path below put a
  // row after the follow-up that is not output, and Fix now closed a report whose P0/P1 nobody touched.
  describe('a follow-up stays unanswered without agent output after it', () => {
    const reply = (sequence: number) =>
      item(sequence, {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'on it' }]
      })
    // The lifecycle rows the journal writes: open on the echo, then completed with a failure verdict.
    const turn = (sequence: number, ended?: { completedAt: number }) => {
      const lifecycle: AgentJournalTurnItem = {
        kind: 'turn',
        turnId: `t${sequence}`,
        state: ended ? 'completed' : 'running',
        startedAt: sequence,
        ...(ended ? { outcome: 'failure' as const, completedAt: ended.completedAt } : {})
      }
      return item(sequence, lifecycle)
    }
    const signedOut = (sequence: number) =>
      item(sequence, {
        kind: 'status',
        text: 'Claude is not signed in.',
        tone: 'error',
        failure: { kind: 'notSignedIn' }
      })
    const paths: [string, AgentJournalRenderItem[]][] = [
      ['the echo opened a turn, then the login had expired', [turn(4), signedOut(5)]],
      ['the turn ended failed', [turn(4, { completedAt: 6 }), signedOut(5)]],
      ['Claude could not start after the echo', [turn(4), startFailed(5)]],
      [
        'only a system or reasoning row followed',
        [
          item(4, {
            kind: 'message',
            role: 'system',
            blocks: [{ type: 'text', text: 'compacting' }]
          }),
          item(5, { kind: 'message', role: 'reasoning', blocks: [{ type: 'text', text: 'hm' }] })
        ]
      ],
      ['an empty assistant message', [item(4, { kind: 'message', role: 'assistant', blocks: [] })]]
    ]
    for (const [name, after] of paths) {
      it(name, async () => {
        const items = [prompt(1, 'the task'), reply(2), prompt(3, '- b · title'), ...after]
        const start = hqFixerStartOf(items)
        expect(start.followUps).toEqual([{ text: '- b · title', answered: false }])
        expect(start.lastAgentAt).toBe(2)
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
        const out = await hqRetryStartFailed(
          {
            list: () => [
              entry({ dedupeKey: 'routing:codex-fix:s1', body: 'a', at: 1 }),
              entry({ dedupeKey: `${HQ_FIX_MORE_KEY}s1:3`, body: 'b', at: 3 })
            ],
            record: () => {},
            findingsById: (ids) =>
              ids.map((id) => entry({ id, status: id === 'a' ? 'done' : 'open' })),
            fixerStart: async () => hqFixerStartOf(items),
            redeliver: async () => true,
            log: () => {}
          },
          100,
          500,
          true,
          true
        )
        expect(out).toMatchObject([{ findings: ['b'], state: 'unconfirmed' }])
      })
    }

    it('a launch whose only rows after the task are a turn and a login error has not started', () => {
      const start = hqFixerStartOf([prompt(1, 'the task'), turn(2), signedOut(3)])
      expect(start.state).not.toBe('started')
      expect(start.lastAgentAt).toBeNull()
    })

    it('a tool call after the follow-up answers it', () => {
      const call = item(4, { kind: 'tool-call', name: 'Read', input: {}, state: 'completed' })
      const start = hqFixerStartOf([
        prompt(1, 'the task'),
        reply(2),
        prompt(3, '- b · title'),
        opened(5, 3),
        inTurn(call, 5)
      ])
      expect(start.followUps).toEqual([{ text: '- b · title', answered: true }])
    })
  })
})

// Why (Codex P2 12.12): a follow-up is confirmed only by output in its own turn.
describe('follow-up confirmation after a stop', () => {
  it('a taken finding with no launch on record is unconfirmed and names no chat', async () => {
    const startFailed = await hqRetryStartFailed(
      {
        list: () => [],
        record: () => {},
        findingsById: (ids) => ids.map((id) => entry({ id })),
        fixerStart: async () => null,
        redeliver: async () => true,
        log: () => {},
        scope: new Set(['a'])
      },
      100,
      500,
      true,
      true
    )
    expect(startFailed).toMatchObject([{ findings: ['a'], state: 'unconfirmed', sessionId: '' }])
    expect(hqFixNowSummary({ actions: [], startFailed })).toMatchObject({
      state: 'starting',
      sessionId: null
    })
  })

  it('an answer to something else while the retry was built does not begin the finding', async () => {
    let built = false
    const redeliver = vi.fn(async () => true)
    const startFailed = await hqRetryStartFailed(
      {
        list: () => [entry({ dedupeKey: 'routing:codex-fix:s1', body: 'a', at: 1 })],
        record: () => {},
        findingsById: (ids) => ids.map((id) => entry({ id })),
        fixerStart: async () =>
          built
            ? {
                state: 'started',
                prompt: '- a · task',
                firstAnswered: false,
                followUps: [{ text: 'hi', answered: true }]
              }
            : { state: 'failed', prompt: '- a · task' },
        buildPrompt: async () => {
          built = true
          return { prompt: '- a · task' }
        },
        redeliver,
        log: () => {},
        scope: new Set(['a'])
      },
      10 * 60_000,
      500,
      false,
      true
    )
    expect(redeliver).not.toHaveBeenCalled()
    expect(startFailed).toMatchObject([{ findings: ['a'], state: 'unconfirmed', sessionId: 's1' }])
  })

  const reply = (sequence: number) =>
    item(sequence, { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'ok' }] })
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
  const confirm = (items: AgentJournalRenderItem[]) =>
    hqRetryStartFailed(
      {
        list: () => [
          entry({ dedupeKey: 'routing:codex-fix:s1', body: 'a', at: 1 }),
          entry({ dedupeKey: `${HQ_FIX_MORE_KEY}s1:2`, body: 'b', at: 2 })
        ],
        record: () => {},
        findingsById: (ids) => ids.map((id) => entry({ id, status: id === 'a' ? 'done' : 'open' })),
        fixerStart: async () => hqFixerStartOf(items),
        redeliver: async () => true,
        log: () => {}
      },
      100,
      500,
      true,
      true
    )
  const followUp = 'Orca+ · ещё находки Codex\n"""\n- b · title\n"""'

  it('a follow-up stopped before output is not answered by the next message’s reply', async () => {
    const items = [
      prompt(1, 'the task'),
      reply(2),
      prompt(3, followUp),
      item(4, { kind: 'status', text: 'Interrupted', tone: 'neutral' }),
      prompt(5, 'something else'),
      opened(6, 5),
      inTurn(reply(7), 6)
    ]
    expect(hqFixerStartOf(items).followUps).toEqual([
      { text: followUp, answered: false },
      { text: 'something else', answered: true }
    ])
    expect(await confirm(items)).toMatchObject([{ findings: ['b'], state: 'unconfirmed' }])
  })

  // Why (Codex P1 12.12): a background task started earlier lets Claude open a turn with no user message
  // (its userItemId is the resumed-turn anchor); that turn's output answers no follow-up.
  it('output of a turn no user message opened does not answer a stopped follow-up', async () => {
    const items = [
      prompt(1, 'the task'),
      opened(2, 1),
      inTurn(reply(3), 2),
      prompt(4, followUp),
      opened(5, 4),
      item(6, { kind: 'status', text: 'Interrupted', tone: 'neutral' }),
      opened(7, 'claude-resumed-turn:anchor'),
      inTurn(reply(8), 7),
      { ...reply(9), turnScope: { kind: 'unknown' } } as AgentJournalRenderItem,
      reply(10)
    ]
    expect(hqFixerStartOf(items).followUps).toEqual([{ text: followUp, answered: false }])
    expect(await confirm(items)).toMatchObject([{ findings: ['b'], state: 'unconfirmed' }])
  })

  it('a turn names its opener by the provider echo id, an alias the journal resolves', () => {
    const items = [prompt(1, 'the task'), reply(2), prompt(3, followUp), opened(4, 'echo-uuid')]
    const answer = inTurn(reply(5), 4)
    expect(hqFixerStartOf([...items, answer]).followUps).toEqual([
      { text: followUp, answered: false }
    ])
    expect(
      hqFixerStartOf([...items, answer], { openerIds: new Map([['echo-uuid', 'i3']]) }).followUps
    ).toEqual([{ text: followUp, answered: true }])
  })

  // Why (Codex P1 12.12): the host scopes a steer to the turn at handover; only the provider's acceptance
  // (the submission's answeredInTurn) puts it in the turn.
  it('a steer is answered by its turn’s output only once the provider took it into the turn', () => {
    const steer = (sequence: number, text: string, client: string) => ({
      ...inTurn(prompt(sequence, text), 2),
      itemId: agentJournalSubmissionKey(client)
    })
    const took = (client: string) =>
      ({
        clientMessageId: client,
        answeredInTurn: { turnItemId: 'i2', via: 'steer' }
      }) as AgentJournalSubmission
    const items = [
      prompt(1, 'the task'),
      opened(2, 1),
      inTurn(reply(3), 2),
      steer(4, followUp, 'c-hq'),
      steer(5, 'unrelated', 'c-other'),
      inTurn(reply(6), 2)
    ]
    expect(hqFixerStartOf(items, { submissions: [took('c-other')] }).followUps).toEqual([
      { text: followUp, answered: false },
      { text: 'unrelated', answered: true }
    ])
    expect(hqFixerStartOf(items, { submissions: [took('c-hq')] }).followUps).toEqual([
      { text: followUp, answered: true },
      { text: 'unrelated', answered: false }
    ])
    // Output of the turn before the steer is not its answer.
    expect(hqFixerStartOf(items.slice(0, 4), { submissions: [took('c-hq')] }).followUps).toEqual([
      { text: followUp, answered: false }
    ])
  })
})
