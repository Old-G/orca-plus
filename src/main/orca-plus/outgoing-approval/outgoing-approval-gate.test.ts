import { afterEach, describe, expect, it } from 'vitest'
import { holdOwnCall } from './outgoing-own-calls'
import { PulseDb } from '../pulse/pulse-db'
import { OutgoingApprovalGate, type GateReply } from './outgoing-approval-gate'
import {
  outgoingApprovalBellItem,
  splitOutgoingApprovalBody
} from '../../../shared/outgoing-approval/outgoing-approval-bell'
import { matchStandingRule } from '../../../shared/outgoing-approval/outgoing-standing-rules'

const open: PulseDb[] = []

afterEach(() => {
  for (const db of open.splice(0)) {
    db.close()
  }
})

function setup(options: { holdMs?: number; abandonAfterMs?: number } = {}) {
  let now = 1_000_000
  const db = new PulseDb(':memory:')
  open.push(db)
  let changes = 0
  const gate = new OutgoingApprovalGate({
    db: () => db,
    now: () => now,
    holdMs: options.holdMs ?? 1_000,
    abandonAfterMs: options.abandonAfterMs,
    onChanged: () => {
      changes += 1
    }
  })
  return {
    db,
    gate,
    advance: (ms: number) => {
      now += ms
    },
    changes: () => changes
  }
}

function slackHook(toolUseId = 'toolu_1', message = 'Привет, Анна') {
  return {
    hook: {
      session_id: 'sess-1',
      cwd: '/repo',
      hook_event_name: 'PreToolUse',
      tool_name: 'mcp__claude_ai_Slack__slack_send_message',
      tool_input: { channel_id: 'D1', message },
      tool_use_id: toolUseId
    },
    agent: 'claude',
    paneKey: 'tab-1:leaf-1',
    agentSessionId: null
  }
}

function pendingId(reply: GateReply): string {
  if (reply.state !== 'pending') {
    throw new Error(`expected pending, got ${reply.state}`)
  }
  return reply.id
}

function output(reply: GateReply) {
  if (reply.state !== 'final') {
    throw new Error(`expected final, got ${reply.state}`)
  }
  return reply.output.hookSpecificOutput
}

