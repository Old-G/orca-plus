import { describe, expect, it } from 'vitest'
import type { PulseDecision, PulseDraft, PulseWaiting } from '../pulse-types'
import { outgoingSentContext } from './outgoing-sent-context'
import {
  outgoingAddressee,
  outgoingMove,
  outgoingMovedText,
  outgoingThreadChoices
} from './outgoing-venue'

const DAY = 24 * 60 * 60_000
const task = { id: 'DEV-18114', url: 'https://app.clickup.com/t/9/DEV-18114', name: 'Эталоны' }

function draft(
  service: string,
  operation: string,
  target: string,
  toolInput: Record<string, unknown> = {}
): PulseDraft {
  return {
    id: 'd1',
    kind: 'message',
    target,
    title: `${service} · ${operation}`,
    body: 'Петя, эталоны готовы?',
    project: null,
    personId: null,
    source: 'gate',
    sourceRef: null,
    fingerprint: null,
    status: 'pending',
    createdAt: 1,
    updatedAt: 1,
    call: {
      agent: 'claude',
      toolName: 'x',
      toolInput,
      toolUseId: null,
      sessionId: null,
      cwd: '/p/acme-agents',
      paneKey: null,
      agentSessionId: 'chat-1',
      service,
      operation,
      editField: 'message'
    }
  }
}

function sentDecision(threadTs: string, at: number, chat = 'chat-1'): PulseDecision {
  const held = draft('Slack', 'send message', 'C0AAAAAAAAA', { thread_ts: threadTs })
  if (held.call) {
    held.call.agentSessionId = chat
  }
  return {
    id: `dec-${threadTs}`,
    kind: 'approval',
    title: 'Slack · send message',
    body: 'Петя, по T3-D1 эталоны на подтверждение',
    outcome: 'approved',
    project: null,
    personId: null,
    draftId: held.id,
    source: 'owner',
    decidedAt: at,
    mirroredPath: null,
    sentContext: outgoingSentContext(held)
  }
}

function waiting(sourceRef: string, createdAt: number): PulseWaiting {
  return {
    id: 'w1',
    direction: 'on-them',
    personId: null,
    project: null,
    title: 'Ждём эталоны от Пети',
    detail: null,
    source: 'slack',
    sourceRef,
    status: 'open',
    dueAt: null,
    resolution: null,
    createdAt,
    resolvedAt: null,
    agentSessionId: 'chat-1',
    paneKey: null,
    worktreeId: null,
    reply: null,
    replyAuthor: null,
    replyTs: null,
    repliedAt: null,
    replyDeliveredAt: null
  }
}

