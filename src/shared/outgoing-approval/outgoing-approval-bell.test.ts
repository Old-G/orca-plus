import { describe, expect, it } from 'vitest'
import { outgoingSentContext } from './outgoing-sent-context'
import type { PulseDraft } from '../pulse-types'
import {
  outgoingApprovalBellItem,
  outgoingApprovalHead,
  outgoingApprovalHeadChannel,
  outgoingApprovalHeadProject,
  outgoingPlaceInPickedThread,
  outgoingSlackPlace,
  splitOutgoingApprovalBody
} from './outgoing-approval-bell'

function slackDraft(toolInput: Record<string, unknown>): PulseDraft {
  return {
    id: 'd1',
    kind: 'message',
    target: 'C0AAAAAAAAA',
    title: 'Slack · send message',
    body: 'Лиза, разобрался.',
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
      cwd: '/Users/me/Projects/acme-hub',
      paneKey: null,
      agentSessionId: 'claude_1',
      service: 'Slack',
      operation: 'send message',
      editField: 'message'
    }
  }
}

describe('outgoingApprovalHead', () => {
  it('names the files and the people the text above does not', () => {
    const head = (input: Record<string, unknown>, editField: string | null = 'message') => {
      const draft = slackDraft(input)
      return outgoingApprovalHead({ ...draft, call: { ...draft.call!, editField } })
    }
    expect(
      head({ channel_id: 'C0AAAAAAAAA', files: [{ id: 'F1', title: 'q4.pdf' }, { id: 'F2' }] })
    ).toContain(' · files: F1 q4.pdf, F2 · from')
    expect(head({ assignee: 7, notify_all: true })).toContain(' · assignee: 7 · notify all · from ')
    expect(head({ body: { isPublic: true, content: 'Hi' } })).toContain(' · public · from ')
    expect(head({ attendees: [{ email: 'ann@example.com' }] })).toContain(
      ' · attendees: ann@example.com · from '
    )
    const many = Array.from({ length: 9 }, (_, at) => `F${at}`)
    expect(head({ files: many })).toContain(` · files: ${many.join(', ')} · from `)
    expect(head({ comment_id: '42', comment_text: 'x' })).toContain(' · comment id: 42 · from ')
    expect(head({ message: 'x', isPublic: false, files: [] })).not.toMatch(/public|files/)
    // The card shows the whole call then.
    expect(head({ assignee: 7 }, null)).not.toContain('assignee')
  })

  it('names the channel, the thread it answers and the chat that sends it', () => {
    const draft = slackDraft({ channel_id: 'C0AAAAAAAAA', thread_ts: '1.2', message: 'x' })
    expect(
      outgoingApprovalHead(draft, {
        targetName: '#acme-hub-context',
        replyingTo: 'Лиза: «Почему не переезжает?»',
        chatName: 'Docs Hub: переезд'
      })
    ).toBe(
      'Slack · send message → #acme-hub-context · in a thread, replying to Лиза: «Почему не переезжает?» · from «Docs Hub: переезд» (acme-hub)'
    )
  })

  it('falls back to the raw target and the project when nothing could be named', () => {
    expect(outgoingApprovalHead(slackDraft({ channel_id: 'C0AAAAAAAAA', message: 'x' }))).toBe(
      'Slack · send message → C0AAAAAAAAA · from acme-hub'
    )
  })
})

