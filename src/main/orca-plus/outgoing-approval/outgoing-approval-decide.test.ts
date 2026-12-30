import { afterEach, describe, expect, it, vi } from 'vitest'
import { autoApproveBySettings } from './outgoing-auto-approve-journal'
import { approveByStandingRule, standingRuleLookup } from './outgoing-standing-rule-flow'
import { PulseDb } from '../pulse/pulse-db'
import { OutgoingApprovalGate, type GateReply } from './outgoing-approval-gate'
import {
  decideOutgoingCall,
  outgoingApprovalOptions,
  standingRuleApplies
} from './outgoing-approval-decide'

const open: PulseDb[] = []

afterEach(() => {
  for (const db of open.splice(0)) {
    db.close()
  }
})

const task = { id: 'DEV-18114', url: 'https://app.clickup.com/t/9/DEV-18114', name: 'Эталоны' }
const text = 'Петя, эталоны T3-D1 готовы, глянь пожалуйста до пятницы?'

function setup() {
  const db = new PulseDb(':memory:')
  open.push(db)
  const gate = new OutgoingApprovalGate({ db: () => db, holdMs: 10 })
  const deps = {
    gate,
    context: () => ({ chatName: 'Ядро acme-agents', task }),
    workspaceOf: () => 'wt-1',
    decisions: (limit: number) => db.listDecisions({ kind: 'approval', limit }),
    waitings: () => db.listWaitings()
  }
  const submit = (toolName: string, toolInput: Record<string, unknown>, toolUseId: string) => {
    const reply = gate.submit({
      hook: {
        session_id: 's1',
        cwd: '/p/acme-agents',
        hook_event_name: 'PreToolUse',
        tool_name: toolName,
        tool_input: toolInput,
        tool_use_id: toolUseId
      },
      agent: 'claude',
      paneKey: null,
      agentSessionId: 'chat-1'
    })
    if (reply.state !== 'pending') {
      throw new Error(`expected pending, got ${reply.state}`)
    }
    return reply.id
  }
  return { db, gate, deps, submit }
}

function hookOutput(reply: GateReply) {
  if (reply.state !== 'final') {
    throw new Error(`expected final, got ${reply.state}`)
  }
  return reply.output.hookSpecificOutput
}

