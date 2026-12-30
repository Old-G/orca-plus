import { afterEach, describe, expect, it } from 'vitest'
import { PulseDb } from '../pulse/pulse-db'
import { answerBoardPhone, reviewFromPhone } from './board-review'
import { OutgoingApprovalGate } from './outgoing-approval-gate'
import { decideOutgoingCall, outgoingApprovalOptions } from './outgoing-approval-decide'
import { MovedApprovals } from './outgoing-moved-approvals'
import { NO_OUTGOING_APPROVAL_OPTIONS } from '../../../shared/outgoing-approval/outgoing-approval-options'
import type { OutgoingApprovalContext } from '../../../shared/outgoing-approval/outgoing-approval-bell'
import { MAX_OUTGOING_BODY_LENGTH } from '../../../shared/outgoing-approval/outgoing-action'
import { boardResult, HqBoardReviewParams } from '../../../shared/rpc-contract/hq-board-params'

function heldRequest(raw: unknown): Parameters<typeof reviewFromPhone>[1] {
  const request = HqBoardReviewParams.parse(raw)
  if (request.kind === 'ask' || request.kind === 'answer') {
    throw new Error('not about a held message')
  }
  return request
}

const NO_ASKS = {
  answer: () => {
    throw new Error('a held message is not a request')
  },
  words: async () => undefined
}

