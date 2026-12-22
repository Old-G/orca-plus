import { describe, expect, it } from 'vitest'
import {
  hqChatLeadRoleFromName,
  hqChatRoleLabel,
  hqChatRoleTask,
  hqStripRoleLabel,
  hqUniqueAddress,
  isHqChatRole,
  hqLikelySameLeadWork,
  hqSameLeadTask
} from './hq-chat-role'
import { hqChatAddress } from './hq-journal'

describe('chat roles (hq-chat-roles)', () => {
  it('knows the four roles and their labels', () => {
    expect(['lead', 'sublead', 'worker', 'review'].every(isHqChatRole)).toBe(true)
    expect(isHqChatRole('boss')).toBe(false)
    expect(
      ['lead', 'sublead', 'worker', 'review'].map((role) => hqChatRoleLabel(role as never))
    ).toEqual(['LEAD', 'SUB-LEAD', 'W', 'REVIEW'])
  })

  it('strips a leading label only when it is one', () => {
    expect(hqStripRoleLabel('W · Fix the build')).toBe('Fix the build')
    expect(hqStripRoleLabel('Sub-lead: Payments')).toBe('Payments')
    expect(hqStripRoleLabel('Write the tests')).toBe('Write the tests')
  })

  it('takes a role chat task up to its first sentence end', () => {
    expect(hqChatRoleTask('worker', 'W · Fix v1.2 build. Then more')).toBe('w Fix v1.2 build')
    expect(hqChatRoleTask('review', 'One line\nsecond')).toBe('review One line')
  })

  it('adds a number to a taken address', () => {
    const taken = new Set(['acme/x', 'acme/x-2'])
    expect(hqUniqueAddress('acme/y', (a) => taken.has(a))).toBe('acme/y')
    expect(hqUniqueAddress('acme/x', (a) => taken.has(a))).toBe('acme/x-3')
  })

  it('keeps the old address of a chat with no role and no clash', () => {
    expect(hqChatAddress('acme', 'Refunds', 'claude_1234abcd')).toBe('acme/refunds')
    expect(hqChatAddress('acme', null, 'claude_1234abcd', { role: 'worker' })).toBe(
      'acme/w-1234abcd'
    )
  })

  it('reads a lead role from a chat name', () => {
    expect(hqChatLeadRoleFromName('LEAD · Launch')).toBe('lead')
    expect(hqChatLeadRoleFromName('Lead: plan')).toBe('lead')
    expect(hqChatLeadRoleFromName('SUB-LEAD · part')).toBe('sublead')
    expect(hqChatLeadRoleFromName('sublead | part')).toBe('sublead')
    expect(hqChatLeadRoleFromName('W · task')).toBeNull()
    expect(hqChatLeadRoleFromName('Leading question')).toBeNull()
    expect(hqChatLeadRoleFromName(null)).toBeNull()
  })
})

describe('hqSameLeadTask', () => {
  const known = (address: string): boolean =>
    [
      'hq/lead-site-move',
      'chat/lead-site-move',
      'chat/lead-site-move-2',
      'chat/lead-fix-dev',
      'chat/lead-site-move-plan-prodolzhi-po',
      'chat/lead-reach-goal-90',
      'chat/sub-lead-site-move-plan'
    ].includes(address)

  it('is one task apart from the label, the copy number and «continue»', () => {
    for (const [a, b] of [
      ['chat/lead-site-move', 'hq/lead-site-move-2'],
      ['chat/lead-site-move-2', 'chat/lead-site-move-3'],
      ['chat/lead-site-move-plan', 'chat/lead-site-move-plan-prodolzhi-po-2'],
      ['chat/lead-site-move-prodolzhenie', 'chat/lead-site-move-prodolzhi'],
      ['chat/lead-reach-goal-90', 'chat/lead-reach-goal-90-2'],
      ['chat/lead-sub-lead-site-move-plan', 'chat/sub-lead-site-move-plan-2']
    ]) {
      expect([a, b, hqSameLeadTask(a, b, known), hqSameLeadTask(b, a, known)]).toEqual([
        a,
        b,
        true,
        true
      ])
    }
  })

  it('is not one task when any other word or a task id differs', () => {
    for (const [a, b] of [
      ['chat/lead-site-move-plan-billing', 'chat/lead-site-move-plan-search'],
      ['chat/lead-site-move-plan', 'chat/lead-site-move-plan-search'],
      ['chat/lead-reach-goal-90', 'chat/lead-reach-goal-90-tests-2'],
      ['chat/lead-fix-dev-90', 'chat/lead-fix-dev-91']
    ]) {
      expect([a, b, hqSameLeadTask(a, b, known), hqSameLeadTask(b, a, known)]).toEqual([
        a,
        b,
        false,
        false
      ])
    }
  })
})

describe('hqLikelySameLeadWork', () => {
  it('takes the first three words, a number read as a copy or a part', () => {
    expect(hqLikelySameLeadWork('chat/lead-reach-goal-90', 'chat/lead-reach-goal-90-go-7')).toBe(
      true
    )
    expect(hqLikelySameLeadWork('chat/lead-site-move', 'chat/lead-help-desk')).toBe(false)
  })
})