describe('decideOutgoingCall', () => {
  it('keeps the HQ project of the sending chat on the decision and on its ledger message', async () => {
    const { db, deps, submit } = setup()
    const asked: unknown[] = []
    const id = submit(
      'mcp__claude_ai_Slack__slack_send_message',
      { channel_id: 'C0AAAAAAAAA', thread_ts: '1792000000.000100', message: text },
      't-project'
    )
    decideOutgoingCall(
      {
        ...deps,
        projectOf: (chat) => {
          asked.push(chat)
          return 'acme-agents-hq'
        }
      },
      id,
      'approved',
      undefined,
      {}
    )
    expect(asked).toEqual([{ worktreeId: 'wt-1', sessionId: 'chat-1', cwd: '/p/acme-agents' }])
    const [decision] = db.listDecisions()
    expect(decision).toMatchObject({ project: 'acme-agents-hq' })
    expect(decision.sentContext).toMatchObject({
      project: 'acme-agents',
      hqProject: 'acme-agents-hq'
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(db.listLedgerConversations()[0]).toMatchObject({ project: 'acme-agents-hq' })
  })

  it('leaves the project empty when HQ knows none for the chat, never the folder’s name', () => {
    const { db, deps, submit } = setup()
    const id = submit(
      'mcp__claude_ai_Slack__slack_send_message',
      { channel_id: 'C0AAAAAAAAA', thread_ts: '1792000000.000100', message: text },
      't-none'
    )
    decideOutgoingCall({ ...deps, projectOf: () => null }, id, 'approved', undefined, {})
    expect(db.listDecisions()[0]).toMatchObject({ project: null })
  })

  it('offers the task, and an approved message goes out as the plain text', async () => {
    const { db, gate, deps, submit } = setup()
    const id = submit(
      'mcp__claude_ai_Slack__slack_send_message',
      { channel_id: 'C0AAAAAAAAA', message: text },
      't1'
    )
    const draft = gate.pending()[0]
    const options = outgoingApprovalOptions(draft, deps.context(), deps)
    expect(options.move).toEqual({ to: 'clickup', task })
    decideOutgoingCall(deps, id, 'approved', undefined, {})
    const answer = hookOutput(await gate.wait(id))
    expect(answer.permissionDecision).toBe('allow')
    expect(answer.updatedInput).toBeUndefined()
    expect(db.listDecisions()[0]?.sentContext).toMatchObject({
      taskId: 'DEV-18114',
      ref: id.replace(/-/g, '').slice(0, 6),
      movedTo: null
    })
  })

  it('moves a Slack message to the task, and tells the agent its comment gets a card of its own', async () => {
    const { db, gate, deps, submit } = setup()
    const id = submit(
      'mcp__claude_ai_Slack__slack_send_message',
      { channel_id: 'C0AAAAAAAAA', message: text },
      't1'
    )
    expect(decideOutgoingCall(deps, id, 'approved', undefined, { moveTo: 'clickup' }).outcome).toBe(
      'rejected'
    )
    const told = hookOutput(await gate.wait(id))
    expect(told.permissionDecision).toBe('deny')
    expect(told.permissionDecisionReason).toContain('entity_id DEV-18114')
    expect(told.permissionDecisionReason).toContain('its own Approve card')
    expect(told.permissionDecisionReason).not.toContain('without a second')
    expect(db.listDecisions()[0]?.sentContext?.movedTo).toBe('clickup')

    const commentId = submit(
      'mcp__claude_ai_ClickUp__clickup_create_comment',
      { entity_id: 'DEV-18114', comment_text: `[@Петя](#user_mention#81344), ${text}` },
      't2'
    )
    expect(gate.pendingCards().map((held) => held.id)).toEqual([commentId])
  })

  it('moves the edited text, and refuses to move an erased one', async () => {
    const { db, gate, deps, submit } = setup()
    const id = submit(
      'mcp__claude_ai_Slack__slack_send_message',
      { channel_id: 'C0AAAAAAAAA', message: text },
      't1'
    )
    for (const erased of ['', ' \n', undefined]) {
      expect(() => decideOutgoingCall(deps, id, 'edited', erased, { moveTo: 'clickup' })).toThrow(
        'no text'
      )
    }
    expect(gate.pendingCards().map((held) => held.id)).toEqual([id])
    expect(db.listDecisions()).toEqual([])
    decideOutgoingCall(deps, id, 'edited', 'Is it done?', { moveTo: 'clickup' })
    const told = String(hookOutput(await gate.wait(id)).permissionDecisionReason)
    expect(told).toContain('Is it done?')
    expect(told).not.toContain(text)
  })

  it('moves a long message whole, and never one the card shows only the start of', async () => {
    const { db, gate, deps, submit } = setup()
    const message = `${'x'.repeat(20_100)} the end`
    const input = { channel_id: 'C0AAAAAAAAA', message }
    const id = submit('mcp__claude_ai_Slack__slack_send_message', input, 't-long')
    const { call } = gate.pending()[0]
    decideOutgoingCall(deps, id, 'approved', undefined, { moveTo: 'clickup' })
    expect(hookOutput(await gate.wait(id)).permissionDecisionReason).toContain(message)
    const start = message.slice(0, 20_000)
    for (const [body, editField] of [
      [start, 'message'],
      [`${start}\n[108 more characters are not shown]`, null]
    ] as const) {
      const { record } = db.addDraft({
        kind: 'message',
        target: 'C0AAAAAAAAA',
        body,
        source: 'gate',
        call: { ...call!, editField }
      })
      const decide = (choice: { moveTo?: 'clickup' }) => () =>
        decideOutgoingCall(deps, record.id, 'approved', undefined, choice)
      expect(decide({ moveTo: 'clickup' })).toThrow('only the start')
      expect(decide({})).toThrow('only the start')
      expect(db.getDraft(record.id)?.status).toBe('pending')
    }
  })

  it('holds a message back and tells the agent what the owner wants changed', async () => {
    const { gate, deps, submit } = setup()
    const id = submit(
      'mcp__claude_ai_Slack__slack_send_message',
      { channel_id: 'C0AAAAAAAAA', message: text },
      't1'
    )
    decideOutgoingCall(deps, id, 'rejected', undefined, { note: 'Make it shorter' })
    const told = hookOutput(await gate.wait(id))
    expect(told.permissionDecision).toBe('deny')
    expect(told.permissionDecisionReason).toContain('Make it shorter')
    expect(told.permissionDecisionReason).toContain('has not sent this yet')
  })

  it('refuses a move the card did not offer', () => {
    const { deps, submit } = setup()
    const id = submit(
      'mcp__claude_ai_Slack__slack_send_message',
      { channel_id: 'C0AAAAAAAAA', message: text },
      't1'
    )
    expect(() => decideOutgoingCall(deps, id, 'approved', undefined, { moveTo: 'slack' })).toThrow(
      /cannot be moved/
    )
  })

  // Custom build (router v2 T1): «Work: X» on the card.
  const OWN = 'aaaaaaaa-0000-4000-8000-000000000000'
  const OTHER = 'bbbbbbbb-0000-4000-8000-000000000000'
  const workDeps = (deps: ReturnType<typeof setup>['deps']) => ({
    ...deps,
    workPlan: () => ({
      current: OWN,
      suggested: false,
      choices: [
        { id: OWN, title: 'W · export', why: 'this chat’s work' },
        { id: OTHER, title: 'LEAD · Refunds', why: 'an open Lead' }
      ]
    })
  })

  it('offers the works, and binds the one the owner picked', async () => {
    const { db, gate, deps, submit } = setup()
    const id = submit(
      'mcp__claude_ai_Slack__slack_send_message',
      { channel_id: 'C0AAAAAAAAA', message: text },
      't-work'
    )
    const withWork = workDeps(deps)
    const options = outgoingApprovalOptions(gate.pending()[0], deps.context(), withWork)
    expect(options.work?.current).toBe(OWN)
    expect(options.work?.choices.map((choice) => choice.id)).toEqual([OWN, OTHER])
    decideOutgoingCall(withWork, id, 'approved', undefined, { workId: OTHER })
    expect(hookOutput(await gate.wait(id)).updatedInput).toBeUndefined()
    expect(db.listDecisions()[0]?.sentContext).toMatchObject({ workId: OTHER })
  })

  it('binds the card’s own work when the owner did not pick, and refuses a work it did not offer', () => {
    const { db, deps, submit } = setup()
    const withWork = workDeps(deps)
    const kept = submit(
      'mcp__claude_ai_Slack__slack_send_message',
      { channel_id: 'C0AAAAAAAAA', message: text },
      't-own'
    )
    decideOutgoingCall(withWork, kept, 'approved', undefined, {})
    expect(db.listDecisions()[0]?.sentContext).toMatchObject({ workId: OWN })
    const odd = submit(
      'mcp__claude_ai_Slack__slack_send_message',
      { channel_id: 'C0AAAAAAAAA', message: `${text} 2` },
      't-odd'
    )
    expect(() =>
      decideOutgoingCall(withWork, odd, 'approved', undefined, { workId: 'cccccccc-0000' })
    ).toThrow(/cannot be bound/)
  })
})

describe('a message moved to the other service always gets a card', () => {
  const SLACK = 'mcp__claude_ai_Slack__slack_send_message'
  const COMMENT = 'mcp__claude_ai_ClickUp__clickup_create_comment'
  const slack = { channel_id: 'D0AAAAAAAAA', message: text }
  const comment = { entity_id: 'DEV-18114', comment_text: `[@Ann](#user_mention#81344), ${text}` }
  type Chat = { agentSessionId: string | null; sessionId: string }
  const ORCA_CHAT: Chat = { agentSessionId: 'chat-1', sessionId: 's1' }
  const TERMINAL: Chat = { agentSessionId: null, sessionId: 's-terminal' }

  function openGate(holdMessages: () => boolean) {
    const db = new PulseDb(':memory:')
    open.push(db)
    let calls = 0
    // Why a function: a second gate on the same database is Orca+ after a restart.
    const start = () => {
      const gate = new OutgoingApprovalGate({
        db: () => db,
        holdMs: 10,
        standingRule: standingRuleLookup(() => db),
        autoApprove: autoApproveBySettings(
          () => ({ orcaPlusAutoApprove: { holdMessages: holdMessages() } }),
          (call) => db.chatMovedMessage(call)
        )
      })
      const send = (toolName: string, toolInput: Record<string, unknown>, chat = ORCA_CHAT) =>
        gate.submit({
          hook: {
            session_id: chat.sessionId,
            cwd: '/p/acme-agents',
            hook_event_name: 'PreToolUse',
            tool_name: toolName,
            tool_input: toolInput,
            tool_use_id: `call-${(calls += 1)}`
          },
          agent: 'claude',
          paneKey: null,
          agentSessionId: chat.agentSessionId
        })
      const move = (toolName: string, input: Record<string, unknown>, chat = ORCA_CHAT) => {
        const held = send(toolName, input, chat)
        if (held.state !== 'pending') {
          throw new Error(`expected a card, got ${held.state}`)
        }
        const deps = {
          gate,
          context: () => ({ task }),
          workspaceOf: () => null,
          decisions: () => [],
          waitings: () => []
        }
        const moveTo = toolName === SLACK ? 'clickup' : 'slack'
        decideOutgoingCall(deps, held.id, 'approved', undefined, { moveTo })
      }
      return { gate, send, move }
    }
    return { db, start }
  }

  const alwaysForTask = {
    service: 'ClickUp',
    operation: 'create comment',
    target: 'DEV-18114',
    draftId: 'd0'
  }

  it.each([ORCA_CHAT, TERMINAL])('«Always for this» does not send it (%o)', (chat) => {
    const { db, start } = openGate(() => true)
    db.outgoingRules.add(alwaysForTask)
    const { gate, send, move } = start()
    move(SLACK, slack, chat)
    send(COMMENT, comment, chat)
    expect(gate.pendingCards()).toHaveLength(1)
    const restarted = start()
    // Why: an Orca chat keeps its id when Claude resumes it under a new session.
    const resumed = chat.agentSessionId ? { ...chat, sessionId: 's-resumed' } : chat
    restarted.send(COMMENT, comment, resumed)
    expect(restarted.gate.pendingCards()).toHaveLength(2)
  })

  it('switched-off message cards do not send it, in either direction', () => {
    for (const [from, input, to, moved] of [
      [SLACK, slack, COMMENT, comment],
      [COMMENT, comment, SLACK, slack]
    ] as const) {
      let hold = true
      const { start } = openGate(() => hold)
      const { send, move } = start()
      move(from, input)
      hold = false
      expect(send(to, moved).state).toBe('pending')
      expect(send('Bash', { command: 'gh pr merge 1' }).state).toBe('pass')
    }
  })

  const CURL = 'curl -X POST https://api.clickup.com/api/v2/task/DEV-18114/comment'
  const untagged: [string, Record<string, unknown>][] = [
    [COMMENT, { entity_id: 'DEV-18114', comment_text: text }],
    ['mcp__clickup__clickup_create_task_comment', { task_id: 'DEV-18114', comment_text: text }],
    [
      'mcp__gateway__call',
      { server: 'clickup', tool: 'clickup_create_comment', arguments: { comment_text: text } }
    ],
    ['Bash', { command: `${CURL} -d '{"comment_text":"-dev Is it done?"}'` }],
    ['Bash', { command: `git push --force origin feature && ${CURL} -d @comment.json` }]
  ]

  it.each(untagged)('a comment that tags nobody waits on a card too (%s %o)', (tool, input) => {
    let hold = true
    const { start } = openGate(() => hold)
    const { gate, send, move } = start()
    expect(send(tool, input).state).toBe('pass')
    move(SLACK, slack)
    expect(send(tool, input).state).toBe('pending')
    hold = false
    expect(send(tool, input).state).toBe('pending')
    expect(gate.pendingCards()).toHaveLength(2)
    expect(send(tool, input, { agentSessionId: 'chat-2', sessionId: 's2' }).state).toBe('pass')
  })

  it('shows that comment whole on its card, and what only reads or resolves still passes', () => {
    const { start } = openGate(() => true)
    const { gate, send, move } = start()
    move(SLACK, slack)
    send(...untagged[0])
    expect(gate.pendingCards()[0]).toMatchObject({
      kind: 'clickup-comment',
      target: 'DEV-18114',
      body: text,
      call: { editField: 'comment_text', toolInput: untagged[0][1] }
    })
    for (const [tool, input] of [
      ['mcp__clickup__clickup_get_task_comments', { task_id: 'DEV-18114' }],
      ['mcp__clickup__clickup_update_comment', { comment_id: '1', resolved: true }],
      ['Bash', { command: 'curl https://api.clickup.com/api/v2/task/DEV-18114/comment' }]
    ] as const) {
      expect(send(tool, input).state).toBe('pass')
    }
  })

  it('leaves the rule and the switch as they were in every other chat', () => {
    let hold = true
    const { db, start } = openGate(() => hold)
    db.outgoingRules.add(alwaysForTask)
    const { gate, send, move } = start()
    move(SLACK, slack)
    move(SLACK, slack, TERMINAL)
    for (const other of [
      { agentSessionId: 'chat-2', sessionId: 's2' },
      { agentSessionId: null, sessionId: 's3' }
    ]) {
      send(COMMENT, comment, other)
    }
    expect(gate.pending()).toHaveLength(2)
    expect(gate.pendingCards()).toEqual([])
    hold = false
    expect(send(COMMENT, comment, { agentSessionId: 'chat-2', sessionId: 's2' }).state).toBe('pass')
  })
})

describe('HX T2c: «Always for this» on Approve', () => {
  function withRules() {
    const env = setup()
    const saved: unknown[] = []
    const deps = {
      ...env.deps,
      context: () => ({ chatName: 'Ядро acme-agents', targetName: 'DM with Ann' }),
      saveRule: (rule: unknown) => {
        saved.push(rule)
      }
    }
    const send = (toolUseId: string) =>
      env.submit(
        'mcp__claude_ai_Slack__slack_send_message',
        { channel_id: 'D0AAAAAAAAA', message: text },
        toolUseId
      )
    return { ...env, deps, saved, send }
  }

  it('offers it with the addressee by name and keeps the rule on a plain Approve', () => {
    const { gate, deps, saved, send } = withRules()
    const id = send('a1')
    const draft = gate.pending()[0]
    expect(outgoingApprovalOptions(draft, deps.context(), deps).always).toEqual({
      targetName: 'DM with Ann'
    })
    decideOutgoingCall(deps, id, 'approved', undefined, { always: true })
    expect(saved).toEqual([
      { service: 'Slack', operation: 'send message', target: 'D0AAAAAAAAA', draftId: id }
    ])
  })

  it('does not offer it without a name for the addressee', () => {
    const { gate, deps, send } = withRules()
    send('a2')
    const draft = gate.pending()[0]
    expect(outgoingApprovalOptions(draft, {}, deps).always).toBeNull()
  })

  it('keeps no rule on Reject or Edit', () => {
    const { deps, saved, send } = withRules()
    decideOutgoingCall(deps, send('a3'), 'rejected', undefined, { always: true })
    decideOutgoingCall(deps, send('a4'), 'edited', 'Другой текст', { always: true })
    expect(saved).toEqual([])
  })

  it('keeps no rule when the owner moved a top-level message into a thread (HX T11)', () => {
    const { gate, deps, saved, send } = withRules()
    const id = send('a7')
    decideOutgoingCall(deps, id, 'approved', undefined, { always: true, threadTs: '1700.0001' })
    expect(gate.pending()).toEqual([])
    expect(saved).toEqual([])
  })

  it('neither offers nor keeps a rule for a reply in its own thread (HX T11b)', () => {
    const { gate, deps, saved, submit } = withRules()
    const id = submit(
      'mcp__claude_ai_Slack__slack_send_message',
      { channel_id: 'C0AAAAAAAAA', message: text, thread_ts: '1700.0002' },
      'a8'
    )
    const draft = gate.pending()[0]
    expect(outgoingApprovalOptions(draft, deps.context(), deps).always).toBeNull()
    expect(standingRuleApplies(deps, id)).toBe(false)
    // A stale card or a forged choice still keeps nothing: the server checks, not the card.
    decideOutgoingCall(deps, id, 'approved', undefined, { always: true })
    expect(gate.pending()).toEqual([])
    expect(saved).toEqual([])
  })

  it('keeps the rule for a top-level post to a channel (HX T11b)', () => {
    const { gate, deps, saved, submit } = withRules()
    const id = submit(
      'mcp__claude_ai_Slack__slack_send_message',
      { channel_id: 'C0AAAAAAAAA', message: text },
      'a9'
    )
    expect(outgoingApprovalOptions(gate.pending()[0], deps.context(), deps).always).not.toBeNull()
    decideOutgoingCall(deps, id, 'approved', undefined, { always: true })
    expect(saved).toEqual([
      { service: 'Slack', operation: 'send message', target: 'C0AAAAAAAAA', draftId: id }
    ])
  })

  it('approves by the rule and names the rule in the journal', () => {
    const { db, gate, deps, saved, send } = withRules()
    const id = send('a5')
    expect(standingRuleApplies(deps, id)).toBe(true)
    decideOutgoingCall(deps, id, 'approved', undefined, {}, { ruleId: 'rule-1' })
    expect(gate.pending()).toEqual([])
    expect(saved).toEqual([])
    const [decision] = db.listDecisions()
    expect(decision.sentContext).toMatchObject({ standingRuleId: 'rule-1' })
  })

  it('leaves the card when the chat’s task says the question belongs in ClickUp', () => {
    const { deps, send } = withRules()
    const id = send('a6')
    expect(standingRuleApplies({ ...deps, context: () => ({ task }) }, id)).toBe(false)
  })
})

describe('HX T2c: the rule is checked again before it approves', () => {
  it('gives the card back when the rule was removed while the call was being named', () => {
    const { db, gate, deps, submit } = setup()
    const rule = db.outgoingRules.add({
      service: 'Slack',
      operation: 'send message',
      target: 'D0AAAAAAAAA',
      draftId: null
    })
    const id = submit(
      'mcp__claude_ai_Slack__slack_send_message',
      { channel_id: 'D0AAAAAAAAA', message: text },
      'x1'
    )
    db.outgoingRules.remove(rule.id)
    const decide = vi.fn()
    const ctx = { ...deps, context: () => ({}) }
    approveByStandingRule({ db: () => db, decideDeps: ctx, gate, decide }, id, rule)
    expect(decide).not.toHaveBeenCalled()
    expect(gate.pendingCards().map((draft) => draft.id)).toEqual([id])
  })
})

describe('HX T2c: «Always» for a ClickUp comment is by task id', () => {
  it('offers it with the task id, and the name when it is the chat’s task; saves the id', () => {
    const { gate, deps, submit } = setup()
    const saved: unknown[] = []
    const id = submit(
      'mcp__clickup__clickup_create_comment',
      { task_id: 'DEV-18114', comment_text: '[@Ann](#user_mention#42) глянь, пожалуйста' },
      'c1'
    )
    const draft = gate.pending()[0]
    expect(draft.kind).toBe('clickup-comment')
    expect(outgoingApprovalOptions(draft, { task }, deps).always).toEqual({
      targetName: 'task DEV-18114 · Эталоны'
    })
    expect(outgoingApprovalOptions(draft, {}, deps).always).toEqual({
      targetName: 'task DEV-18114'
    })
    decideOutgoingCall(
      { ...deps, saveRule: (rule) => saved.push(rule) },
      id,
      'approved',
      undefined,
      { always: true }
    )
    expect(saved).toEqual([
      { service: 'clickup', operation: 'create comment', target: 'DEV-18114', draftId: id }
    ])
  })
})
