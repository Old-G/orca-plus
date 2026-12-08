import { describe, expect, it } from 'vitest'
import type { HqSession } from '../../shared/hq-journal'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { HqPlanLeadRef } from '../hq-journal/hq-lead-plan-line'
import { hqRouterChats, hqRouterPlanReads } from './hq-router-chats'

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

describe('hqRouterPlanReads (Codex 09.12: DONE read after the Lead lines)', () => {
  it('throws on a strict read when a row went DONE during the Lead-plan scan', async () => {
    let done = new Set<string>()
    const leads = async () => {
      done = new Set(['a'])
      return []
    }
    await expect(hqRouterPlanReads(async () => done, leads, true)).rejects.toThrow()
  })

  it('throws on a strict read when a Lead line changed during the DONE rescan', async () => {
    let leads: HqPlanLeadRef[] = []
    let reads = 0
    const done = async () => {
      reads += 1
      if (reads === 2) {
        leads = [{ file: 'p.md', current: ['b'], was: ['a'], text: '' }]
      }
      return new Set<string>()
    }
    await expect(hqRouterPlanReads(done, async () => leads, true)).rejects.toThrow()
  })

  it('keeps a strict read whose DONE rows held, and a soft read as one pass', async () => {
    const done = new Set(['a'])
    await expect(
      hqRouterPlanReads(
        async () => done,
        async () => [],
        true
      )
    ).resolves.toEqual({
      finished: done,
      planLeads: []
    })
    await expect(
      hqRouterPlanReads(
        async () => {
          throw new Error('x')
        },
        async () => [],
        false
      )
    ).resolves.toEqual({ finished: null, planLeads: [] })
  })
})