describe('OutgoingApprovalGate', () => {
  it('lets a push to main through and holds a force push', () => {
    const { gate } = setup()
    const push = (command: string, toolUseId: string) =>
      gate.submit({
        ...slackHook(toolUseId),
        hook: {
          session_id: 'sess-1',
          hook_event_name: 'PreToolUse',
          tool_name: 'Bash',
          tool_input: { command },
          tool_use_id: toolUseId
        }
      })

    expect(push('git push origin main', 'toolu_a')).toEqual({ state: 'pass' })
    expect(push('git push --force origin main', 'toolu_b').state).toBe('pending')
  })

  it('passes calls that do not leave the machine', () => {
    const { gate, db } = setup()
    const reply = gate.submit({
      ...slackHook(),
      hook: {
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'git status' }
      }
    })
    expect(reply).toEqual({ state: 'pass' })
    expect(db.listDrafts()).toEqual([])
  })

  it('passes non-PreToolUse payloads and malformed input', () => {
    const { gate } = setup()
    expect(gate.submit({ ...slackHook(), hook: { hook_event_name: 'PostToolUse' } })).toEqual({
      state: 'pass'
    })
    expect(gate.submit({ ...slackHook(), hook: 'not json' })).toEqual({ state: 'pass' })
  })

  it('holds an outgoing call as a pending draft with the call attached', () => {
    const { gate, db, changes } = setup()
    const id = pendingId(gate.submit(slackHook()))
    const draft = db.getDraft(id)
    expect(draft).toMatchObject({
      kind: 'message',
      status: 'pending',
      source: 'gate',
      target: 'D1',
      body: 'Привет, Анна',
      title: 'Slack · send message'
    })
    expect(draft?.call).toMatchObject({
      toolUseId: 'toolu_1',
      paneKey: 'tab-1:leaf-1',
      editField: 'message'
    })
    expect(changes()).toBe(1)
    expect(gate.pending().map((d) => d.id)).toEqual([id])
  })

  it('finds the same draft when the hook re-submits after a reconnect', () => {
    const { gate, db } = setup()
    const first = pendingId(gate.submit(slackHook()))
    expect(pendingId(gate.submit(slackHook()))).toBe(first)
    expect(db.listDrafts()).toHaveLength(1)
  })

  it('answers a waiting hook with allow once approved, and records the approval', async () => {
    const { gate, db } = setup({ holdMs: 60_000 })
    const id = pendingId(gate.submit(slackHook()))
    const waiting = gate.wait(id)
    gate.decide(id, 'approved')
    const hook = output(await waiting)
    expect(hook).toMatchObject({
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      permissionDecisionReason: 'The user approved this action in the Orca+ bell.'
    })
    expect(String(hook.additionalContext)).toMatch(
      /pulse wait add --direction on-them[\s\S]*message link from the tool result[\s\S]*channel is D1/
    )
    expect(db.getDraft(id)?.status).toBe('sent')
    expect(db.listDecisions().map((d) => [d.kind, d.outcome, d.draftId])).toEqual([
      ['approval', 'approved', id]
    ])
  })

  // Approve speed 21.12: the hook's answer must not wait for the ledger (seconds on a busy pulse.db).
  describe('the ledger row of an approval', () => {
    const thread = 'slack:C0ACME0001:1792000000.000100'
    const sentTo = () => ({
      service: 'Slack',
      operation: 'send message',
      targetName: '#general',
      targetId: 'C0ACME0001',
      threadTs: '1792000000.000100',
      replyingTo: null,
      chatName: null,
      agentSessionId: 'chat-1',
      worktreeId: null,
      project: null,
      head: null,
      taskId: null,
      taskUrl: null,
      taskName: null,
      ref: null,
      footer: null,
      movedTo: null
    })
    const nextTick = () => new Promise((resolve) => setImmediate(resolve))
    const textsAt = (db: PulseDb, key: string) =>
      db
        .listLedgerFeed(0)
        .conversations.filter((c) => c.key === key)
        .flatMap((c) => c.messages.map((m) => m.text))

    it('is written after the hook is answered with the decision stored', async () => {
      const { gate, db } = setup({ holdMs: 60_000 })
      const id = pendingId(gate.submit(slackHook()))
      const waiting = gate.wait(id)
      gate.decide(id, 'approved', undefined, sentTo)
      expect(output(await waiting).permissionDecision).toBe('allow')
      expect(db.listDecisions().map((d) => d.draftId)).toEqual([id])
      expect(db.listLedgerConversations()).toEqual([])
      await nextTick()
      expect(textsAt(db, thread)).toEqual(['Привет, Анна'])
    })

    it('is not written beside the send’s own receipt, also on a row the Slack reader put first', async () => {
      const { gate, db } = setup({ holdMs: 60_000 })
      const id = pendingId(gate.submit(slackHook()))
      gate.decide(id, 'approved', undefined, sentTo)
      db.ingestLedgerSignal({
        key: thread,
        ts: '1792000001.000100',
        at: 1_000_001,
        author: null,
        authorId: null,
        fromOwner: true,
        text: 'Привет, Анна',
        link: null,
        reader: 'slack-api',
        forOwner: false,
        project: null,
        title: 'Привет, Анна'
      })
      db.recordAgentSend({
        key: thread,
        ts: '1792000001.000100',
        at: 1_000_001,
        text: 'Привет, Анна',
        link: null,
        title: 'Привет, Анна',
        project: null,
        sessionId: 'chat-1',
        call: { sessionId: 'sess-1', toolUseId: 'toolu_1' }
      })
      await nextTick()
      expect(textsAt(db, thread)).toEqual(['Привет, Анна'])
    })
  })

  it('names the thread an approved reply waits in, and adds nothing to other services', async () => {
    const { gate } = setup()
    const threaded = slackHook('toolu_t')
    const id = pendingId(
      gate.submit({
        ...threaded,
        hook: {
          ...threaded.hook,
          tool_input: { ...threaded.hook.tool_input, thread_ts: '1700.0001' }
        }
      })
    )
    gate.decide(id, 'approved')
    expect(String(output(await gate.wait(id)).additionalContext)).toMatch(
      /--source-ref "https:\/\/slack\.com\/archives\/D1\/p<[^>]+>\?thread_ts=1700\.0001"/
    )
    const comment = pendingId(
      gate.submit({
        ...slackHook('toolu_c'),
        hook: {
          ...slackHook('toolu_c').hook,
          tool_name: 'mcp__claude_ai_Gmail__send_message',
          tool_input: { to: 'ann@example.com', body: 'Готово' }
        }
      })
    )
    gate.decide(comment, 'approved')
    expect(output(await gate.wait(comment)).additionalContext).toBeUndefined()
  })

  it('runs the edited text in place of the original field', async () => {
    const { gate } = setup()
    const id = pendingId(gate.submit(slackHook()))
    gate.decide(id, 'edited', 'Привет! Напоминаю про макеты.')
    expect(output(await gate.wait(id)).updatedInput).toEqual({
      channel_id: 'D1',
      message: 'Привет! Напоминаю про макеты.'
    })
  })

  it('a long call the card shows whole runs as it came', async () => {
    const { gate } = setup()
    const message = 'x'.repeat(20_100)
    const id = pendingId(gate.submit(slackHook('toolu_1', message)))
    gate.decide(id, 'approved')
    const released = output(await gate.wait(id))
    expect(released.permissionDecision).toBe('allow')
    expect(released.updatedInput).toBeUndefined()
  })

  it('a long command is on the card to its last word, and its edited text runs whole', async () => {
    const { gate, db } = setup()
    const command = `ssh host-a 'rm -rf /srv/data' # ${'x'.repeat(60_000)} the end`
    const { hook, ...rest } = slackHook()
    const id = pendingId(
      gate.submit({ ...rest, hook: { ...hook, tool_name: 'Bash', tool_input: { command } } })
    )
    const { body } = outgoingApprovalBellItem(db.getDraft(id)!)
    expect(splitOutgoingApprovalBody(body ?? null).text).toBe(command)
    const edited = `${command}, edited`
    gate.decide(id, 'edited', edited)
    expect(output(await gate.wait(id)).updatedInput).toEqual({ command: edited })
  })

  it('a card stored with a clipped text is not approved as it is: the owner did not see its end', async () => {
    const { gate, db } = setup()
    const message = 'x'.repeat(20_100)
    const call = db.getDraft(pendingId(gate.submit(slackHook())))!.call!
    const { record } = db.addDraft({
      kind: 'message',
      body: message.slice(0, 20_000),
      source: 'gate',
      call: { ...call, toolInput: { channel_id: 'D1', message } }
    })
    expect(() => gate.decide(record.id, 'approved')).toThrow('only the start')
    expect(() => gate.decide(record.id, 'edited', record.body)).toThrow('only the start')
    gate.decide(record.id, 'edited', 'short')
    expect(output(await gate.wait(record.id)).updatedInput).toEqual({
      channel_id: 'D1',
      message: 'short'
    })
  })

  it('puts an approved message into the thread the owner picked', async () => {
    const { gate } = setup()
    const id = pendingId(gate.submit(slackHook()))
    gate.decide(id, 'approved', undefined, undefined, { threadTs: '1792156555.418929' })
    expect(output(await gate.wait(id)).updatedInput).toEqual({
      channel_id: 'D1',
      message: 'Привет, Анна',
      thread_ts: '1792156555.418929'
    })
  })

  it('tells the agent where to send a moved message instead of «rejected»', async () => {
    const { gate } = setup()
    const id = pendingId(gate.submit(slackHook()))
    gate.decide(id, 'rejected', undefined, undefined, { denyReason: 'Post it in DEV-1 instead.' })
    const answer = output(await gate.wait(id))
    expect(answer.permissionDecision).toBe('deny')
    expect(answer.permissionDecisionReason).toBe('Post it in DEV-1 instead.')
  })

  it('denies a rejected call and tells the agent not to retry', async () => {
    const { gate, db } = setup()
    const id = pendingId(gate.submit(slackHook()))
    gate.decide(id, 'rejected')
    const hook = output(await gate.wait(id))
    expect(hook.permissionDecision).toBe('deny')
    expect(String(hook.permissionDecisionReason)).toMatch(/rejected.*Do not retry/)
    expect(db.listDecisions()[0]?.outcome).toBe('rejected')
  })

  it('keeps answering the same way when the hook asks again', async () => {
    const { gate } = setup()
    const id = pendingId(gate.submit(slackHook()))
    gate.decide(id, 'approved')
    expect(output(await gate.wait(id)).permissionDecision).toBe('allow')
    expect(output(await gate.wait(id)).permissionDecision).toBe('allow')
  })

  it('returns pending again when nobody decides within one hold', async () => {
    const { gate } = setup({ holdMs: 5 })
    const id = pendingId(gate.submit(slackHook()))
    expect(await gate.wait(id)).toEqual({ state: 'pending', id })
  })

  it('refuses edits for a call without editable text', () => {
    const { gate } = setup()
    const id = pendingId(
      gate.submit({
        ...slackHook(),
        hook: {
          hook_event_name: 'PreToolUse',
          tool_name: 'mcp__claude_ai_ClickUp__clickup_delete_task',
          tool_input: { task_id: '86a', list_id: '901' },
          tool_use_id: 'toolu_2'
        }
      })
    )
    expect(() => gate.decide(id, 'edited', 'x')).toThrow(/no editable text/)
  })

  it('denies an unknown id and anything that is not a gate draft', async () => {
    const { gate, db } = setup()
    expect(output(await gate.wait('nope')).permissionDecision).toBe('deny')
    const { record } = db.addDraft({ kind: 'message', body: 'from an agent', source: 'agent' })
    expect(output(await gate.wait(record.id)).permissionDecision).toBe('deny')
    expect(() => gate.decide(record.id, 'approved')).toThrow(/not a held call/)
  })

  it('abandons a pending call whose hook stopped polling, and only that one', async () => {
    const { gate, db, advance } = setup({ abandonAfterMs: 120_000, holdMs: 1 })
    const stale = pendingId(gate.submit(slackHook('toolu_old')))
    for (let step = 0; step < 4; step += 1) {
      advance(30_000)
      expect(gate.sweepAbandoned()).toBe(0)
    }
    const live = pendingId(gate.submit(slackHook('toolu_new')))
    advance(30_000)
    expect(gate.sweepAbandoned()).toBe(1)
    expect(db.getDraft(stale)?.status).toBe('rejected')
    expect(db.getDraft(live)?.status).toBe('pending')
    expect(db.listDecisions()).toEqual([])
    const hook = output(await gate.wait(stale))
    expect(String(hook.permissionDecisionReason)).toMatch(/stopped asking/)
    expect(String(hook.permissionDecisionReason)).not.toMatch(/rejected/)
  })

  it('keeps every card through a machine sleep, when hooks were frozen too', () => {
    const { gate, db, advance } = setup({ abandonAfterMs: 120_000, holdMs: 1 })
    const held = pendingId(gate.submit(slackHook('toolu_sleep')))
    advance(30_000)
    expect(gate.sweepAbandoned()).toBe(0)
    advance(16 * 60_000)
    expect(gate.sweepAbandoned()).toBe(0)
    expect(db.getDraft(held)?.status).toBe('pending')
    advance(30_000)
    expect(gate.sweepAbandoned()).toBe(0)
    expect(db.getDraft(held)?.status).toBe('pending')
  })
})

