import { describe, expect, it, vi } from 'vitest'
import { indexHqSlackScout } from '../../hq-today/hq-slack-scout-index'
import type { PulseDraft } from '../../../shared/pulse-types'
import { describeOutgoingDraft, type OutgoingContextSources } from './outgoing-approval-context'

function draft(
  target: string | null,
  toolInput: Record<string, unknown>,
  service = 'Slack'
): PulseDraft {
  return {
    id: 'd1',
    kind: 'message',
    target,
    title: `${service} · send message`,
    body: 'text',
    project: null,
    personId: null,
    source: 'outgoing-gate',
    sourceRef: null,
    fingerprint: null,
    status: 'pending',
    createdAt: 1,
    updatedAt: 1,
    call: {
      agent: 'claude',
      toolName: 'mcp__claude_ai_Slack__slack_send_message',
      toolInput,
      toolUseId: null,
      sessionId: null,
      cwd: '/p/acme-hub',
      paneKey: null,
      agentSessionId: 'claude_1',
      service,
      operation: 'send message',
      editField: 'message'
    }
  }
}

const scout = indexHqSlackScout(
  JSON.stringify({
    drafts: [
      {
        id: 'D1:1.1',
        channelName: 'DM Лиза',
        author: 'Лиза',
        title: 'Прогон не переезжает',
        ask: 'Почему прогон 660 не переезжает в хаб, хотя я всё сделала по инструкции?'
      }
    ]
  }),
  JSON.stringify({
    'C9:2.2': { decision: 'answered', at: 1, author: 'Петя', title: 'Когда релиз' }
  })
)

function sources(
  names: Record<string, string> = {},
  more: Partial<OutgoingContextSources> = {}
): OutgoingContextSources {
  return {
    slackName: async (id) => names[id] ?? null,
    scout: async () => scout,
    chatName: (id) => (id === 'claude_1' ? 'Docs Hub: переезд' : null),
    lastTask: () => null,
    clickUpTask: async () => null,
    ...more
  }
}

describe('describeOutgoingDraft', () => {
  it('names a channel through Slack and the chat that sends to it', async () => {
    expect(
      await describeOutgoingDraft(draft('C0AAAAAAAAA', {}), sources({ C0AAAAAAAAA: '#acme-hub' }))
    ).toEqual({
      chatName: 'Docs Hub: переезд',
      task: null,
      targetName: '#acme-hub',
      replyingTo: null
    })
  })

  it('falls back to the scout for a DM the bot cannot see, with the message the thread answers', async () => {
    const context = await describeOutgoingDraft(draft('D1', { thread_ts: '1.1' }), sources())
    expect(context.targetName).toBe('DM Лиза')
    expect(context.replyingTo).toBe(
      'Лиза: «Почему прогон 660 не переезжает в хаб, хотя я всё сделала по инструкции?»'
    )
  })

  it('carries the whole ledger line a thread reply answers, placed where the card says', async () => {
    const line = {
      author: 'Ann',
      at: 5,
      text: 'Whole question\nin two lines',
      link: 'https://acme.example/p1'
    }
    const slackSource = vi.fn(() => line)
    const context = await describeOutgoingDraft(
      draft('C0AAAAAAAAA', { thread_ts: '1.1' }),
      sources({ C0AAAAAAAAA: '#acme-hub' }, { slackSource })
    )
    expect(slackSource).toHaveBeenCalledWith('C0AAAAAAAAA', '1.1')
    expect(context.source).toEqual({ ...line, where: '#acme-hub' })
  })

  it('has no source when the ledger has none, and for a call that is not Slack', async () => {
    const none = sources({}, { slackSource: () => null })
    expect(
      (await describeOutgoingDraft(draft('C9', { thread_ts: '3.3' }), none)).source
    ).toBeUndefined()
    const taken = sources(
      {},
      { slackSource: () => ({ author: 'Ann', at: 1, text: 'x', link: null }) }
    )
    expect(
      (await describeOutgoingDraft(draft('86abc', {}, 'ClickUp'), taken)).source
    ).toBeUndefined()
  })

  it('reads a decided request for the thread when its draft is gone', async () => {
    const context = await describeOutgoingDraft(draft('C9', { thread_ts: '2.2' }), sources())
    expect(context).toMatchObject({ targetName: null, replyingTo: 'Петя: «Когда релиз»' })
  })

  it("names whose thread a reply goes to by the call's channel and thread_ts (approve-slack-place)", async () => {
    const context = await describeOutgoingDraft(
      draft('C9', { thread_ts: '2.2' }),
      sources({ C9: '#it-hub' })
    )
    expect(context.threadAuthor).toBe('Петя')
    // Why: the ledger's line is the newest reply, so its author never names the thread.
    expect(
      (
        await describeOutgoingDraft(
          draft('C0AAAAAAAAA', { thread_ts: '9.9' }),
          sources(
            { C0AAAAAAAAA: '#it-hub' },
            { slackSource: () => ({ author: 'Bob', at: 1, text: 'reply', link: null }) }
          )
        )
      ).threadAuthor
    ).toBeUndefined()
    expect(
      (await describeOutgoingDraft(draft('C9', {}), sources({ C9: '#it-hub' }))).threadAuthor
    ).toBeUndefined()
  })

  it('names nothing but the chat for a call that is not Slack', async () => {
    expect(await describeOutgoingDraft(draft('86abc', {}, 'ClickUp'), sources())).toEqual({
      chatName: 'Docs Hub: переезд',
      task: null
    })
  })

  it('finds the task a message names and asks ClickUp for its link and name', async () => {
    const message = { ...draft('C1', {}), body: 'Петя, по DEV-18114: эталоны готовы?' }
    const context = await describeOutgoingDraft(
      message,
      sources(
        {},
        {
          clickUpTask: async (id) =>
            id === 'DEV-18114'
              ? { id, url: 'https://app.clickup.com/t/9/DEV-18114', name: 'T3-D1 эталоны' }
              : null
        }
      )
    )
    expect(context.task).toEqual({
      id: 'DEV-18114',
      url: 'https://app.clickup.com/t/9/DEV-18114',
      name: 'T3-D1 эталоны'
    })
  })

  it("keeps to the chat's last task when the message names none, and a comment to its own task", async () => {
    const last = { id: 'DEV-7', url: 'https://app.clickup.com/t/9/DEV-7', name: 'Seven' }
    expect(
      (await describeOutgoingDraft(draft('C1', {}), sources({}, { lastTask: () => last }))).task
    ).toEqual(last)
    const comment = draft('DEV-8', {}, 'ClickUp')
    if (comment.call) {
      comment.call.operation = 'create comment'
    }
    expect(
      (await describeOutgoingDraft(comment, sources({}, { lastTask: () => last }))).task?.id
    ).toBe('DEV-8')
  })
})

