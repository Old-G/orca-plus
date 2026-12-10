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
  createdFromDraft: 'd1'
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

  it('does not match a call without an addressee', () => {
    expect(matchStandingRule({ ...send, target: null }, [rule], NOW)).toBeNull()
    expect(matchStandingRule({ ...send, target: ' ' }, [{ ...rule, target: '' }], NOW)).toBeNull()
  })
})

describe('HX T2e: a ClickUp comment rule', () => {
  const taskRule = { ...rule, service: 'ClickUp', operation: 'create comment', target: 'DEV-1' }
  const comment: StandingRuleAction = {
    service: 'ClickUp',
    operation: 'create comment',
    target: 'DEV-1',
    draftKind: 'clickup-comment',
    editField: 'comment_text'
  }

  it('matches the same task id and no other task, whatever its name', () => {
    expect(matchStandingRule(comment, [taskRule], NOW)?.id).toBe('r1')
    expect(matchStandingRule({ ...comment, target: 'DEV-2' }, [taskRule], NOW)).toBeNull()
    // A rule kept by a name instead of an id never matches a call, which always names the id.
    const byName = { ...taskRule, target: 'task «Fix login»' }
    expect(matchStandingRule(comment, [byName], NOW)).toBeNull()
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
  })
})
