import { expect, it } from 'vitest'
import { HQ_BOARD_BEAT_MS } from '../../../../../shared/hq-board-wire'
import type { HqChatLink } from '../../../../../shared/hq-chat-links'
import { BoardHostReads } from './hq-plus-board-host-reads'

const link = (
  sessionId: string,
  parentSessionId: string,
  via: HqChatLink['via'] = 'launch'
): HqChatLink => ({ sessionId, parentSessionId, via, at: 1 })

function host() {
  const state = {
    stored: [link('worker', 'lead')],
    journal: [link('old', 'lead', 'send')],
    moved: new Array<string>()
  }
  const failing = new Set<string>()
  const asked: string[] = []
  const reads = new BoardHostReads(async (method, params) => {
    if (failing.has(method)) {
      throw new Error('host busy')
    }
    if (method !== 'hq.chatLinks') {
      return method === 'hq.sessions'
        ? { sessions: [], unreviewed: 0, queued: 0 }
        : method === 'hq.screenStats'
          ? { activity: [], plan: null, manual: null, journalDay: 0 }
          : []
    }
    asked.push(`${String(params?.leadTitleRoom)}:${String(params?.links ?? 'all')}`)
    const links =
      params?.links === 'none'
        ? []
        : params?.links === 'stored'
          ? state.stored
          : [...state.stored, ...state.journal]
    return {
      links,
      continues: [],
      ...(params?.links === 'stored' ? { moved: state.moved } : {})
    }
  })
  const linksOf = (room: string | null) =>
    reads.facts?.links.get(room)?.links.map((entry) => [entry.sessionId, entry.parentSessionId])
  return { state, failing, asked, reads, linksOf }
}

it('hands out nothing until each failed first read has succeeded, then keeps the last good facts', async () => {
  for (const method of ['hq.sessions', 'pulse.listWaitings', 'pulse.listPeople', 'hq.chatLinks']) {
    const { failing, reads, linksOf } = host()
    failing.add(method)
    await reads.read(['acme'], 1)
    expect(reads.facts, method).toBeNull()
    expect(reads.waiting, method).toBe(true)
    failing.clear()
    await reads.read(['acme'], 2)
    expect(reads.waiting, method).toBe(false)
    expect(linksOf('acme'), method).toEqual([
      ['worker', 'lead'],
      ['old', 'lead']
    ])
    failing.add(method)
    reads.ask()
    await reads.read(['acme'], 3)
    expect(linksOf('acme'), method).toHaveLength(2)
  }
})

it('shows a new worker and a changed lead on the next read, without another journal scan', async () => {
  const { state, asked, reads, linksOf } = host()
  await reads.read(['acme'], 0)
  asked.length = 0
  state.stored = [link('worker', 'lead-2'), link('new', 'lead-2'), link('old', 'lead-2', 'send')]
  reads.ask(['chatLinks'])
  await reads.read(['acme'], 60_000)
  expect(asked).toEqual(['null:stored', 'acme:none'])
  const moved = [
    ['worker', 'lead-2'],
    ['new', 'lead-2'],
    ['old', 'lead-2']
  ]
  expect(linksOf(null)).toEqual(moved)
  expect(linksOf('acme')).toEqual(moved)
  // Moved to no lead: the link only the journal knows must not come back.
  state.stored = [link('worker', 'lead-2')]
  state.moved = ['old']
  reads.ask(['chatLinks'])
  await reads.read([], 120_000)
  expect(linksOf(null)).toEqual([['worker', 'lead-2']])
  reads.ask(['chatLinks'])
  await reads.read([], HQ_BOARD_BEAT_MS)
  expect(asked).toContain('null:all')
})
