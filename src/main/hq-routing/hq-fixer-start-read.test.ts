import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'

let rows: AgentJournalRenderItem[]
let reads: number

vi.mock(
  '../native-chat/agent-session-wire/host/structured-agent-session-registry',
  async (original) => ({
    ...(await original<object>()),
    getStructuredAgentSessionHost: () => ({
      deps: { journalDatabase: { readers: null } },
      history: async (query: { limit: number; cursor?: number }) => {
        reads += 1
        const end = query.cursor ?? rows.length
        const start = Math.max(0, end - query.limit)
        return {
          ok: true,
          page: {
            items: rows.slice(start, end),
            hasOlder: start > 0,
            submissions: [],
            window: { nextCursor: start }
          }
        }
      }
    })
  })
)

import { readHqFixerStart } from './hq-fixer-start-read'

const row = (sequence: number, body: unknown, turn?: number): AgentJournalRenderItem =>
  ({
    itemId: `i${sequence}`,
    revision: 0,
    sequence,
    observedAt: sequence,
    turnScope: turn ? { kind: 'turn', turnItemId: `i${turn}` } : { kind: 'thread' },
    body
  }) as AgentJournalRenderItem
const work = (from: number, count: number, turn: number) =>
  Array.from({ length: count }, (_, i) => row(from + i, { kind: 'tool-call', name: 'Read' }, turn))

beforeEach(() => {
  reads = 0
  rows = [
    row(1, { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '- f1 · title' }] }),
    row(2, { kind: 'turn', turnId: 't', state: 'running', startedAt: 2, userItemId: 'i1' }),
    ...work(3, 500, 2)
  ]
})

it('finds the task a long working chat answered far back, and stops once it is found', async () => {
  const start = await readHqFixerStart('s', 50, ['f1'])
  expect(start).toMatchObject({ state: 'started', prompt: '- f1 · title', firstAnswered: true })
  expect(reads).toBe(3)

  rows.push(
    row(600, { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '- f2 · more' }] })
  )
  reads = 0
  expect(await readHqFixerStart('s', 50, ['f2'])).toMatchObject({ firstAnswered: false })
  expect(reads).toBe(1)
})

it('a finding no message names ends the search at a bounded depth', async () => {
  rows = work(1, 5_000, 2)
  await readHqFixerStart('s', 50, ['f1'])
  expect(reads).toBe(10)
})