it('looks up ClickUp thread and operator edit destinations', async () => {
  const input = { channel_id: 'ignored', parent_message_id: 'm', send_reply_to_channel: true }
  const held = draft('m', input, 'ClickUp')
  if (!held.call) {
    throw new Error('missing call')
  }
  held.call.operation = 'send chat message'
  const lookup = vi.fn().mockResolvedValue('#Acme')
  expect(await describeOutgoingDraft(held, sources({}, { clickUpChatName: lookup }))).toMatchObject(
    {
      targetName: '#Acme'
    }
  )
  expect(lookup).toHaveBeenCalledWith(input, expect.any(Function))
  lookup.mockRejectedValueOnce(new Error('offline'))
  expect(await describeOutgoingDraft(held, sources({}, { clickUpChatName: lookup }))).toMatchObject(
    {
      targetName: null
    }
  )
  held.call.operation = 'execute operator'
  held.call.toolInput = {
    model: 'chat_message',
    operator: 'update',
    parameters: { message_id: 'm', workspace_id: '9' }
  }
  const context = await describeOutgoingDraft(
    held,
    sources(
      {},
      {
        clickUpChatName: async (args) => {
          const params = Object.fromEntries(Object.entries(args ?? {}))
          return params.message_id === 'm' && params.workspace_id === '9' ? '#Acme' : null
        }
      }
    )
  )
  expect(context.targetName).toBe('#Acme')
})

it('keeps the verified parent channel when the name times out', async () => {
  vi.useFakeTimers()
  try {
    const held = draft(
      'm',
      { parent_message_id: 'm', channel_id: 'ignored', send_reply_to_channel: true },
      'ClickUp'
    )
    if (!held.call) {
      throw new Error('missing call')
    }
    held.call.operation = 'send chat message'
    const pending = describeOutgoingDraft(
      held,
      sources(
        {},
        {
          clickUpChatName: (_, onChannel) => {
            onChannel('actual')
            return new Promise<string | null>(() => {})
          }
        }
      )
    )
    await vi.advanceTimersByTimeAsync(2501)
    expect((await pending).targetName).toBe('channel actual')
  } finally {
    vi.useRealTimers()
  }
})