it('an approved phone can release only the exact preview once, across revocation and a desktop race', async () => {
  const db = new PulseDb(':memory:')
  try {
    const gate = new OutgoingApprovalGate({ db: () => db })
    const service: NonNullable<Parameters<typeof reviewFromPhone>[2]> = {
      db: () => db,
      pending: () => gate.pendingCards(),
      context: () => undefined,
      work: () => null,
      options: () => NO_OUTGOING_APPROVAL_OPTIONS,
      name: async () => {},
      ...NO_ASKS,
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
      return heldRequest({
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
    expect(reviewFromPhone(ctx, heldRequest({ ...latest, draftId: other }), service).kind).toBe(
      'changed'
    )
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
    people: () => db.listPeople(),
    workPlan: () => works,
    saveRule: (rule: unknown) => void rules.push(rule)
  }
  const service: NonNullable<Parameters<typeof reviewFromPhone>[2]> = {
    db: () => db,
    pending: () => gate.pendingCards(),
    context: deps.context,
    work: deps.workPlan,
    options: (draft) => outgoingApprovalOptions(draft, contexts.get(draft.id) ?? {}, deps),
    name: async () => {},
    ...NO_ASKS,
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
    const request = { kind: 'decide', draftId, token, expires, reply }
    return HqBoardReviewParams.safeParse(request).success
      ? reviewFromPhone(ctx, heldRequest(request), service).kind
      : 'refused'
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

  it('an approve without a choice goes out as before, under the card’s own work', async () => {
    const { db, gate, rules, hold, preview, press } = desk()
    const id = hold()
    expect(press(preview(id), { action: 'approve' })).toBe('saved')
    expect(await gate.wait(id)).toMatchObject({
      output: { hookSpecificOutput: { permissionDecision: 'allow' } }
    })
    expect(db.listDecisions({ kind: 'approval' })[0].sentContext).toMatchObject({
      threadTs: null,
      workId: 'work-own-1'
    })
    expect(rules).toEqual([])
  })

  it('an edited text goes into the picked thread', async () => {
    const { gate, hold, preview, press, wroteInThread } = desk()
    wroteInThread()
    const id = hold()
    const reply = { action: 'edit', text: 'Ready, take a look.', choice: { threadTs: THREAD } }
    expect(press(preview(id), reply)).toBe('saved')
    expect(await gate.wait(id)).toMatchObject({
      output: {
        hookSpecificOutput: {
          permissionDecision: 'allow',
          updatedInput: {
            thread_ts: THREAD,
            message: expect.stringContaining('Ready, take a look.')
          }
        }
      }
    })
  })

  it('a move to the task sends nothing itself and is recorded once', async () => {
    const { db, gate, deps, hold, preview, press } = desk()
    db.upsertPerson({ name: 'Ann', slackUserId: 'U0ANNLEE1', clickupUserId: '81344' })
    const id = hold({ message: '<@U0ANNLEE1> are the exports ready?' })
    const shown = preview(id)
    const reply = { action: 'approve', choice: { moveTo: 'clickup' } }
    expect(press(shown, reply)).toBe('saved')
    expect(press(shown, reply)).toBe('changed')
    expect(await gate.wait(id)).toMatchObject({
      output: {
        hookSpecificOutput: {
          permissionDecision: 'deny',
          permissionDecisionReason: expect.stringContaining(task.id)
        }
      }
    })
    expect(db.listDecisions({ kind: 'approval' })).toHaveLength(1)
    const comment = db.listDecisions({ kind: 'approval' })[0]
    expect(comment.sentContext).toMatchObject({ movedTo: 'clickup' })
    expect(Reflect.get(deps.moved, 'moved')).toHaveLength(1)
  })

  it('«Always» is kept only where the card offers it: a plain approve to a named addressee', () => {
    const { gate, rules, hold, preview, press, wroteInThread } = desk()
    wroteInThread()
    const id = hold()
    const shown = preview(id)
    expect(press(shown, { action: 'approve', choice: { always: true, threadTs: THREAD } })).toBe(
      'changed'
    )
    expect(press(shown, { action: 'approve', choice: { always: true, moveTo: 'clickup' } })).toBe(
      'changed'
    )
    expect(press(shown, { action: 'edit', text: 'Other', choice: { always: true } })).toBe(
      'refused'
    )
    expect(press(shown, { action: 'reject', choice: { always: true } })).toBe('refused')
    expect(gate.pending()).toHaveLength(1)
    expect(rules).toEqual([])
    expect(press(shown, { action: 'approve', choice: { always: true } })).toBe('saved')
    expect(rules).toMatchObject([{ target: 'C0AAAAAAAAA', draftId: id }])

    const unnamed = desk({})
    const bare = unnamed.preview(unnamed.hold())
    expect(bare).toMatchObject({ always: null, move: null, source: null })
    expect(unnamed.press(bare, { action: 'approve', choice: { always: true } })).toBe('changed')
    expect(unnamed.rules).toEqual([])
  })

  it('a press on an offer that has changed since is refused', () => {
    const { gate, contexts, hold, preview, press } = desk()
    const id = hold()
    const moved = preview(id)
    contexts.set(id, {
      targetName: '#exports',
      chatName: 'Acme',
      source,
      task: { ...task, id: 'DEV-102' }
    })
    expect(press(moved, { action: 'approve', choice: { moveTo: 'clickup' } })).toBe('changed')
    expect(gate.pending()).toHaveLength(1)
  })

  it('a held text the phone cannot show whole says so; a decided one only changed', () => {
    const { gate, ctx, service, hold } = desk()
    const id = hold({ message: 'x'.repeat(MAX_OUTGOING_BODY_LENGTH) })
    const ask = () =>
      boardResult.parse(reviewFromPhone(ctx, { kind: 'preview', draftId: id }, service))
    expect(ask()).toEqual({ kind: 'changed', why: 'mac-only' })
    gate.decide(id, 'rejected')
    expect(ask()).toEqual({ kind: 'changed' })
  })

  it('names are read for a preview only, and only for a phone that may see the card', async () => {
    const { db, contexts, ctx, service, hold } = desk()
    const id = hold()
    contexts.delete(id)
    const asked: string[] = []
    service.name = async (draftId) => {
      asked.push(draftId)
      contexts.set(draftId, { targetName: '#exports', source })
    }
    const request = { kind: 'preview', draftId: id } as const
    db.boardGrant('phone', 1, false)
    expect(await answerBoardPhone(ctx, request, service)).toEqual({ kind: 'denied' })
    expect(asked).toEqual([])
    db.boardGrant('phone', 1, true)
    const shown = await answerBoardPhone(ctx, request, service)
    expect(shown).toMatchObject({ preview: { place: '📍 Channel #exports', source } })
    await answerBoardPhone(ctx, request, service)
    expect(asked).toEqual([id])

    contexts.delete(id)
    service.name = async () => {
      throw new Error('no names')
    }
    expect((await answerBoardPhone(ctx, request, service)).kind).toBe('preview')
  })
})
