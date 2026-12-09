import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { HqSession } from '../../shared/hq-journal'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hqRouterChats, hqRouterTargetPlansHold } from './hq-router-chats'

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

describe('hqRouterTargetPlansHold (ship review 09.12: the target’s plans after the scan)', () => {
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
    const root = mkdtempSync(join(tmpdir(), 'hq-plans-hold-'))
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

  it('holds while the worker’s row is still open as the scan read it', async () => {
    const root = hq(plan('идёт'))
    const scanned = new Map([[name, plan('идёт')]])
    expect(
      await hqRouterTargetPlansHold(withLocks([session('worker')]), root, 'worker', scanned)
    ).toBe(true)
  })

  it('drops a worker whose row went DONE after the scan read its file', async () => {
    const root = hq(plan('DONE: PR #1 влит'))
    const scanned = new Map([[name, plan('идёт')]])
    expect(
      await hqRouterTargetPlansHold(withLocks([session('worker')]), root, 'worker', scanned)
    ).toBe(false)
  })

  it('drops a Lead whose Lead line was rewritten after the scan, not one whose prose changed', async () => {
    const handed = 'Lead chat: `acme/lead-2` (lead2) (was: `acme/lead`, 09.12)'
    const sessions = [session('lead', { address: 'acme/lead' })]
    const scanned = new Map([[name, plan('идёт')]])
    expect(
      await hqRouterTargetPlansHold(withLocks(sessions), hq(plan('идёт', handed)), 'lead', scanned)
    ).toBe(false)
    expect(
      await hqRouterTargetPlansHold(
        withLocks(sessions),
        hq(`${plan('идёт')}\nmore notes`),
        'lead',
        scanned
      )
    ).toBe(true)
  })

  it('reads an undated Lead plan again and holds while it is unchanged', async () => {
    const root = hq(plan('идёт'))
    writeFileSync(join(root, 'runs', 'shtab.md'), 'Lead chat: `acme/lead` (lead)\n')
    const scanned = new Map([
      [name, plan('идёт')],
      ['shtab.md', 'Lead chat: `acme/lead` (lead)\n']
    ])
    const sessions = [session('lead', { address: 'acme/lead' })]
    expect(await hqRouterTargetPlansHold(withLocks(sessions), root, 'lead', scanned)).toBe(true)
  })

  it('holds nothing without the scan’s texts', async () => {
    expect(await hqRouterTargetPlansHold(withLocks([]), hq(plan('идёт')), 'worker', null)).toBe(
      false
    )
  })
})
