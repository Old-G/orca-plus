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
    const log = vi.fn()
    await runOwnCall(db, draft, {}, post, log)
    expect(post).toHaveBeenCalledWith({ channel: 'C1', threadTs: '1.0', text: 'Спасибо!' })
    expect(log).toHaveBeenCalledWith('post', 'done', { channel: 'C1', ts: '1.0', id: draft.id })
    expect(db.getDraft(draft.id)?.status).toBe('sent')
  })

  it('posts the text the owner edited, into the thread the card was moved to', async () => {
    const { db, draft } = approved('Спасибо, Ann!')
    const post = vi.fn(async () => 'done' as const)
    await runOwnCall(db, draft, { threadTs: '9.0' }, post, vi.fn())
    expect(post).toHaveBeenCalledWith({ channel: 'C1', threadTs: '9.0', text: 'Спасибо, Ann!' })
  })

  it('marks the card failed when Slack refuses (no chat:write yet)', async () => {
    const { db, draft } = approved()
    const log = vi.fn()
    await runOwnCall(db, draft, {}, async () => 'missing-scope', log)
    expect(db.getDraft(draft.id)?.status).toBe('failed')
    // R5d: the refusal reaches hq-router.log, not only the console.
    expect(log).toHaveBeenCalledWith('post', 'missing-scope', {
      channel: 'C1',
      ts: '1.0',
      id: draft.id
    })
  })

  // Custom build (slack-owner-post, owner 30.11): the footer goes small and grey under the text.
  it('posts the footer in a context block under the text', async () => {
    const db = new PulseDb(':memory:')
    open.push(db)
    const held = holdOwnCall(
      { db: () => db },
      {
        ...thanks,
        toolInput: { channel_id: 'C0ACME0001', message: 'Спасибо!', thread_ts: '1792591322.829169' },
        fingerprint: 'own:router-thanks:C0ACME0001:1'
      }
    )!
    db.decideDraft(held.id, 'approved')
    const post = vi.fn(async () => 'done' as const)
    await runOwnCall(db, db.getDraft(held.id)!, { footer: '↳ via Claude · ref abc123' }, post, vi.fn())
    expect(post).toHaveBeenCalledWith({
      channel: 'C0ACME0001',
      threadTs: '1792591322.829169',
      text: 'Спасибо!',
      replyBroadcast: false,
      blocks: [
        { type: 'markdown', text: 'Спасибо!' },
        { type: 'context', elements: [{ type: 'mrkdwn', text: '↳ via Claude · ref abc123' }] }
      ]
    })
  })

  it('marks a card of an unknown call failed and posts nothing', async () => {
    const { db, draft } = approved()
    const post = vi.fn(async () => 'done' as const)
    await runOwnCall(
      db,
      { ...draft, call: { ...draft.call!, toolName: 'Read' } },
      {},
      post,
      vi.fn()
    )
    expect(post).not.toHaveBeenCalled()
    expect(db.getDraft(draft.id)?.status).toBe('failed')
  })
})
