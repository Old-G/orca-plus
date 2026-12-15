import { describe, expect, it } from 'vitest'
import type { PulseWaiting } from '../../shared/pulse-types'
import {
  HQ_SLACK_DM_WATCH_MS,
  HQ_SLACK_REACTION_WATCH_MS,
  hqSlackWaitingDueIds,
  hqSlackWaitingReadEveryMs
} from './hq-slack-waiting-cadence'

const NOW = 1_792_184_200_000
const MIN = 60_000
const HOUR = 60 * MIN

function waiting(id: string, extra: Partial<PulseWaiting> = {}): PulseWaiting {
  return {
    id,
    direction: 'on-them',
    personId: null,
    sourceRef: null,
    status: 'open',
    createdAt: NOW - 3 * 24 * HOUR,
    repliedAt: null,
    ...extra
  } as PulseWaiting
}

describe('hqSlackWaitingReadEveryMs', () => {
  it('reads a question asked or answered within the hour every pass, older ones less often', () => {
    expect(hqSlackWaitingReadEveryMs(waiting('a', { createdAt: NOW - 30 * MIN }), NOW)).toBe(0)
    expect(hqSlackWaitingReadEveryMs(waiting('b', { createdAt: NOW - 3 * HOUR }), NOW)).toBe(
      5 * MIN
    )
    expect(hqSlackWaitingReadEveryMs(waiting('c'), NOW)).toBe(15 * MIN)
    expect(hqSlackWaitingReadEveryMs(waiting('d', { repliedAt: NOW - 10 * MIN }), NOW)).toBe(0)
  })
})

describe('hqSlackWaitingReadEveryMs near a cutoff', () => {
  it('reads every pass in the last slow interval before DMs and reactions stop being read', () => {
    for (const cutoff of [HQ_SLACK_DM_WATCH_MS, HQ_SLACK_REACTION_WATCH_MS]) {
      const at = (before: number): number =>
        hqSlackWaitingReadEveryMs(waiting('x', { createdAt: NOW - cutoff + before }), NOW)
      expect(at(5 * MIN)).toBe(0)
      expect(at(20 * MIN)).toBe(15 * MIN)
      expect(hqSlackWaitingReadEveryMs(waiting('x', { createdAt: NOW - cutoff - MIN }), NOW)).toBe(
        15 * MIN
      )
    }
  })
})

describe('hqSlackWaitingDueIds', () => {
  it('reads a never-read question at once and an old one again only after its cadence', () => {
    const old = waiting('old')
    expect(hqSlackWaitingDueIds([old], new Map(), NOW)).toEqual(new Set(['old']))
    expect(hqSlackWaitingDueIds([old], new Map([['old', NOW - 5 * MIN]]), NOW)).toEqual(new Set())
    expect(hqSlackWaitingDueIds([old], new Map([['old', NOW - 15 * MIN + 2_000]]), NOW)).toEqual(
      new Set(['old'])
    )
  })

  it('reads every question sharing a person or a thread with a due one', () => {
    const fresh = waiting('fresh', { personId: 'p1', createdAt: NOW - 5 * MIN })
    const samePerson = waiting('same-person', {
      personId: 'p1',
      sourceRef: 'slack:C0BTX61L83T:1792000000.000100'
    })
    const sameThread = waiting('same-thread', {
      personId: 'p2',
      sourceRef: 'slack:C0BTX61L83T:1792000000.000100'
    })
    const apart = waiting('apart', { personId: 'p3' })
    const lastRead = new Map([
      ['fresh', NOW - MIN],
      ['same-person', NOW - MIN],
      ['same-thread', NOW - MIN],
      ['apart', NOW - MIN]
    ])
    expect(hqSlackWaitingDueIds([fresh, samePerson, sameThread, apart], lastRead, NOW)).toEqual(
      new Set(['fresh', 'same-person', 'same-thread'])
    )
  })

  it('reads a person-only question with a DM-ref question that has no person, whichever is due', () => {
    const byRef = waiting('by-ref', { sourceRef: 'slack:D0BTX61L83T:1792000000.000100' })
    const byPerson = waiting('by-person', { personId: 'p1' })
    const apart = waiting('apart', { sourceRef: 'slack:C0BTX61L83T:1792000000.000200' })
    const lastRead = new Map([
      ['by-ref', NOW - MIN],
      ['by-person', NOW - MIN],
      ['apart', NOW - MIN]
    ])
    lastRead.set('by-person', NOW - 20 * MIN)
    expect(hqSlackWaitingDueIds([byRef, byPerson, apart], lastRead, NOW)).toEqual(
      new Set(['by-ref', 'by-person'])
    )
    lastRead.set('by-person', NOW - MIN)
    lastRead.set('by-ref', NOW - 20 * MIN)
    expect(hqSlackWaitingDueIds([byRef, byPerson, apart], lastRead, NOW)).toEqual(
      new Set(['by-ref', 'by-person'])
    )
  })

  it('reads a DM-ref question whose person has no Slack id with a person-only question, whichever is due', () => {
    const slackIdOf = (personId: string): string | null => (personId === 'p1' ? 'U1' : null)
    const byRef = waiting('by-ref', {
      personId: 'clickup-only',
      sourceRef: 'slack:D0BTX61L83T:1792000000.000100'
    })
    const byPerson = waiting('by-person', { personId: 'p1' })
    const lastRead = new Map([
      ['by-ref', NOW - 20 * MIN],
      ['by-person', NOW - MIN]
    ])
    expect(hqSlackWaitingDueIds([byRef, byPerson], lastRead, NOW, slackIdOf)).toEqual(
      new Set(['by-ref', 'by-person'])
    )
    lastRead.set('by-ref', NOW - MIN)
    lastRead.set('by-person', NOW - 20 * MIN)
    expect(hqSlackWaitingDueIds([byRef, byPerson], lastRead, NOW, slackIdOf)).toEqual(
      new Set(['by-ref', 'by-person'])
    )
  })
})
