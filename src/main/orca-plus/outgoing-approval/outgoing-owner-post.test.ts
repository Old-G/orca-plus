import { afterEach, describe, expect, it, vi } from 'vitest'
import { routeHqIntake } from '../../hq-today/hq-router'
import { PulseDb } from '../pulse/pulse-db'
import { OutgoingApprovalGate, type GateReply } from './outgoing-approval-gate'
import { decideOutgoingCall, type OutgoingDecideDeps } from './outgoing-approval-decide'
import { MovedApprovals } from './outgoing-moved-approvals'
import { postApprovedAsOwner } from './outgoing-owner-post'
import { recordOutgoingSent } from './outgoing-sent-recorder'
import type { slackOwnerSend } from '../../slack/slack-owner-actions'

const open: PulseDb[] = []
afterEach(() => {
  for (const db of open.splice(0)) {
    db.close()
  }
})

const SEND = 'mcp__claude_ai_Slack__slack_send_message'
const WORK = 'aaaaaaaa-0000-4000-8000-000000000000'
const text = 'Ann, the **export** is ready — check the totals?'
const POSTED = {
  channel: 'D0ANN00002',
  ts: '1792614868.867139',
  link: 'https://acme.slack.com/archives/D0ANN00002/p1792614868867139'
}

type Send = typeof slackOwnerSend

