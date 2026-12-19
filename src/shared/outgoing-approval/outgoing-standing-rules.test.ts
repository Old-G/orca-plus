import { describe, expect, it } from 'vitest'
import {
  isStandingRuleEligible,
  matchStandingRule,
  STANDING_RULE_TTL_MS,
  type OutgoingStandingRule,
  type StandingRuleAction
} from './outgoing-standing-rules'

const NOW = 1_800_000_000_000
const rule: OutgoingStandingRule = {
  id: 'r1',
  service: 'Slack',
  operation: 'send message',
  target: 'D1',
  createdAt: NOW - 1000,
  expiresAt: NOW - 1000 + STANDING_RULE_TTL_MS,
  createdFromDraft: 'd1',
  scope: 'top-level'
}
const send: StandingRuleAction = {
  service: 'Slack',
  operation: 'send message',
  target: 'D1',
  draftKind: 'message',
  editField: 'message'
}

describe('matchStandingRule', () => {
  it('matches the same service, operation and addressee', () => {
    expect(matchStandingRule(send, [rule], NOW)?.id).toBe('r1')
    expect(matchStandingRule({ ...send, target: '  D1 ' }, [rule], NOW)?.id).toBe('r1')
  })

  it('does not match another addressee or operation', () => {
    expect(matchStandingRule({ ...send, target: 'D2' }, [rule], NOW)).toBeNull()
    expect(matchStandingRule({ ...send, operation: 'schedule message' }, [rule], NOW)).toBeNull()
  })

  it('does not match an expired rule', () => {
    expect(matchStandingRule(send, [rule], rule.expiresAt)).toBeNull()
  })

  it('does not match a reply in a thread, only a top-level post (HX T11b)', () => {
    expect(matchStandingRule({ ...send, threadTs: '1700.0001' }, [rule], NOW)).toBeNull()
    expect(isStandingRuleEligible({ ...send, threadTs: 1700.0001 })).toBe(false)
    expect(isStandingRuleEligible({ ...send, threadTs: null })).toBe(true)
    expect(isStandingRuleEligible({ ...send, threadTs: '  ' })).toBe(true)
  })

  it('does not match a rule without the top-level mark: a post to the channel gets its card (HX T11c)', () => {
    const older: OutgoingStandingRule = { ...rule, id: 'old', scope: null }
    expect(matchStandingRule(send, [older], NOW)).toBeNull()
    expect(matchStandingRule(send, [older, rule], NOW)?.id).toBe('r1')
  })

  it('does not match a call without an addressee', () => {
    expect(matchStandingRule({ ...send, target: null }, [rule], NOW)).toBeNull()
    expect(matchStandingRule({ ...send, target: ' ' }, [{ ...rule, target: '' }], NOW)).toBeNull()
  })
})

describe('isStandingRuleEligible', () => {
  it('keeps destructive, prod and non-message calls out', () => {
    expect(isStandingRuleEligible(send)).toBe(true)
    expect(isStandingRuleEligible({ ...send, operation: 'delete message' })).toBe(false)
    expect(isStandingRuleEligible({ ...send, service: 'git', operation: 'force push' })).toBe(false)
    expect(isStandingRuleEligible({ ...send, service: 'ssh' })).toBe(false)
    expect(isStandingRuleEligible({ ...send, draftKind: 'other' })).toBe(false)
    expect(isStandingRuleEligible({ ...send, draftKind: 'clickup-task' })).toBe(false)
    expect(isStandingRuleEligible({ ...send, editField: null })).toBe(false)
    expect(isStandingRuleEligible({ ...send, draftKind: 'clickup-comment' })).toBe(true)
    const comment = { ...send, draftKind: 'clickup-comment' as const }
    expect(isStandingRuleEligible({ ...comment, entityType: 'task' })).toBe(true)
    expect(isStandingRuleEligible({ ...comment, entityType: 'list' })).toBe(false)
  })
})

describe('ClickUp Chat', () => {
  it('never keeps or matches a standing rule, so a thread reply always gets its card', () => {
    const base = { target: 'abc12-100', editField: 'content', draftKind: 'message' as const }
    for (const operation of ['send chat message', 'update chat message']) {
      expect(isStandingRuleEligible({ ...base, service: 'clickup', operation })).toBe(false)
    }
  })
})
