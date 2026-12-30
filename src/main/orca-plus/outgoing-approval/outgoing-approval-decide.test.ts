import { afterEach, describe, expect, it, vi } from 'vitest'
import { approveByStandingRule } from './outgoing-standing-rule-flow'
import { PulseDb } from '../pulse/pulse-db'
import { OutgoingApprovalGate, type GateReply } from './outgoing-approval-gate'
import {
  decideOutgoingCall,
  outgoingApprovalOptions,
  standingRuleApplies
} from './outgoing-approval-decide'
import { MovedApprovals } from './outgoing-moved-approvals'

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
  const moved = new MovedApprovals()
  const deps = {
    gate,
    context: () => ({ chatName: 'Ядро acme-agents', task }),
    workspaceOf: () => 'wt-1',
    moved,
    decisions: (limit: number) => db.listDecisions({ kind: 'approval', limit }),
    waitings: () => db.listWaitings(),
    people: () => db.listPeople(),
    slackDmPeer: (channel: string) => db.slackDmPeerId(channel)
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
  return { db, gate, moved, deps, submit }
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

  const SLACK_SEND = 'mcp__claude_ai_Slack__slack_send_message'
  const COMMENT = 'mcp__claude_ai_ClickUp__clickup_create_comment'

  /** A held call moved by the owner: what the agent is told, and whether its next call needs no card. */
  async function moveCall(
    from: { tool: string; input: Record<string, unknown> },
    to: 'clickup' | 'slack',
    edited?: string
  ) {
    const { db, gate, moved, deps, submit } = setup()
    db.upsertPerson({ name: 'Ann Lee', slackUserId: 'U0ANNLEE1', clickupUserId: '81344' })
    db.upsertPerson({ name: 'Bob', slackUserId: 'U0BOBBOB1', clickupUserId: '999' })
    const id = submit(from.tool, from.input, 't1')
    decideOutgoingCall(deps, id, edited === undefined ? 'approved' : 'edited', edited, {
      moveTo: to
    })
    const told = String(hookOutput(await gate.wait(id)).permissionDecisionReason)
    const passes = (tool: string, input: Record<string, unknown>): boolean => {
      const next = submit(tool, input, `t-${Math.random()}`)
      const held = gate.pending().find((draft) => draft.id === next)
      return Boolean(held && moved.take(held))
    }
    return { told, passes }
  }
  const pay =
    'The total is 100 dollars, do not send it before Friday, please confirm the note today'
  const toTask = (body: string, input: Record<string, unknown> = {}) => ({
    entity_id: 'DEV-18114',
    comment_text: body,
    ...input
  })
  const annAsked = `[@Ann Lee](#user_mention#81344) ${pay}`

  it('moves a Slack message to the task, and lets that very comment through once', async () => {
    const from = { tool: SLACK_SEND, input: { channel_id: 'U0ANNLEE1', message: pay } }
    const { told, passes } = await moveCall(from, 'clickup')
    expect(told).toContain('entity_id DEV-18114')
    expect(told).toContain(`"""\n${annAsked}\n"""`)
    expect(passes(COMMENT, toTask(annAsked, { entity_type: 'task' }))).toBe(true)
    expect(passes(COMMENT, toTask(annAsked))).toBe(false)
  })

  it('cards a moved comment that mentions anyone but the chosen person', async () => {
    const from = { tool: SLACK_SEND, input: { channel_id: 'U0ANNLEE1', message: pay } }
    const { passes } = await moveCall(from, 'clickup')
    expect(passes(COMMENT, toTask(`[@Bob](#user_mention#999) ${pay}`))).toBe(false)
    expect(passes(COMMENT, toTask(`${annAsked} [@Bob](#user_mention#999)`))).toBe(false)
    expect(passes(COMMENT, toTask(annAsked, { notify_all: true }))).toBe(false)
    expect(passes(COMMENT, toTask(annAsked, { assignee: '999' }))).toBe(false)
    expect(passes(COMMENT, toTask(annAsked, { entity_type: 'list' }))).toBe(false)
    expect(passes(COMMENT, toTask(annAsked, { entity_id: 'DEV-2' }))).toBe(false)
  })

  it('cards a moved text with any word changed, dropped or moved', async () => {
    const from = { tool: SLACK_SEND, input: { channel_id: 'U0ANNLEE1', message: pay } }
    const { passes } = await moveCall(from, 'clickup')
    for (const [was, now] of [
      ['100', '900'],
      ['do not send', 'do send'],
      ['before Friday, please confirm', 'please confirm before Friday,'],
      ['100 dollars', '-100 dollars'],
      ['today', 'today. Thanks']
    ]) {
      expect(passes(COMMENT, toTask(annAsked.replace(was, now)))).toBe(false)
    }
  })

  it('moves a comment to the DM of the one person it mentions, and to no other DM', async () => {
    const from = {
      tool: COMMENT,
      input: { entity_id: 'DEV-18114', comment_text: `[@Ann](#user_mention#81344), ${pay}` }
    }
    const { told, passes } = await moveCall(from, 'slack')
    const message = `Ann, ${pay}\n${task.url}`
    expect(told).toContain(message)
    expect(told).toContain('U0ANNLEE1')
    expect(passes(SLACK_SEND, { channel_id: 'U0BOBBOB1', message })).toBe(false)
    expect(passes(SLACK_SEND, { channel_id: 'D0BOBBOB1', message })).toBe(false)
    expect(passes(SLACK_SEND, { channel_id: 'U0ANNLEE1', message, thread_ts: '1.1' })).toBe(false)
    expect(passes(SLACK_SEND, { channel_id: 'U0ANNLEE1', message })).toBe(true)
  })

  it('gives the next message its own card when the move names no single person', async () => {
    const channel = { channel_id: 'C0AAAAAAAAA' }
    for (const input of [
      { ...channel, message: pay },
      { ...channel, message: `<@U0ANNLEE1> <@U0BOBBOB1> ${pay}` },
      { channel_id: 'U0STRANGER', message: pay },
      { channel_id: 'D0UNKNOWN1', message: pay }
    ]) {
      const { told, passes } = await moveCall({ tool: SLACK_SEND, input }, 'clickup')
      expect(told).toContain('its own Approve card')
      expect(passes(COMMENT, toTask(`[@Ann Lee](#user_mention#81344) ${input.message}`))).toBe(
        false
      )
    }
  })

  it('takes the person a channel message mentions as the one it was for', async () => {
    const input = { channel_id: 'C0AAAAAAAAA', message: `Hi <@U0ANNLEE1>, ${pay}` }
    const { passes } = await moveCall({ tool: SLACK_SEND, input }, 'clickup')
    expect(passes(COMMENT, toTask(`Hi [@Ann Lee](#user_mention#81344), ${pay}`))).toBe(true)
  })

  it('moves the edited text, and refuses a move of an erased one', async () => {
    const from = { tool: SLACK_SEND, input: { channel_id: 'U0ANNLEE1', message: pay } }
    const { passes } = await moveCall(from, 'clickup', 'Is it done?')
    expect(passes(COMMENT, toTask(annAsked))).toBe(false)
    expect(passes(COMMENT, toTask('[@Ann Lee](#user_mention#81344) Is it done?'))).toBe(true)

    const { db, gate, moved, deps, submit } = setup()
    const id = submit(SLACK_SEND, from.input, 't-erased')
    const add = vi.spyOn(moved, 'add')
    for (const erased of ['', ' \n', undefined]) {
      expect(() => decideOutgoingCall(deps, id, 'edited', erased, { moveTo: 'clickup' })).toThrow(
        'no text'
      )
    }
    expect(add).not.toHaveBeenCalled()
    expect(gate.pending().map((held) => held.id)).toEqual([id])
    expect(db.listDecisions()).toEqual([])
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