describe('router feedback: own calls of Orca+', () => {
  const thanks = {
    toolName: 'mcp__claude_ai_Slack__slack_send_message',
    toolInput: { channel_id: 'C1', message: 'Спасибо!', thread_ts: '1.0' },
    fingerprint: 'own:router-thanks:C1:2.0'
  }
  it('holds one card per fingerprint that the sweep never drops', () => {
    const { db, gate, advance } = setup({ abandonAfterMs: 1_000 })
    const first = holdOwnCall({ db: () => db }, thanks)
    expect(holdOwnCall({ db: () => db }, thanks)?.id).toBe(first?.id)
    advance(500)
    gate.sweepAbandoned()
    advance(800)
    expect(gate.sweepAbandoned()).toBe(0)
    expect(gate.pending().map((d) => d.id)).toEqual([first?.id])
  })

  it('refuses a call the gate does not hold or a fingerprint not marked own', () => {
    const { db } = setup()
    expect(holdOwnCall({ db: () => db }, { ...thanks, fingerprint: 'gate:x' })).toBeNull()
    expect(holdOwnCall({ db: () => db }, { ...thanks, toolName: 'Read' })).toBeNull()
  })

  it('hands the thread of the owner’s answer to the main process once', () => {
    const { db, gate } = setup()
    const held = holdOwnCall({ db: () => db }, thanks)!
    gate.decide(held.id, 'approved', undefined, undefined, { threadTs: '1792156555.418929' })
    expect(gate.takeOwnRelease(held.id)).toEqual({ threadTs: '1792156555.418929' })
    expect(gate.takeOwnRelease(held.id)).toEqual({})
  })
})

