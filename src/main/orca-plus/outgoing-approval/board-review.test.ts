import { expect, it } from 'vitest'
import { PulseDb } from '../pulse/pulse-db'
import { reviewFromPhone } from './board-review'
import { OutgoingApprovalGate } from './outgoing-approval-gate'
import { HqBoardReviewParams } from '../../../shared/rpc-contract/hq-board-params'

it('an approved phone can release only the exact preview once, across revocation and a desktop race', async () => {
  const db = new PulseDb(':memory:')
  try {
    const gate = new OutgoingApprovalGate({ db: () => db })
    const service: NonNullable<Parameters<typeof reviewFromPhone>[2]> = {
      db: () => db,
      pending: () => gate.pendingCards(),
      context: () => undefined,
      work: () => null,
      review: () => false,
      decide: (id, outcome, body, _choice, proof) => {
        gate.decide(id, outcome, body, undefined, undefined, proof)
      }
    }
    const issue = (tool: string) => {
      const pending = gate.submit({
        agent: 'claude',
        paneKey: null,
        agentSessionId: null,
        hook: {
          session_id: 'session',
          cwd: '/repo',
          hook_event_name: 'PreToolUse',
          tool_name: 'mcp__claude_ai_Slack__slack_send_message',
          tool_use_id: tool,
          tool_input: { channel_id: 'D1', message: 'Draft' }
        }
      })
      if (pending.state !== 'pending') {
        throw new Error('not held')
      }
      return pending.id
    }
    const draftId = issue('one')
    const phone = { deviceId: 'phone', pairedAt: 1, revision: 1 }
    const ctx = {
      clientKind: 'mobile',
      callerScope: { kind: 'mobile' },
      pairedDeviceId: 'phone',
      deviceSelf: { currentBoardPhone: () => phone }
    } as const
    const preview = { kind: 'preview', draftId } as const
    const command = (id: string) => {
      const res = reviewFromPhone(ctx, { ...preview, draftId: id }, service)
      if (res.kind !== 'preview') {
        throw new Error('no preview')
      }
      const { token, expires } = res.preview
      return HqBoardReviewParams.parse({
        kind: 'decide',
        draftId: id,
        token,
        expires,
        reply: { action: 'approve' }
      })
    }
    expect(reviewFromPhone(ctx, preview, service).kind).toBe('denied')
    db.boardGrant('phone', 1, true)
    const old = command(draftId)
    const changed = gate.submit({
      agent: 'claude',
      paneKey: null,
      agentSessionId: null,
      hook: {
        session_id: 'session',
        cwd: '/repo',
        hook_event_name: 'PreToolUse',
        tool_name: 'mcp__claude_ai_Slack__slack_send_message',
        tool_use_id: 'one',
        tool_input: { channel_id: 'D2', message: 'Draft' }
      }
    })
    expect(changed).toMatchObject({
      state: 'final',
      output: { hookSpecificOutput: { permissionDecision: 'deny' } }
    })
    expect(reviewFromPhone({ ...ctx, pairedDeviceParentId: 'other' }, old, service).kind).toBe(
      'denied'
    )
    phone.revision++
    expect(reviewFromPhone(ctx, old, service).kind).toBe('changed')
    phone.revision--
    db.boardGrant('phone', 1, false)
    expect(reviewFromPhone(ctx, old, service).kind).toBe('denied')
    db.boardGrant('phone', 1, true)
    expect(reviewFromPhone(ctx, old, service).kind).toBe('changed')
    const latest = command(draftId)
    const other = issue('two')
    expect(
      reviewFromPhone(ctx, HqBoardReviewParams.parse({ ...latest, draftId: other }), service).kind
    ).toBe('changed')
    const stale = command(other)
    gate.decide(other, 'rejected')
    expect(reviewFromPhone(ctx, stale, service).kind).toBe('changed')
    const hooks = [gate.wait(draftId), gate.wait(draftId)]
    expect(reviewFromPhone(ctx, latest, service).kind).toBe('saved')
    const pair = await Promise.all(hooks)
    const afterRestart = new OutgoingApprovalGate({ db: () => db })
    const replies = [...pair, await afterRestart.wait(draftId)]
    expect(
      replies.map((r) =>
        r.state === 'final' ? r.output.hookSpecificOutput.permissionDecision : null
      )
    ).toEqual(['allow', 'deny', 'deny'])
    expect(reviewFromPhone(ctx, latest, service).kind).toBe('changed')
    expect(
      db
        .listDecisions({ kind: 'approval' })
        .map((d) => d.outcome)
        .sort()
    ).toEqual(['approved', 'rejected'])
  } finally {
    db.close()
  }
})
