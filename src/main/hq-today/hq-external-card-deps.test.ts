import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HqLedgerSignal } from '../../shared/hq-ledger'

const lines: string[] = []
vi.mock('./hq-router-log', () => ({
  writeHqRouterLog: (line: string) => lines.push(line)
}))
vi.mock('./hq-task-questions', () => ({ generateHqText: vi.fn() }))

const { hqAskCardOfSignal } = await import('./hq-external-card-deps')
const { resetHqRouterReaderLogForTests } = await import('./hq-router-reader-log')

const runtime = {
  pulseListWaitings: () => [],
  pulseListRecentSessions: () => [],
  pulseRouter: () => ({ chatName: () => null }),
  pulseGetSession: () => null,
  pulseListWaitingReplyClaims: () => []
} as unknown as Parameters<typeof hqAskCardOfSignal>[0]

const LINK = 'https://app.clickup.com/t/t1?comment=1'

function signal(overrides: Partial<HqLedgerSignal> = {}): HqLedgerSignal {
  return {
    key: 'clickup:DEV-1',
    ts: 'comment:1',
    at: Date.now() - 60_000,
    author: 'Ann',
    authorId: 'u-ann',
    fromOwner: false,
    text: '@owner yes for all 3',
    link: LINK,
    reader: 'clickup-api',
    forOwner: true,
    project: null,
    title: 'DEV-1: Shop export',
    ...overrides
  }
}

// Owner 10.12: «no cards» had no trace anywhere; each reader decision is now a router-log line.
describe('«Where to?» decisions in hq-router.log', () => {
  beforeEach(() => {
    lines.length = 0
    resetHqRouterReaderLogForTests()
  })

  it('says why a comment made no card', () => {
    hqAskCardOfSignal(runtime, signal({ forOwner: false }), new Set(), LINK, [])
    hqAskCardOfSignal(runtime, signal({ ts: 'c2', fromOwner: true }), new Set(), `${LINK}2`, [])
    hqAskCardOfSignal(
      runtime,
      signal({ at: Date.now() - 13 * 3_600_000 }),
      new Set(),
      `${LINK}3`,
      []
    )
    // Why router off here: no card deps were installed.
    hqAskCardOfSignal(runtime, signal(), new Set(), `${LINK}4`, [])
    expect(lines.map((line) => line.replace(/^\S+ /, ''))).toEqual([
      `card clickup ${LINK} skip: not for the owner\n`,
      `card clickup ${LINK}2 skip: the owner’s own\n`,
      `card clickup ${LINK}3 skip: older than 12 h\n`,
      `card clickup ${LINK}4 skip: router off or mailbox disconnected\n`
    ])
  })

  // T13 (Codex P1 mailbox-data-retained): no mailbox address nor message id reaches the log.
  it('a letter is logged as mail under an opaque id, without its Gmail link or ids', () => {
    const link = 'https://mail.google.com/mail/?authuser=ann%40example.com#all/18c0ffee'
    hqAskCardOfSignal(runtime, signal({ reader: 'gmail', forOwner: false }), new Set(), link, [])
    hqAskCardOfSignal(
      runtime,
      signal({ reader: 'gmail', key: 'gmail:18c0ffee', ts: 'm-18c0ffee' }),
      new Set(),
      null,
      []
    )
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatch(/ card mail mail#[0-9a-f]{12} skip: not for the owner\n$/)
    expect(lines[1]).toMatch(/ card mail mail#[0-9a-f]{12} skip: no link\n$/)
    for (const line of lines) {
      expect(line).not.toMatch(/mail\.google|authuser|example\.com|18c0ffee|gmail:/)
    }
  })
})
