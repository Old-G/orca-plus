import { describe, expect, it, vi } from 'vitest'
import {
  hqApproveChatDraft,
  hqParentChain,
  openHqChatOrLead,
  type HqChatTarget,
  type HqOpenDeps
} from './hq-open-chat-or-lead'

const closed: HqChatTarget = { worktreeId: 'wt-1', sessionId: 'closed' }
const lead: HqChatTarget = { worktreeId: 'wt-2', sessionId: 'lead' }
const shtab: HqChatTarget = { worktreeId: 'wt-3', sessionId: 'shtab' }

function deps(over: Partial<HqOpenDeps> & { openable?: string[] }): HqOpenDeps {
  const openable = over.openable ?? []
  return {
    open: vi.fn(async (chat: HqChatTarget) => openable.includes(chat.sessionId)),
    leadsOf: vi.fn(async () => [lead]),
    shtab: vi.fn(async () => shtab),
    putDraft: vi.fn(),
    ...over
  }
}

describe('to chat revives closed', () => {
  it('shows the closed chat itself once it is brought back, with no draft anywhere', async () => {
    const d = deps({ openable: ['closed'] })
    expect(await openHqChatOrLead(closed, 'draft', d)).toEqual({ kind: 'chat' })
    expect(d.leadsOf).not.toHaveBeenCalled()
    expect(d.putDraft).not.toHaveBeenCalled()
  })
})

describe('to chat follows a handoff', () => {
  const next: HqChatTarget = { worktreeId: 'wt-5', sessionId: 'next' }
  const goesOnIn = async (chat: HqChatTarget) =>
    chat.sessionId === 'closed' || chat.sessionId === 'lead' ? next : null

  it('a handed-off chat opens the chat that goes on with it', async () => {
    const d = deps({ openable: ['closed', 'next'], goesOnIn })
    expect(await openHqChatOrLead(closed, 'draft', d)).toEqual({ kind: 'chat' })
    expect(d.open).toHaveBeenCalledTimes(1)
    expect(d.open).toHaveBeenCalledWith(next)
  })

  it('opens the closed chat itself when the next one cannot be shown', async () => {
    const d = deps({ openable: ['closed'], goesOnIn })
    expect(await openHqChatOrLead(closed, null, d)).toEqual({ kind: 'chat' })
    expect(d.open).toHaveBeenLastCalledWith(closed)
  })

  it('puts the draft in the chat shown instead of a closed lead', async () => {
    const d = deps({
      openable: ['lead', 'next'],
      goesOnIn: async (chat) => (chat.sessionId === 'lead' ? next : null)
    })
    expect(await openHqChatOrLead(closed, 'draft', d)).toEqual({ kind: 'lead', chat: next })
    expect(d.putDraft).toHaveBeenCalledWith(next, 'draft')
  })
})

describe('to chat falls back to the lead', () => {
  it('opens the lead and puts the draft in its input when the chat cannot come back', async () => {
    const d = deps({ openable: ['lead'] })
    expect(await openHqChatOrLead(closed, 'По карточке Approve x', d)).toEqual({
      kind: 'lead',
      chat: lead
    })
    expect(d.putDraft).toHaveBeenCalledWith(lead, 'По карточке Approve x')
  })

  it('skips a lead that is gone too and takes the next one up', async () => {
    const upper: HqChatTarget = { worktreeId: 'wt-4', sessionId: 'upper' }
    const d = deps({ openable: ['upper'], leadsOf: vi.fn(async () => [lead, upper]) })
    expect(await openHqChatOrLead(closed, null, d)).toEqual({ kind: 'lead', chat: upper })
    expect(d.putDraft).not.toHaveBeenCalled()
  })

  it('goes to the Shtab when no lead can be opened, and to nothing only when the Shtab cannot', async () => {
    const d = deps({ openable: ['shtab'] })
    expect(await openHqChatOrLead(closed, 'draft', d)).toEqual({ kind: 'shtab', chat: shtab })
    expect(d.putDraft).toHaveBeenCalledWith(shtab, 'draft')
    expect(await openHqChatOrLead(closed, 'draft', deps({ shtab: async () => null }))).toEqual({
      kind: 'none'
    })
  })

  it('treats a throwing reader as «not here» and keeps going', async () => {
    const d = deps({
      openable: ['shtab'],
      leadsOf: vi.fn(async () => {
        throw new Error('rpc')
      })
    })
    expect((await openHqChatOrLead(closed, null, d)).kind).toBe('shtab')
  })
})

describe('draft and chain', () => {
  it('names the card in the draft and cuts a long body', () => {
    const text = hqApproveChatDraft({
      ref: 'draft-9',
      title: 'Approve an outgoing action',
      body: 'x'.repeat(3000)
    })
    expect(text).toContain('draft-9')
    expect(text.length).toBeLessThan(1400)
  })

  it('climbs launch links and handoffs, nearest first, and stops on a loop', () => {
    const links = {
      links: [
        { sessionId: 'a', parentSessionId: 'b', via: 'launch' as const, at: 1 },
        { sessionId: 'b', parentSessionId: 'a', via: 'send' as const, at: 2 }
      ],
      continues: []
    }
    expect(hqParentChain(links, 'a')).toEqual(['b'])
    expect(
      hqParentChain(
        {
          links: [{ sessionId: 'b', parentSessionId: 'lead', via: 'launch', at: 1 }],
          continues: [{ sessionId: 'a', fromSessionId: 'b' }]
        },
        'a'
      )
    ).toEqual(['lead'])
  })

  it('never offers a handoff predecessor as the Lead, only the launcher it passes on', () => {
    expect(
      hqParentChain(
        {
          links: [{ sessionId: 'old', parentSessionId: 'lead', via: 'launch', at: 1 }],
          continues: [{ sessionId: 'new', fromSessionId: 'old' }]
        },
        'new'
      )
    ).toEqual(['lead'])
  })

  it('shows nothing from a late fallback once the owner asked for another chat', async () => {
    let fresh = true
    const d = deps({
      openable: ['lead'],
      current: () => fresh,
      leadsOf: vi.fn(async () => {
        fresh = false
        return [lead]
      })
    })
    expect(await openHqChatOrLead(closed, 'draft', d)).toEqual({ kind: 'cancelled' })
    expect(d.putDraft).not.toHaveBeenCalled()
  })

  it('writes no draft when the owner picks another chat while the Lead is opening (Codex 02.12)', async () => {
    let fresh = true
    const d = deps({
      current: () => fresh,
      open: vi.fn(async (chat: HqChatTarget) => {
        if (chat.sessionId === 'lead') {
          fresh = false
          return true
        }
        return false
      })
    })
    expect(await openHqChatOrLead(closed, 'draft', d)).toEqual({ kind: 'cancelled' })
    expect(d.putDraft).not.toHaveBeenCalled()
  })
})