describe('outgoingApprovalHead names a ClickUp task (approve-slack-names)', () => {
  it('shows the task name instead of its bare id', () => {
    const draft: PulseDraft = {
      ...slackDraft({}),
      target: '12487v2p1zf',
      title: 'ClickUp · create comment',
      call: { ...slackDraft({}).call!, service: 'ClickUp', operation: 'create comment' }
    }
    expect(
      outgoingApprovalHead(draft, { task: { id: '12487v2p1zf', url: null, name: 'Fix login' } })
    ).toBe('ClickUp · create comment → task «Fix login» · from acme-hub')
    expect(outgoingApprovalHead(draft)).toBe(
      'ClickUp · create comment → 12487v2p1zf · from acme-hub'
    )
    // Why: ClickUp may answer with the custom id; the link still names the task asked for.
    expect(
      outgoingApprovalHead(draft, {
        task: { id: 'DEV-1', url: 'https://app.clickup.com/t/12487v2p1zf', name: 'Fix login' }
      })
    ).toBe('ClickUp · create comment → task «Fix login» · from acme-hub')
    // Why: a link that only starts like the target is another task.
    expect(
      outgoingApprovalHead(draft, {
        task: { id: 'DEV-2', url: 'https://app.clickup.com/t/12487v2p1zf9', name: 'Other' }
      })
    ).toBe('ClickUp · create comment → 12487v2p1zf · from acme-hub')
  })

  it('keeps a name with a line break on one line, so the text the owner edits stays whole', () => {
    const item = outgoingApprovalBellItem(slackDraft({ channel_id: 'C1', message: 'x' }), {
      targetName: '#general',
      chatName: 'Two\nlines'
    })
    expect(item.body?.split('\n').slice(2).join('\n')).toBe('Лиза, разобрался.')
  })
})

describe('outgoingApprovalBellItem', () => {
  it('keeps the head on the first line and the whole text after it', () => {
    const item = outgoingApprovalBellItem(slackDraft({ channel_id: 'C1', message: 'x' }), {
      targetName: '#general'
    })
    expect(item.body).toBe(
      '📍 Channel #general\nSlack · send message → #general · from acme-hub\nЛиза, разобрался.'
    )
  })

  it('opens a thread reply with the place, and the card reads place, head and text apart', () => {
    const item = outgoingApprovalBellItem(
      slackDraft({ channel_id: 'C0AAAAAAAAA', thread_ts: '1.2', message: 'x' }),
      { targetName: '#it-hub', threadAuthor: 'Bob Stone' }
    )
    expect(splitOutgoingApprovalBody(item.body ?? null)).toEqual({
      place: '📍 Thread in #it-hub: Bob Stone',
      head: 'Slack · send message → #it-hub · in a thread · from acme-hub',
      text: 'Лиза, разобрался.'
    })
  })
})

