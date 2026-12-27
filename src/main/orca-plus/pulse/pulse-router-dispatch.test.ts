import { afterEach, describe, expect, it } from 'vitest'
import type { HqAnchorResolution, HqAnchorStep } from '../../../shared/hq-router-anchor'
import { PulseCore } from './pulse-core'
import {
  DISPATCH_MAX_AGE_MS,
  DISPATCH_SIBLING_MS,
  dispatchAddressBase,
  routerDispatch
} from './pulse-router-dispatch'

const open: PulseCore[] = []
function core(): PulseCore {
  const c = new PulseCore(':memory:', { now: () => 1_000, newId: () => 'x' })
  open.push(c)
  return c
}
afterEach(() => {
  for (const c of open.splice(0)) {
    c.close()
  }
})
function session(
  c: PulseCore,
  id: string,
  address: string,
  lastActivity: number,
  state = 'working',
  taskRef: string | null = null
): void {
  c.db
    .prepare(
      `INSERT INTO sessions (session_id, address, workspace, state, opened_at, last_activity_at, task_ref)
       VALUES (?, ?, 'w', ?, 10, ?, ?)`
    )
    .run(id, address, state, lastActivity, taskRef)
}

const AT = 100 * 60 * 60_000
function hint(
  chain: HqAnchorStep[],
  opts: { age?: number; via?: 'dm' | 'thread'; revive?: boolean } = {}
): HqAnchorResolution {
  return {
    ok: true,
    target: chain.at(-1)!.chat,
    revive: opts.revive ?? false,
    anchor: { channel: 'D1', ts: '1.0', via: opts.via ?? 'thread', at: AT - (opts.age ?? 60_000) },
    chain,
    why: 'Our message last in this DM came from «acme/w-ann»'
  }
}
const dm = { at: AT, venue: 'dm' as const }