function setup(send: Send) {
  const db = new PulseDb(':memory:')
  open.push(db)
  const gate = new OutgoingApprovalGate({ db: () => db, holdMs: 10 })
  const log = vi.fn()
  const deps: OutgoingDecideDeps = {
    gate,
    context: () => ({ chatName: 'W · export' }),
    workspaceOf: () => 'wt-1',
    moved: new MovedApprovals(),
    decisions: (limit) => db.listDecisions({ kind: 'approval', limit }),
    waitings: () => db.listWaitings(),
    workPlan: () => ({
      current: WORK,
      suggested: false,
      choices: [{ id: WORK, title: 'W · export', why: 'this chat’s work' }]
    }),
    ownerPost: (decided, release) =>
      postApprovedAsOwner(decided, release, {
        send,
        log,
        record: async (report) => {
          await recordOutgoingSent(
            {
              db: () => db,
              repoOfCwd: async () => null,
              projectOf: async () => 'app',
              now: () => 1_792_000_000_000
            },
            report
          )
        }
      })
  }
  const submit = (toolInput: Record<string, unknown>, toolUseId = 't1', toolName = SEND) => {
    const reply = gate.submit({
      hook: {
        session_id: 's1',
        cwd: '/Users/me/acme/app',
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
  return { db, gate, deps, submit, log }
}

function hookOutput(reply: GateReply) {
  if (reply.state !== 'final') {
    throw new Error(`expected final, got ${reply.state}`)
  }
  return reply.output.hookSpecificOutput
}

describe('Approve posts the agent’s Slack message as the owner', () => {
  it('an approved message goes out as the plain text, and the agent hears the result instead', async () => {
    const send = vi.fn<Send>(async () => ({ result: 'done', posted: POSTED }))
    const { db, gate, deps, submit, log } = setup(send)
    const id = submit({ channel_id: 'U0ANN00001', message: text })
    decideOutgoingCall(deps, id, 'approved', undefined, {})
    const told = hookOutput(await gate.wait(id))

    const [plan] = send.mock.calls[0]
    expect(plan).toMatchObject({ channel: 'U0ANN00001', threadTs: null, text })
    expect(plan.blocks).toEqual([{ type: 'markdown', text }])
    // The ref stays in Orca+'s history.
    expect(db.listDecisions()[0]?.sentContext?.ref).toMatch(/^[0-9a-z]{6}$/)
    // Why deny: the message is out; the agent's own call must not send it a second time.
    expect(told.permissionDecision).toBe('deny')
    expect(told.permissionDecisionReason).toContain('do not send the message again')
    expect(told.permissionDecisionReason).toContain(
      '{"message_link":"https://acme.slack.com/archives/D0ANN00002/p1792614868867139","message_context":{"message_ts":"1792614868.867139","channel_id":"D0ANN00002"}}'
    )
    expect(told.permissionDecisionReason).toContain(
      `--source-ref "https://slack.com/archives/D0ANN00002/p<the reply's ts from the tool result, digits only>?thread_ts=1792614868.867139"`
    )
    expect(db.getDraft(id)?.status).toBe('sent')
    expect(log).toHaveBeenCalledWith('post', 'done', {
      channel: 'D0ANN00002',
      ts: '1792614868.867139',
      id
    })

    // The ledger and the router know it as the agent's finished send.
    expect(db.listLedgerConversations()).toMatchObject([
      { key: 'slack:D0ANN00002:1792614868.867139', sessionId: 'chat-1', project: 'app' }
    ])
    expect(
      db.router.binding({
        channel: 'D0ANN00002',
        threadTs: '1792614868.867139',
        linked: null,
        at: 1_792_614_900_000
      })
    ).toMatchObject({ task: WORK, source: 'approve' })
    // A second ask of the same hook (a reconnect) hears the same: sent, not allowed.
    expect(hookOutput(await gate.wait(id)).permissionDecision).toBe('deny')
  })

  it('posts the owner’s edit into the thread he picked', async () => {
    const send = vi.fn<Send>(async () => ({
      result: 'done',
      posted: { channel: 'C0ACME0001', ts: '1792707691.438009', link: null }
    }))
    const { gate, deps, submit } = setup(send)
    const id = submit({ channel_id: 'C0ACME0001', message: text })
    decideOutgoingCall(deps, id, 'edited', 'Ann, ready.', { threadTs: '1792591322.829169' })
    const told = hookOutput(await gate.wait(id))
    expect(send.mock.calls[0][0]).toMatchObject({
      channel: 'C0ACME0001',
      threadTs: '1792591322.829169',
      text: 'Ann, ready.'
    })
    expect(told.permissionDecisionReason).toContain(
      `--source-ref "https://slack.com/archives/C0ACME0001/p<the reply's ts from the tool result, digits only>?thread_ts=1792591322.829169"`
    )
  })

  it('holds the agent while the post is under way', async () => {
    let finish: (value: Awaited<ReturnType<Send>>) => void = () => {}
    const send = vi.fn<Send>(() => new Promise((resolve) => (finish = resolve)))
    const { gate, deps, submit } = setup(send)
    const id = submit({ channel_id: 'C0ACME0001', message: text })
    decideOutgoingCall(deps, id, 'approved', undefined, {})
    expect(await gate.wait(id)).toEqual({ state: 'pending', id })
    finish({ result: 'done', posted: { ...POSTED, channel: 'C0ACME0001' } })
    expect(hookOutput(await gate.wait(id)).permissionDecision).toBe('deny')
  })

  it.each(['no-token', 'missing-scope', 'failed'] as const)(
    'lets the agent’s own call send the plain text when Slack answers %s',
    async (result) => {
      const send = vi.fn<Send>(async () => ({ result, posted: null }))
      const { db, gate, deps, submit } = setup(send)
      const id = submit({ channel_id: 'C0ACME0001', message: text })
      decideOutgoingCall(deps, id, 'approved', undefined, {})
      const told = hookOutput(await gate.wait(id))
      expect(send).toHaveBeenCalledTimes(1)
      expect(told.permissionDecision).toBe('allow')
      expect(told.updatedInput).toBeUndefined()
      expect(db.listLedgerConversations()).toEqual([])
    }
  )

  it('tells the agent to check the channel, not to send again, when Slack never answered', async () => {
    const send = vi.fn<Send>(async () => ({ result: 'unsure', posted: null }))
    const { db, gate, deps, submit } = setup(send)
    const id = submit({ channel_id: 'C0ACME0001', message: text })
    decideOutgoingCall(deps, id, 'approved', undefined, {})
    const told = hookOutput(await gate.wait(id))
    expect(send).toHaveBeenCalledTimes(1)
    expect(told.permissionDecision).toBe('deny')
    expect(told.permissionDecisionReason).toMatch(/^Not confirmed\..*Read the channel/)
    expect(db.listLedgerConversations()).toEqual([])
  })

  it('lets the agent send a scheduled message, an unknown input, a moved or a rejected call', async () => {
    const send = vi.fn<Send>(async () => ({ result: 'done', posted: POSTED }))
    const { gate, deps, submit } = setup(send)
    const scheduled = submit(
      { channel_id: 'C0ACME0001', message: text, post_at: 1792800000 },
      't-schedule',
      'mcp__claude_ai_Slack__slack_schedule_message'
    )
    decideOutgoingCall(deps, scheduled, 'approved', undefined, {})
    expect(hookOutput(await gate.wait(scheduled)).permissionDecision).toBe('allow')
    const unknown = submit({ channel_id: 'C0ACME0001', message: text, draft_id: 'x' }, 't-unknown')
    decideOutgoingCall(deps, unknown, 'approved', undefined, {})
    expect(hookOutput(await gate.wait(unknown)).permissionDecision).toBe('allow')
    const rejected = submit({ channel_id: 'C0ACME0001', message: text }, 't-rejected')
    decideOutgoingCall(deps, rejected, 'rejected', undefined, {})
    expect(hookOutput(await gate.wait(rejected)).permissionDecision).toBe('deny')
    expect(send).not.toHaveBeenCalled()
  })

  it('an answer finds its chat from the sent record without a footer', async () => {
    const { db, gate, deps, submit } = setup(async () => ({ result: 'done', posted: POSTED }))
    const id = submit({ channel_id: 'U0ANN00001', message: text })
    decideOutgoingCall(deps, id, 'approved', undefined, {})
    await gate.wait(id)
    const at = 1_792_614_900_000
    const route = await routeHqIntake(
      {
        channel: POSTED.channel,
        ts: '1792614900.000100',
        threadTs: POSTED.ts,
        author: 'Ann',
        authorSlackId: 'U0ANN00001',
        venue: 'dm',
        text: 'The totals match',
        links: [],
        files: [],
        permalink: null,
        at
      },
      {
        chats: () => [
          {
            sessionId: WORK,
            title: 'W · export',
            project: 'app',
            repoId: 'repo',
            role: 'worker',
            leadId: null,
            taskRef: null,
            lastReport: null,
            waitsOnAuthor: [],
            lastActivityAt: at - 1_000
          }
        ],
        thread: async () => [text, 'The totals match'],
        binding: (input) => db.router.binding(input),
        workTarget: (work) => db.router.workTarget(work),
        crumb: () => null,
        boundChat: () => null,
        history: () => [],
        waitsOn: () => new Map(),
        jev: null,
        fallback: async () => ({ ok: false, error: 'off' }),
        now: () => at
      }
    )
    expect(route).toMatchObject({ target: WORK, how: 'crumb' })
  })
})