describe('OutgoingApprovalGate · owner post across a restart', () => {
  const SENT = 'Sent. Orca+ posted it as the user; do not send it again.'
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  // Why: a restart is a new gate over the same database; the in-memory post state is gone.
  function restartedGate(db: PulseDb) {
    return new OutgoingApprovalGate({ db: () => db, holdMs: 1_000 })
  }

  function approveWithPost(post: () => Promise<string | null>) {
    const { db, gate } = setup()
    const id = pendingId(gate.submit(slackHook()))
    gate.decide(id, 'approved', undefined, undefined, { post })
    return { db, gate, id }
  }

  it('never releases the agent’s send when Orca+ restarted mid-post', async () => {
    const { db, id } = approveWithPost(() => new Promise<string | null>(() => {}))
    const after = output(await restartedGate(db).wait(id))
    expect(after.permissionDecision).toBe('deny')
    expect(after.permissionDecisionReason).toMatch(/may be there already/)
    expect(db.getDraft(id)?.status).toBe('sent')
  })

  it('tells the agent the post went out when the restart came after it', async () => {
    const { db, id } = approveWithPost(() => Promise.resolve(SENT))
    await settle()
    // The hook never took that answer; it asks the restarted Orca+ again.
    expect(db.getDraft(id)?.status).toBe('approved')
    const again = output(await restartedGate(db).wait(id))
    expect(again).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: SENT })
    expect(db.getDraft(id)?.status).toBe('sent')
  })

  it('still lets the agent send when Orca+ declined to post it', async () => {
    const { db, id } = approveWithPost(() => Promise.resolve(null))
    await settle()
    expect(db.draftOwnerPost(id)).toEqual({ state: 'declined' })
    expect(output(await restartedGate(db).wait(id)).permissionDecision).toBe('allow')
  })
})