describe('routerDispatch', () => {
  it('sends by a fresh, direct anchor with no other live chat of its work', () => {
    const c = core()
    session(c, 'a', 'acme/w-ann-task', AT - 1_000)
    session(c, 'other', 'acme/w-bob-task', AT - 1_000)
    expect(routerDispatch(c, hint([{ kind: 'anchor', chat: 'a' }]), dm)).toEqual({
      auto: true,
      target: 'a',
      why: 'Our message last in this DM came from «acme/w-ann»'
    })
  })

  it('follows handoffs and a Lead handover', () => {
    const c = core()
    session(c, 'lead-2', 'chat/lead-acme-2', AT)
    const call = routerDispatch(
      c,
      hint([
        { kind: 'anchor', chat: 'lead-1' },
        { kind: 'lead-handover', chat: 'lead-2' }
      ]),
      dm
    )
    expect(call).toMatchObject({ auto: true, target: 'lead-2' })
  })

  it('leaves the card when the hint’s chat closed or handed over since the hint (Codex 08.12)', () => {
    const closed = core()
    session(closed, 'a', 'acme/w-ann-task', AT - 1_000, 'closed')
    expect(routerDispatch(closed, hint([{ kind: 'anchor', chat: 'a' }]), dm)).toEqual({
      auto: false,
      whyNot: 'moved'
    })
    const handed = core()
    session(handed, 'a', 'acme/w-ann-task', AT - 1_000)
    session(handed, 'b', 'acme/w-zed-next', AT - 1_000)
    // The model was still running when chat a handed its work on to chat b.
    handed.db.prepare("UPDATE sessions SET parent_session_id = 'a' WHERE session_id = 'b'").run()
    expect(routerDispatch(handed, hint([{ kind: 'anchor', chat: 'a' }]), dm)).toEqual({
      auto: false,
      whyNot: 'moved'
    })
  })

  it('leaves the card with no answer from the resolver', () => {
    const none: HqAnchorResolution = {
      ok: false,
      reason: 'two-chats',
      anchor: null,
      candidates: ['a', 'b'],
      why: ''
    }
    expect(routerDispatch(core(), none, dm)).toEqual({ auto: false, whyNot: 'no-anchor' })
    expect(routerDispatch(core(), null, dm)).toEqual({ auto: false, whyNot: 'no-anchor' })
  })

  it('leaves the card for an old anchor', () => {
    const c = core()
    session(c, 'a', 'acme/w-ann', AT)
    const old = hint([{ kind: 'anchor', chat: 'a' }], { age: DISPATCH_MAX_AGE_MS + 1 })
    expect(routerDispatch(c, old, dm)).toEqual({ auto: false, whyNot: 'stale' })
  })

  it('leaves the card for a one-off’s work, a Lead fallback or a revive', () => {
    const c = core()
    session(c, 'parent', 'acme/w-parent', AT)
    const viaWork = hint([
      { kind: 'anchor', chat: 'one-off' },
      { kind: 'work', chat: 'parent' }
    ])
    expect(routerDispatch(c, viaWork, dm)).toEqual({ auto: false, whyNot: 'indirect' })
    const viaLead = hint([
      { kind: 'anchor', chat: 'w' },
      { kind: 'lead', chat: 'parent' }
    ])
    expect(routerDispatch(c, viaLead, dm)).toEqual({ auto: false, whyNot: 'indirect' })
    const revive = hint([{ kind: 'anchor', chat: 'parent' }], { revive: true })
    expect(routerDispatch(c, revive, dm)).toEqual({ auto: false, whyNot: 'indirect' })
  })

  it('leaves the card when the asker wrote for another chat’s work', () => {
    const c = core()
    session(c, 'asker', 'acme/w-asker', AT)
    const other = { ...hint([{ kind: 'anchor', chat: 'asker' }]), otherWork: true }
    expect(routerDispatch(c, other, dm)).toEqual({ auto: false, whyNot: 'indirect' })
  })

  it('leaves the card in a DM with no thread', () => {
    const c = core()
    session(c, 'a', 'acme/w-ann', AT)
    expect(routerDispatch(c, hint([{ kind: 'anchor', chat: 'a' }], { via: 'dm' }), dm)).toEqual({
      auto: false,
      whyNot: 'dm'
    })
  })

  it('leaves the card in a group DM with no thread', () => {
    const c = core()
    session(c, 'a', 'acme/w-ann', AT)
    const group = { at: AT, venue: 'group' as const }
    expect(routerDispatch(c, hint([{ kind: 'anchor', chat: 'a' }], { via: 'dm' }), group)).toEqual({
      auto: false,
      whyNot: 'group'
    })
    const inThread = hint([{ kind: 'anchor', chat: 'a' }], { via: 'thread' })
    expect(routerDispatch(c, inThread, group)).toMatchObject({ auto: true })
  })

  it('leaves the card when another chat of the same work was active near the answer', () => {
    const c = core()
    session(c, 'chat-2', 'chat/lead-acme-restore-21', AT - 1_000)
    session(c, 'chat-1', 'chat/lead-acme-restore-', AT - 60_000)
    const call = routerDispatch(c, hint([{ kind: 'anchor', chat: 'chat-2' }]), dm)
    expect(call).toEqual({ auto: false, whyNot: 'contested' })
  })

  it('a task number in the address is not a chat number; chat 2 of that task disputes it', () => {
    const c = core()
    session(c, 'chat-1', 'acme/w-dev-12345', AT)
    session(c, 'chat-2', 'acme/w-dev-12345-2', AT - 60_000)
    const call = routerDispatch(c, hint([{ kind: 'anchor', chat: 'chat-1' }]), dm)
    expect(call).toEqual({ auto: false, whyNot: 'contested' })
  })

  it('a live chat with the same recorded task disputes it', () => {
    const c = core()
    session(c, 'chat-1', 'acme/w-ann', AT, 'working', 'DEV-1')
    session(c, 'other', 'acme/w-bob', AT - 60_000, 'working', 'DEV-1')
    const call = routerDispatch(c, hint([{ kind: 'anchor', chat: 'chat-1' }]), dm)
    expect(call).toEqual({ auto: false, whyNot: 'contested' })
  })

  it('a quiet or closed chat of the same work does not dispute it', () => {
    const c = core()
    session(c, 'chat-2', 'chat/lead-acme-restore-21', AT)
    session(c, 'chat-1', 'chat/lead-acme-restore', AT - DISPATCH_SIBLING_MS - 1)
    session(c, 'chat-0', 'chat/lead-acme-restore-3', AT, 'closed')
    session(c, 'near', 'chat/lead-acme-restore-lhpay', AT)
    const call = routerDispatch(c, hint([{ kind: 'anchor', chat: 'chat-2' }]), dm)
    expect(call).toMatchObject({ auto: true, target: 'chat-2' })
  })
})

describe('dispatchAddressBase', () => {
  it('drops the chat number', () => {
    expect(dispatchAddressBase('chat/lead-acme-21')).toBe('chat/lead-acme')
    expect(dispatchAddressBase('chat/lead-acme-')).toBe('chat/lead-acme')
    expect(dispatchAddressBase('acme/w-ann')).toBe('acme/w-ann')
    expect(dispatchAddressBase('acme/w-dev-12345')).toBe('acme/w-dev-12345')
    expect(dispatchAddressBase('acme/w-dev-12345-2')).toBe('acme/w-dev-12345')
    expect(dispatchAddressBase(null)).toBeNull()
    expect(dispatchAddressBase('  ')).toBeNull()
  })
})
