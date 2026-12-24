import { afterEach, describe, expect, it } from 'vitest'
import { PulseDb } from '../pulse/pulse-db'
import { reviewFromPhone } from './board-review'
import { OutgoingApprovalGate } from './outgoing-approval-gate'
import { decideOutgoingCall, outgoingApprovalOptions } from './outgoing-approval-decide'
import { MovedApprovals } from './outgoing-moved-approvals'
import type { OutgoingApprovalContext } from '../../../shared/outgoing-approval/outgoing-approval-bell'
import { boardResult, HqBoardReviewParams } from '../../../shared/rpc-contract/hq-board-params'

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

const open: PulseDb[] = []
afterEach(() => {
  for (const db of open.splice(0)) {
    db.close()
  }
})

const THREAD = '1792000000.000100'
const task = { id: 'DEV-101', url: 'https://app.clickup.com/t/9/DEV-101', name: 'Exports' }
const source = {
  author: 'Ann',
  where: '#exports',
  at: 1_792_000_000_000,
  text: 'Is the export ready?',
  link: 'https://acme.slack.com/archives/C0AAAAAAAAA/p1792000000000100'
}
const works = {
  current: 'work-own-1',
  suggested: false,
  choices: [
    { id: 'work-own-1', title: 'Exports', why: 'this chat’s work' },
    { id: 'work-lead-2', title: 'Lead', why: 'an open Lead' }
  ]
}

/** The desktop's own gate, options and decision over a memory database; only names are given. */
function desk(
  named: OutgoingApprovalContext = { targetName: '#exports', chatName: 'Acme', task, source }
) {
  const db = new PulseDb(':memory:')
  open.push(db)
  const gate = new OutgoingApprovalGate({ db: () => db, holdMs: 10 })
  const contexts = new Map<string, OutgoingApprovalContext>()
  const rules: unknown[] = []
  const deps = {
    gate,
    context: (id: string) => contexts.get(id),
    workspaceOf: () => null,
    moved: new MovedApprovals(),
    decisions: (limit: number) => db.listDecisions({ kind: 'approval', limit }),
    waitings: () => db.listWaitings(),
    workPlan: () => works,
    saveRule: (rule: unknown) => void rules.push(rule)
  }
  const service: NonNullable<Parameters<typeof reviewFromPhone>[2]> = {
    db: () => db,
    pending: () => gate.pendingCards(),
    context: deps.context,
    work: deps.workPlan,
    options: (draft) => outgoingApprovalOptions(draft, contexts.get(draft.id) ?? {}, deps),
    review: () => false,
    decide: (id, outcome, body, choice, proof) => {
      decideOutgoingCall(deps, id, outcome, body, choice, null, proof)
    }
  }
  const ctx = {
    clientKind: 'mobile',
    callerScope: { kind: 'mobile' },
    pairedDeviceId: 'phone',
    deviceSelf: { currentBoardPhone: () => ({ deviceId: 'phone', pairedAt: 1, revision: 1 }) }
  } as const
  db.boardGrant('phone', 1, true)
  let calls = 0
  const hold = (input: Record<string, unknown> = {}) => {
    calls += 1
    const held = gate.submit({
      agent: 'claude',
      paneKey: null,
      agentSessionId: 'chat-1',
      hook: {
        session_id: 's1',
        cwd: '/p/acme',
        hook_event_name: 'PreToolUse',
        tool_name: 'mcp__claude_ai_Slack__slack_send_message',
        tool_use_id: `call-${calls}`,
        tool_input: { channel_id: 'C0AAAAAAAAA', message: 'The export is ready.', ...input }
      }
    })
    if (held.state !== 'pending') {
      throw new Error('not held')
    }
    contexts.set(held.id, named)
    return held.id
  }
  const preview = (draftId: string) => {
    const shown = boardResult.parse(reviewFromPhone(ctx, { kind: 'preview', draftId }, service))
    if (shown.kind !== 'preview') {
      throw new Error(`no preview: ${shown.kind}`)
    }
    return shown.preview
  }
  const press = (shown: ReturnType<typeof preview>, reply: unknown) => {
    const { draftId, token, expires } = shown
    const request = HqBoardReviewParams.safeParse({
      kind: 'decide',
      draftId,
      token,
      expires,
      reply
    })
    return request.success ? reviewFromPhone(ctx, request.data, service).kind : 'refused'
  }
  /** An earlier message of this chat in a thread of the channel: what makes the thread an offer. */
  const wroteInThread = () => {
    decideOutgoingCall(deps, hold({ thread_ts: THREAD }), 'approved', undefined, {})
  }
  return { db, gate, deps, service, ctx, contexts, rules, hold, preview, press, wroteInThread }
}

describe('the phone decides what the Mac card shows', () => {
  it("a phone is offered the Mac card's choices and can release only what it was offered", async () => {
    const { db, gate, hold, preview, press, wroteInThread } = desk()
    wroteInThread()
    const id = hold()
    const shown = preview(id)
    expect(shown).toMatchObject({
      place: '📍 Channel #exports',
      source,
      move: { to: 'clickup', task },
      threads: [{ ts: THREAD, said: 'The export is ready.' }],
      workOptions: works,
      always: { targetName: '#exports' }
    })
    const never = [
      { threadTs: '1792000000.999999' },
      { workId: 'work-other-9' },
      { moveTo: 'slack' },
      { threadTs: THREAD, workId: 'work-other-9' }
    ]
    for (const choice of never) {
      expect(press(shown, { action: 'approve', choice })).toBe('changed')
    }
    expect(gate.pending().map((draft) => draft.id)).toEqual([id])

    const choice = { threadTs: THREAD, workId: 'work-lead-2' }
    expect(press(shown, { action: 'approve', choice })).toBe('saved')
    expect(await gate.wait(id)).toMatchObject({
      output: {
        hookSpecificOutput: { permissionDecision: 'allow', updatedInput: { thread_ts: THREAD } }
      }
    })
    expect(db.listDecisions({ kind: 'approval' })[0].sentContext).toMatchObject({
      threadTs: THREAD,
      workId: 'work-lead-2'
    })
    expect(press(shown, { action: 'approve', choice })).toBe('changed')
  })
})