describe('HX T2c: «Always for this» standing rules', () => {
  function ruled() {
    const db = new PulseDb(':memory:')
    open.push(db)
    const rule = db.outgoingRules.add({
      service: 'Slack',
      operation: 'send message',
      target: 'D1',
      draftId: null
    })
    const gate = new OutgoingApprovalGate({
      db: () => db,
      now: () => 1_000_000,
      holdMs: 10,
      standingRule: (action) =>
        matchStandingRule(action, db.outgoingRules.listLive(Date.now()), Date.now())
    })
    return { db, gate, rule }
  }

  function to(channel: string, toolUseId: string) {
    const base = slackHook(toolUseId)
    return {
      ...base,
      hook: { ...base.hook, tool_input: { channel_id: channel, message: 'Привет' } }
    }
  }

  it('holds the same message to the same addressee without a card, marked with the rule', () => {
    const { gate, rule } = ruled()
    const id = pendingId(gate.submit(to('D1', 'toolu_r1')))
    expect(gate.pending().map((draft) => draft.id)).toEqual([id])
    expect(gate.pendingCards()).toEqual([])
    expect(gate.standingRuleOf(id)?.id).toBe(rule.id)
  })

  it('gives another addressee its card', () => {
    const { gate } = ruled()
    const id = pendingId(gate.submit(to('D2', 'toolu_r2')))
    expect(gate.pendingCards().map((draft) => draft.id)).toEqual([id])
    expect(gate.standingRuleOf(id)).toBeNull()
  })

  it('never lets a rule cover a destructive call to the same target', () => {
    const { gate } = ruled()
    const base = slackHook('toolu_r3')
    const id = pendingId(
      gate.submit({
        ...base,
        hook: {
          ...base.hook,
          tool_name: 'mcp__claude_ai_Slack__slack_delete_message',
          tool_input: { channel_id: 'D1', ts: '1792000000.000100' }
        }
      })
    )
    expect(gate.pendingCards().map((draft) => draft.id)).toEqual([id])
  })

  it('shows the card again when the rule could not approve, and clears the mark on a decision', () => {
    const { gate } = ruled()
    const first = pendingId(gate.submit(to('D1', 'toolu_r4')))
    gate.dropStandingRule(first)
    expect(gate.pendingCards().map((draft) => draft.id)).toEqual([first])
    const second = pendingId(gate.submit(to('D1', 'toolu_r5')))
    gate.decide(second, 'approved')
    expect(gate.standingRuleOf(second)).toBeNull()
  })

  it('keeps the card when reading the rules fails', () => {
    const db = new PulseDb(':memory:')
    open.push(db)
    const gate = new OutgoingApprovalGate({
      db: () => db,
      standingRule: () => {
        throw new Error('disk')
      }
    })
    const id = pendingId(gate.submit(to('D1', 'toolu_r6')))
    expect(gate.pendingCards().map((draft) => draft.id)).toEqual([id])
  })
})
