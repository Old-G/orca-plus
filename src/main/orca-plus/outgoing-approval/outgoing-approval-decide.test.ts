import { afterEach, describe, expect, it } from 'vitest'
import { PulseDb } from '../pulse/pulse-db'
import { OutgoingApprovalGate, type GateReply } from './outgoing-approval-gate'
import { decideOutgoingCall, outgoingApprovalOptions } from './outgoing-approval-decide'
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
  return { db, gate, moved, deps, submit }
}

function hookOutput(reply: GateReply) {
  if (reply.state !== 'final') {
    throw new Error(`expected final, got ${reply.state}`)
  }
  return reply.output.hookSpecificOutput
}

describe('decideOutgoingCall', () => {
  it('keeps the HQ project of the sending chat on the decision and on its ledger message', () => {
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

  it('offers the footer and the task, and sends the footer with Approve', async () => {
    const { db, gate, deps, submit } = setup()
    const id = submit(
      'mcp__claude_ai_Slack__slack_send_message',
      { channel_id: 'C0AAAAAAAAA', message: text },
      't1'
    )
    const draft = gate.pending()[0]
    const options = outgoingApprovalOptions(draft, deps.context(), deps)
    expect(options.footer).toBe(
      `↳ via Claude · [DEV-18114](${task.url}) · acme-agents · «Ядро acme-agents» · ref ${id.replace(/-/g, '').slice(0, 6)}`
    )
    expect(options.move).toEqual({ to: 'clickup', task })
    decideOutgoingCall(deps, id, 'approved', undefined, {})
    const sent = hookOutput(await gate.wait(id)).updatedInput
    expect(sent).toMatchObject({ message: `${text}\n\n_${options.footer}_` })
    expect(db.listDecisions()[0]?.sentContext).toMatchObject({
      taskId: 'DEV-18114',
      footer: options.footer,
      movedTo: null
    })
  })

  it('moves a Slack message to the task, and lets the agent comment through once', async () => {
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
    expect(db.listDecisions()[0]?.sentContext?.movedTo).toBe('clickup')

    const commentId = submit(
      'mcp__claude_ai_ClickUp__clickup_create_comment',
      { entity_id: 'DEV-18114', comment_text: `[@Петя](#user_mention#81344), ${text}` },
      't2'
    )
    const comment = gate.pending().find((held) => held.id === commentId)
    expect(comment && deps.moved.take(comment)).toEqual({ footer: true })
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
    }),
    workLeadName: (work: string) => (work === OTHER ? 'LEAD · Refunds' : null)
  })

  it('offers the works with the footer each would carry, and binds the one the owner picked', async () => {
    const { db, gate, deps, submit } = setup()
    const id = submit(
      'mcp__claude_ai_Slack__slack_send_message',
      { channel_id: 'C0AAAAAAAAA', message: text },
      't-work'
    )
    const withWork = workDeps(deps)
    const options = outgoingApprovalOptions(gate.pending()[0], deps.context(), withWork)
    expect(options.work?.current).toBe(OWN)
    expect(options.footer).toMatch(/ · w aaaaaaaa$/)
    // Why the work's own chat in the chain: the reader sees whose work it is.
    expect(options.work?.choices[1].footer).toMatch(
      /› LEAD · Refunds › «LEAD · Refunds» · .* · w bbbbbbbb$/
    )
    decideOutgoingCall(withWork, id, 'approved', undefined, { workId: OTHER })
    const sent = hookOutput(await gate.wait(id)).updatedInput
    expect(String((sent as { message: string }).message)).toMatch(/ · w bbbbbbbb_$/)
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