describe('outgoing venue', () => {
  it('offers a task for a Slack message and Slack for a task comment', () => {
    expect(outgoingMove(draft('Slack', 'send message', 'C0AAAAAAAAA'), task)).toEqual({
      to: 'clickup',
      task
    })
    expect(outgoingMove(draft('Slack', 'send message', 'C0AAAAAAAAA'), null)).toBeNull()
    expect(outgoingMove(draft('ClickUp', 'create comment', 'DEV-1'), null)).toEqual({
      to: 'slack',
      task: null
    })
    // An edit of a comment that is already there has nowhere to move.
    expect(outgoingMove(draft('ClickUp', 'update comment', '1'), task)).toBeNull()
    expect(outgoingMove(draft('git', 'force or delete push', 'origin'), task)).toBeNull()
  })

  const ann = { name: 'Ann [QA]', slackUserId: 'U0ANNLEE1', clickupUserId: '81344' }
  const people = [ann, { name: 'Bob', slackUserId: 'U0BOBBOB1', clickupUserId: null }]
  const slackDmPeer = (channel: string) => (channel === 'D0ANNLEE1' ? 'U0ANNLEE1' : null)

  it('knows whom a moved message is for only by exactly one known person', () => {
    const whom = (service: string, target: string, text = 'Ready?') =>
      outgoingAddressee(
        draft(service, service === 'Slack' ? 'send message' : 'create comment', target),
        text,
        { people, slackDmPeer }
      )
    expect(whom('Slack', 'U0ANNLEE1')).toEqual(ann)
    expect(whom('Slack', 'D0ANNLEE1', '<@U0BOBBOB1> is away')).toEqual(ann)
    expect(whom('Slack', 'D0STRANGE1', '<@U0ANNLEE1> ready?')).toBeNull()
    expect(whom('Slack', 'U0ANNLEE1, U0BOBBOB1')).toBeNull()
    expect(whom('Slack', 'U0BOBBOB1')).toBeNull()
    expect(whom('ClickUp', 'DEV-1', '[@Ann](#user_mention#81344)?')).toEqual(ann)
    expect(whom('ClickUp', 'DEV-1', '[@QA](#user_group_mention#81344)?')).toBeNull()
    expect(
      whom('ClickUp', 'DEV-1', '[@Ann](#user_mention#81344) [@Bob](#user_mention#9)')
    ).toBeNull()
  })

  it('knows nobody when the held call reaches more people than it mentions', () => {
    const toTask = '[@Ann](#user_mention#81344) ready?'
    const toSlack = '<@U0ANNLEE1> ready?'
    const whom = (service: string, target: string, text: string, input = {}) =>
      outgoingAddressee(
        draft(service, service === 'Slack' ? 'send message' : 'create comment', target, input),
        text,
        { people, slackDmPeer }
      )
    expect(whom('ClickUp', 'DEV-1', toTask, { entity_id: 'DEV-1', entity_type: 'task' })).toEqual(
      ann
    )
    for (const input of [{ assignee: 9 }, { notify_all: true }, { reply_to_id: '7' }]) {
      expect(whom('ClickUp', 'DEV-1', toTask, input)).toBeNull()
    }
    const channel = 'C0AAAAAAAAA'
    expect(whom('Slack', channel, toSlack, { channel_id: channel })).toEqual(ann)
    expect(whom('Slack', channel, toSlack, { thread_ts: '1.1' })).toBeNull()
    expect(whom('Slack', channel, `<!here> ${toSlack}`)).toBeNull()
    expect(whom('Slack', 'U0ANNLEE1', 'Ready?', { thread_ts: '1.1' })).toEqual(ann)
  })

  it('takes a mention inside code for no mention at all, and rewrites none there', () => {
    const whom = (service: string, target: string, text: string) =>
      outgoingAddressee(
        draft(service, service === 'Slack' ? 'send message' : 'create comment', target),
        text,
        { people, slackDmPeer }
      )
    for (const text of ['see `<@U0ANNLEE1>`', 'see:\n    <@U0ANNLEE1>', 'see \\<@U0ANNLEE1>']) {
      expect(whom('Slack', 'C0AAAAAAAAA', text)).toBeNull()
      expect(whom('Slack', 'U0ANNLEE1', text)).toBeNull()
    }
    expect(whom('ClickUp', 'DEV-1', '`[@Ann](#user_mention#81344)`')).toBeNull()
    expect(whom('Slack', 'U0ANNLEE1', 'run `make`')).toEqual(ann)
  })

  it('writes the moved text itself: one mention or one task link, the words untouched', () => {
    const toTask = { to: 'clickup' as const, task }
    const toSlack = { to: 'slack' as const, task }
    expect(outgoingMovedText(toTask, 'Ready?', ann)).toBe('[@Ann QA](#user_mention#81344) Ready?')
    expect(outgoingMovedText(toTask, '[@Bob](#user_mention#9) ready?', ann)).toBeNull()
    expect(outgoingMovedText(toSlack, '[@Ann](#user_mention#81344), ready?', ann)).toBe(
      `Ann, ready?\n${task.url}`
    )
    expect(outgoingMovedText(toSlack, `Ready? ${task.url}`, ann)).toBe(`Ready? ${task.url}`)
  })

  it("lists this chat's recent threads in the channel for a new top-level message", () => {
    const now = 10 * DAY
    const choices = outgoingThreadChoices(
      draft('Slack', 'send message', 'C0AAAAAAAAA'),
      [
        sentDecision('100.1', now - DAY),
        sentDecision('200.2', now - 9 * DAY),
        sentDecision('300.3', now - DAY, 'chat-2')
      ],
      [waiting('slack:C0AAAAAAAAA:1792156555.418929', now - 1000)],
      now
    )
    expect(choices.map((choice) => choice.ts)).toEqual(['1792156555.418929', '100.1'])
    expect(
      outgoingThreadChoices(
        draft('Slack', 'send message', 'C0AAAAAAAAA', { thread_ts: '1.1' }),
        [sentDecision('100.1', now)],
        [],
        now
      )
    ).toEqual([])
  })
})
