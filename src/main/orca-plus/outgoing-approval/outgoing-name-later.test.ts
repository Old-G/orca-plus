import { describe, expect, it, vi } from 'vitest'
import type { PulseDraft, PulseInboxItem } from '../../../shared/pulse-types'
import { createNameLater, needsNameLater, slackOrLedgerName } from './outgoing-name-later'

const slackNames = vi.hoisted(() => new Map<string, string>())
vi.mock('./outgoing-slack-names', () => ({
  slackConversationName: async (id: string) => slackNames.get(id) ?? null
}))

describe('slackOrLedgerName', () => {
  it("takes Slack's name, else the ledger's person, else nothing", async () => {
    slackNames.set('U0ANN', 'DM with Ann Lee')
    const name = slackOrLedgerName((id) => (id === 'D0BOB' ? 'Bob' : null))
    expect(await name('U0ANN')).toBe('DM with Ann Lee')
    expect(await name('D0BOB')).toBe('DM with Bob')
    expect(await name('C0NONE')).toBeNull()
  })
})

function draft(target: string, service = 'Slack'): PulseDraft {
  return {
    id: 'd1',
    kind: 'message',
    target,
    title: `${service} · send message`,
    body: 'hi',
    project: null,
    personId: null,
    source: 'outgoing-gate',
    sourceRef: null,
    fingerprint: null,
    status: 'pending',
    createdAt: 1,
    updatedAt: 1,
    call: {
      agent: 'claude',
      toolName: 'mcp__claude_ai_Slack__slack_send_message',
      toolInput: { channel_id: target, message: 'hi' },
      toolUseId: null,
      sessionId: null,
      cwd: '/Users/me/acme',
      paneKey: null,
      agentSessionId: null,
      service,
      operation: 'send message',
      editField: 'message'
    }
  }
}

const card = {
  id: 'card1',
  refId: 'd1',
  body: '📍 Unknown place: U0BBBBBBBBB — Slack could not name it\nSlack · send message → U0BBBBBBBBB\nhi'
} as PulseInboxItem

describe('needsNameLater', () => {
  it('asks again only for a Slack card whose place has no name', () => {
    expect(needsNameLater(draft('U0BBBBBBBBB'), {})).toBe(true)
    expect(needsNameLater(draft('U0BBBBBBBBB'), { targetName: 'DM with Bob Stone' })).toBe(false)
    expect(needsNameLater(draft('12487v2p1zf', 'ClickUp'), {})).toBe(false)
    // Why: the context got its name after the card showed an unknown place.
    expect(
      needsNameLater(draft('U0BBBBBBBBB'), { targetName: 'DM with Bob Stone' }, card.body)
    ).toBe(true)
  })
})

describe('createNameLater', () => {
  it('rewrites the open card with the name the slower lookup found', async () => {
    const setBody = vi.fn()
    const keep = vi.fn()
    const nameLater = createNameLater({
      describe: async () => ({ targetName: 'DM with Bob Stone' }),
      openCard: () => card,
      setBody,
      keep
    })
    expect(await nameLater(draft('U0BBBBBBBBB'))).toBe(true)
    expect(keep).toHaveBeenCalledWith('d1', { targetName: 'DM with Bob Stone' })
    expect(setBody).toHaveBeenCalledWith(
      'card1',
      '📍 DM: Bob Stone\nSlack · send message → DM with Bob Stone · from acme\nhi'
    )
  })

  it('never rewrites a card that already names its place', async () => {
    const setBody = vi.fn()
    const nameLater = createNameLater({
      describe: async () => ({ targetName: 'DM with Bob Stone' }),
      openCard: () => ({ ...card, body: '📍 DM: Bob\nSlack · send message → DM with Bob\nhi' }),
      setBody,
      keep: vi.fn()
    })
    expect(await nameLater(draft('U0BBBBBBBBB'))).toBe(true)
    expect(setBody).not.toHaveBeenCalled()
  })

  it('leaves the card alone when the id stays unknown, and tries each draft once', async () => {
    const setBody = vi.fn()
    const describe = vi.fn(async () => ({ targetName: null }))
    const nameLater = createNameLater({ describe, openCard: () => card, setBody, keep: vi.fn() })
    expect(await nameLater(draft('C0AAAAAAAAA'))).toBe(false)
    expect(await nameLater(draft('C0AAAAAAAAA'))).toBe(false)
    expect(describe).toHaveBeenCalledTimes(1)
    expect(setBody).not.toHaveBeenCalled()
  })
})
