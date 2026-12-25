import { describe, expect, it, vi } from 'vitest'
import type { HqChatRole } from '../../../../../shared/hq-chat-role'
import { HQ_CHAT_ROLE_SESSION_OPTION } from '../../../../../shared/hq-chat-role'
import { HQ_INTAKE_CHAT_SESSION_OPTION } from '../../../../../shared/hq-intake-light'
import { createKeepingChatRole } from './agent-launch-chat-role'

function store(initial: Record<string, HqChatRole> = {}) {
  const roles = new Map(Object.entries(initial))
  const intake = new Set<string>()
  return {
    roles,
    intake,
    markIntake: (sessionId: string) => void intake.add(sessionId),
    clearIntake: (sessionId: string) => void intake.delete(sessionId),
    isIntake: (sessionId: string) => intake.has(sessionId),
    setRole: vi.fn((input: { sessionId: string; role: HqChatRole; at: number }) => {
      roles.set(input.sessionId, input.role)
    }),
    roleOf: (sessionId: string) => roles.get(sessionId) ?? null,
    clearRole: vi.fn((sessionId: string) => {
      roles.delete(sessionId)
    })
  }
}

const asLead = { [HQ_CHAT_ROLE_SESSION_OPTION]: 'lead' }

describe('the light-start mark of an incoming chat (hq-intake-light)', () => {
  const marked = { [HQ_INTAKE_CHAT_SESSION_OPTION]: '1' }

  it('is kept before the process starts and only for a launch that asked for it', async () => {
    const pulse = store()
    const seen: boolean[] = []
    const create = (id: string) => async () => {
      seen.push(pulse.isIntake(id))
      return { ok: true as const }
    }
    await createKeepingChatRole(() => pulse, 's-in', marked, create('s-in'))
    await createKeepingChatRole(() => pulse, 's-own', undefined, create('s-own'))
    await createKeepingChatRole(() => pulse, 's-lead', asLead, create('s-lead'))
    expect(seen).toEqual([true, false, false])
    expect([...pulse.intake]).toEqual(['s-in'])
    expect(pulse.roles.has('s-in')).toBe(false)
  })

  it('goes with a refused or failed launch, but not from a chat that had it', async () => {
    const pulse = store()
    pulse.markIntake('s-old')
    await createKeepingChatRole(
      () => pulse,
      's-no',
      marked,
      async () => ({ ok: false })
    )
    await createKeepingChatRole(
      () => pulse,
      's-old',
      marked,
      async () => ({ ok: false })
    )
    await expect(
      createKeepingChatRole(
        () => pulse,
        's-err',
        marked,
        async () => {
          throw new Error('spawn')
        }
      )
    ).rejects.toThrow('spawn')
    expect([...pulse.intake]).toEqual(['s-old'])
  })
})

describe('createKeepingChatRole (hq-chat-roles, Codex 15.11)', () => {
  it('keeps the role before the process starts', async () => {
    const pulse = store()
    const seen: (string | null)[] = []
    await createKeepingChatRole(
      () => pulse,
      's-new',
      asLead,
      async () => {
        seen.push(pulse.roleOf('s-new'))
        return { ok: true as const }
      }
    )
    expect(seen).toEqual(['lead'])
    expect(pulse.roles.get('s-new')).toBe('lead')
  })

  it('takes the lead role the brief announces when none is asked for', async () => {
    const roleFor = async (brief: string, options?: Record<string, unknown>) => {
      const pulse = store()
      await createKeepingChatRole(
        () => pulse,
        's-new',
        options,
        async () => ({ ok: true as const }),
        brief
      )
      return pulse.roleOf('s-new')
    }
    expect(await roleFor('LEAD · acme · Site move\nPlan: …')).toBe('lead')
    expect(await roleFor('SUB-LEAD · acme · Site move')).toBe('sublead')
    expect(await roleFor('\nLEAD · acme')).toBe('lead')
    expect(
      await roleFor('LEAD · acme · Check the plan', { [HQ_CHAT_ROLE_SESSION_OPTION]: 'review' })
    ).toBe('review')
    for (const ordinary of [
      'W · acme · Fix the form',
      'REVIEW · acme · MR 7',
      'Write the tests',
      'Lead: call them back',
      'LEAD time is too long',
      'Continue the work\nLEAD · acme',
      ''
    ]) {
      expect(await roleFor(ordinary)).toBeNull()
    }
  })

  it('leaves an existing chat’s role as it was when its id was refused', async () => {
    const pulse = store({ 's-taken': 'worker' })
    const result = await createKeepingChatRole(
      () => pulse,
      's-taken',
      asLead,
      async () => ({
        ok: false as const
      })
    )
    expect(result.ok).toBe(false)
    expect(pulse.roles.get('s-taken')).toBe('worker')
  })

  it('writes no role for a chat without one when its launch is refused or throws', async () => {
    const pulse = store()
    await createKeepingChatRole(
      () => pulse,
      's-taken',
      asLead,
      async () => ({ ok: false as const })
    )
    expect(pulse.roles.has('s-taken')).toBe(false)
    await expect(
      createKeepingChatRole(
        () => pulse,
        's-other',
        asLead,
        async () => {
          throw new Error('host down')
        }
      )
    ).rejects.toThrow('host down')
    expect(pulse.roles.has('s-other')).toBe(false)
  })

  it('never fails the launch over a pulse store that cannot be written', async () => {
    const result = await createKeepingChatRole(
      () => {
        throw new Error('no pulse db')
      },
      's-new',
      asLead,
      async () => ({ ok: true as const })
    )
    expect(result.ok).toBe(true)
  })
})
