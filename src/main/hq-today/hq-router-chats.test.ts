import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { HqSession } from '../../shared/hq-journal'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hqRouterChats, hqRouterChatsNow } from './hq-router-chats'

const NOW = 10_000_000_000

function session(sessionId: string, extra: Partial<HqSession> = {}): HqSession {
  return {
    sessionId,
    address: `acme/${sessionId}`,
    agent: 'claude',
    worktreeId: 'repo-acme::/Users/me/acme',
    workspace: 'personal',
    project: 'acme',
    state: 'done',
    contextPct: null,
    openedAt: NOW - 5_000,
    lastActivityAt: NOW - 1_000,
    closedAt: null,
    parentSessionId: null,
    taskRef: null,
    ...extra
  }
}

function runtime(sessions: HqSession[]): OrcaRuntimeService {
  return {
    pulseListJournal: () => [],
    pulseRouter: () => ({ roleOf: () => null, leadOf: () => null, liveChat: (id: string) => id }),
    pulseListRecentSessions: () => sessions,
    pulseLiveSessionOf: (id: string) => id,
    openedAgentSessionRecordStore: () => null
  } as unknown as OrcaRuntimeService
}

describe('router chats', () => {
  it('marks a chat without a tab closed, a mid-turn one open, an idle one done', () => {
    const chats = hqRouterChats(
      runtime([
        session('working', { state: 'working' }),
        session('idle'),
        session('no-tab', { state: 'working' }),
        session('gone', { state: 'closed' })
      ]),
      NOW,
      new Set(['working', 'idle'])
    )
    expect(chats.map((chat) => [chat.sessionId, chat.state])).toEqual([
      ['working', 'open'],
      ['idle', 'done'],
      ['no-tab', 'closed']
    ])
  })

  it('closes no chat when the tabs could not be read', () => {
    const chats = hqRouterChats(runtime([session('idle')]), NOW, null)
    expect(chats[0].state).toBe('done')
  })
})

describe('hqRouterChatsNow (ship review 09.12: the chats right before an anchor send)', () => {
  const name = '2026-12-01-lead-x.md'
  const plan = (status: string, lead = 'Lead chat: `acme/lead` (lead)') =>
    [
      '# LEAD · test',
      lead,
      '',
      '| # | Task | Project | Chat | Status / waiting for | Budget $ | Check (pass/fail command) |',
      '|---|---|---|---|---|---|---|',
      `| T1 | first | acme | worker | ${status} | 4 | \`run: true\` |`
    ].join('\n')
  const hq = (text: string) => {
    const root = mkdtempSync(join(tmpdir(), 'hq-chats-now-'))
    mkdirSync(join(root, 'runs'))
    writeFileSync(join(root, 'runs', name), text)
    return root
  }
  const withLocks = (sessions: HqSession[]) =>
    ({
      ...runtime(sessions),
      pulseChats: () => ({
        taskLocks: () => [{ plan: '2026-12-01-lead-x', row: 'T1', sessionId: 'worker' }]
      })
    }) as unknown as OrcaRuntimeService
  const TABS = new Set(['worker', 'lead'])
  const find = (chats: ReturnType<typeof hqRouterChatsNow>, id: string) =>
    chats.find((chat) => chat.sessionId === id)

  it('keeps a worker unfinished while its row is open, and takes its state from now', () => {
    const scanned = new Map([[name, plan('идёт')]])
    const worker = find(
      hqRouterChatsNow(
        withLocks([session('worker', { state: 'working' })]),
        TABS,
        hq(plan('идёт')),
        'worker',
        scanned
      ),
      'worker'
    )
    expect(worker?.finished).toBe(false)
    expect(worker?.state).toBe('open')
  })

  it('finishes a worker whose row went DONE after the scan read its file', () => {
    const scanned = new Map([[name, plan('идёт')]])
    const chats = hqRouterChatsNow(
      withLocks([session('worker')]),
      TABS,
      hq(plan('DONE: PR #1 влит')),
      'worker',
      scanned
    )
    expect(find(chats, 'worker')?.finished).toBe(true)
  })

  it('drops a Lead whose Lead line was rewritten after the scan, not one whose prose changed', () => {
    const handed = 'Lead chat: `acme/lead-2` (lead2) (was: `acme/lead`, 09.12)'
    const sessions = [session('lead', { address: 'acme/lead' })]
    const scanned = new Map([[name, plan('идёт')]])
    expect(
      find(
        hqRouterChatsNow(withLocks(sessions), TABS, hq(plan('идёт', handed)), 'lead', scanned),
        'lead'
      )
    ).toBeUndefined()
    expect(
      find(
        hqRouterChatsNow(
          withLocks(sessions),
          TABS,
          hq(`${plan('идёт')}\nmore notes`),
          'lead',
          scanned
        ),
        'lead'
      )
    ).toBeDefined()
  })

  it('reads a plan new since the scan that names the target as a former Lead', () => {
    const root = hq(plan('идёт'))
    writeFileSync(
      join(root, 'runs', 'shtab.md'),
      'Lead chat: `acme/lead-2` (lead2) (was: `acme/lead`, 09.12)\n'
    )
    const sessions = [session('lead', { address: 'acme/lead' })]
    const scanned = new Map([[name, plan('идёт', 'Lead chat: `acme/other` (other)')]])
    expect(
      find(hqRouterChatsNow(withLocks(sessions), TABS, root, 'lead', scanned), 'lead')
    ).toBeUndefined()
  })

  it('throws without the scan’s texts', () => {
    expect(() => hqRouterChatsNow(withLocks([]), TABS, hq(plan('идёт')), 'worker', null)).toThrow()
  })
})