describe('outgoingSlackPlace (approve-slack-place)', () => {
  const dm = (input: Record<string, unknown>): PulseDraft => ({
    ...slackDraft(input),
    target: 'U0BBBBBBBBB'
  })

  it('names a direct message by the person Slack resolved from the id', () => {
    expect(
      outgoingSlackPlace(dm({ channel_id: 'U0BBBBBBBBB', message: 'x' }), {
        targetName: 'DM with Bob Stone'
      })
    ).toBe('📍 DM: Bob Stone')
    expect(
      outgoingSlackPlace(dm({ channel_id: 'U0BBBBBBBBB', thread_ts: '1.2', message: 'x' }), {
        targetName: 'DM with Bob Stone'
      })
    ).toBe('📍 DM: Bob Stone, in a thread')
  })

  it('names a thread by its channel and whose thread it is', () => {
    const draft = slackDraft({ channel_id: 'C0AAAAAAAAA', thread_ts: '1.2', message: 'x' })
    expect(outgoingSlackPlace(draft, { targetName: '#it-hub', threadAuthor: 'Ann Lee' })).toBe(
      '📍 Thread in #it-hub: Ann Lee'
    )
    expect(outgoingSlackPlace(draft, { targetName: '#it-hub' })).toBe('📍 Thread in #it-hub')
  })

  it('says the place is unknown when Slack could not name the id, never guesses', () => {
    const draft = slackDraft({ channel_id: 'C0AAAAAAAAA', message: 'x' })
    expect(outgoingSlackPlace(draft)).toBe(
      '📍 Unknown place: C0AAAAAAAAA — Slack could not name it'
    )
    expect(
      outgoingSlackPlace(dm({ channel_id: 'D0CCCCCCCCC' }), { targetName: 'a direct message' })
    ).toBe('📍 Unknown place: U0BBBBBBBBB — Slack could not name it')
  })

  it("reads the scout's names too: `DM Name` and a bare channel name", () => {
    expect(outgoingSlackPlace(dm({ message: 'x' }), { targetName: 'DM Лиза' })).toBe('📍 DM: Лиза')
    expect(
      outgoingSlackPlace(slackDraft({ thread_ts: '1.2', message: 'x' }), {
        targetName: 'acme-bugs',
        threadAuthor: 'Ann Lee'
      })
    ).toBe('📍 Thread in #acme-bugs: Ann Lee')
  })

  it('turns a channel post into a thread when the owner picks a thread on the card', () => {
    expect(outgoingPlaceInPickedThread('📍 Channel #it-hub', true)).toBe('📍 Thread in #it-hub')
    expect(outgoingPlaceInPickedThread('📍 Channel #it-hub', false)).toBe('📍 Channel #it-hub')
    expect(outgoingPlaceInPickedThread('📍 DM: Ann', true)).toBe('📍 DM: Ann')
  })

  it('never takes a head that starts like a place for one — only the mark makes a place line', () => {
    expect(splitOutgoingApprovalBody('Channel Manager · post → x\nline one\nline two')).toEqual({
      place: null,
      head: 'Channel Manager · post → x',
      text: 'line one\nline two'
    })
  })

  it('has no place for a card that is not a Slack call, and an old card parses as before', () => {
    const clickUp: PulseDraft = {
      ...slackDraft({}),
      call: { ...slackDraft({}).call!, service: 'ClickUp', operation: 'comment' }
    }
    expect(outgoingSlackPlace(clickUp, { targetName: '#x' })).toBeNull()
    expect(splitOutgoingApprovalBody('Slack · send message → #it · from acme\nhi\nthere')).toEqual({
      place: null,
      head: 'Slack · send message → #it · from acme',
      text: 'hi\nthere'
    })
  })
})

describe('outgoingApprovalHeadProject', () => {
  it('reads the project from either form of the «from» part', () => {
    expect(
      outgoingApprovalHeadProject('Slack message → #it · in a thread · from «Fix» (acme-api)')
    ).toBe('acme-api')
    expect(outgoingApprovalHeadProject('ClickUp comment · from billing')).toBe('billing')
    expect(outgoingApprovalHeadProject('Slack message → Петя · from «Ask HQ»')).toBeNull()
    expect(outgoingApprovalHeadProject('Slack message → Петя')).toBeNull()
  })
})

describe('outgoingApprovalHeadChannel', () => {
  it('reads where the call goes from the first word', () => {
    expect(outgoingApprovalHeadChannel('Slack · send message → #it · from x')).toBe('slack')
    expect(outgoingApprovalHeadChannel('ClickUp · create comment → 1')).toBe('clickup')
    expect(outgoingApprovalHeadChannel('rm -rf build')).toBeNull()
  })
})

it('keeps the ClickUp broadcast and exact message visible with or without context', () => {
  const draft = slackDraft({ parent_message_id: 'parent', send_reply_to_channel: true })
  if (!draft.call) {
    throw new Error('missing call')
  }
  draft.call.service = 'ClickUp'
  draft.call.operation = 'send chat message'
  draft.title = 'ClickUp'
  expect(outgoingApprovalHead(draft)).toContain('thread reply + channel parent · unknown channel')
  expect(outgoingSentContext(draft, { targetName: '#Acme' }).targetName).toBe(
    'thread reply + channel parent · #Acme'
  )
  expect(outgoingApprovalHead(draft, { targetName: '#Acme' })).toContain(
    'thread reply + channel parent · #Acme'
  )
  draft.call.operation = 'update chat message'
  draft.call.toolInput = { message_id: 'edit' }
  expect(outgoingApprovalHead(draft, { targetName: '#Acme' })).toContain('message edit · #Acme')
})
