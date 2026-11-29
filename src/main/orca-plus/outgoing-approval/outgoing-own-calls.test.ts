import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PulseDraft } from '../../../shared/pulse-types'
import { PulseDb } from '../pulse/pulse-db'
import { holdOwnCall, runOwnCall } from './outgoing-own-calls'

const open: PulseDb[] = []
afterEach(() => {
  for (const db of open.splice(0)) {
    db.close()
  }
})

const thanks = {
  toolName: 'mcp__claude_ai_Slack__slack_send_message',
  toolInput: { channel_id: 'C1', message: 'Спасибо!', thread_ts: '1.0' },
  fingerprint: 'own:router-thanks:C1:2.0'
}

/** A held thanks card the owner approved, as `decide` hands it to runOwnCall. */
function approved(edited?: string): { db: PulseDb; draft: PulseDraft } {
  const db = new PulseDb(':memory:')
  open.push(db)
  const held = holdOwnCall({ db: () => db }, thanks)
  if (!held) {
    throw new Error('thanks card not held')
  }
  db.decideDraft(held.id, edited ? 'edited' : 'approved', edited)
  return { db, draft: db.getDraft(held.id)! }
}

describe('runOwnCall: the owner approved an own card', () => {
  it('posts the thanks into its thread as the owner and marks the card sent', async () => {
    const { db, draft } = approved()
    const post = vi.fn(async () => 'done' as const)
    await runOwnCall(db, draft, {}, post)
    expect(post).toHaveBeenCalledWith({ channel: 'C1', threadTs: '1.0', text: 'Спасибо!' })
    expect(db.getDraft(draft.id)?.status).toBe('sent')
  })

  it('posts the text the owner edited, into the thread the card was moved to', async () => {
    const { db, draft } = approved('Спасибо, Ann!')
    const post = vi.fn(async () => 'done' as const)
    await runOwnCall(db, draft, { threadTs: '9.0' }, post)
    expect(post).toHaveBeenCalledWith({ channel: 'C1', threadTs: '9.0', text: 'Спасибо, Ann!' })
  })

  it('marks the card failed when Slack refuses (no chat:write yet)', async () => {
    const { db, draft } = approved()
    await runOwnCall(db, draft, {}, async () => 'missing-scope')
    expect(db.getDraft(draft.id)?.status).toBe('failed')
  })

  it('marks a card of an unknown call failed and posts nothing', async () => {
    const { db, draft } = approved()
    const post = vi.fn(async () => 'done' as const)
    await runOwnCall(db, { ...draft, call: { ...draft.call!, toolName: 'Read' } }, {}, post)
    expect(post).not.toHaveBeenCalled()
    expect(db.getDraft(draft.id)?.status).toBe('failed')
  })
})
