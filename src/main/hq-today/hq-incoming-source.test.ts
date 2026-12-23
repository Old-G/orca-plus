import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HqIntake } from '../../shared/hq-slack-intake'
import type { PulseWaiting } from '../../shared/pulse-types'
import { verifyIncomingSource, type IncomingSourceInput } from './hq-incoming-source'
import { incomingGitLabAccount, incomingSlackAccount } from './hq-incoming-source-account'
import { clickUpCardAccount } from './hq-router-scope'
import { setSlackVoiceBook } from '../slack/slack-voice-book'
import { fitBodies } from '../../shared/hq-waiting-replies'

const source = vi.hoisted(() => ({
  slack: vi.fn<(method: string, args?: Record<string, unknown>) => unknown>(),
  clickup: vi.fn<(path: string) => unknown>(),
  glab: vi.fn<(path: string) => unknown>(),
  reader: { teamId: 'T000001', user: { id: 'U000001' } },
  connection: { viewer: { id: '100', username: 'Example' }, selectedWorkspaceId: '20' }
}))

vi.mock('../slack/slack-reader-token-store', () => ({
  getSlackReaderMetadata: () => source.reader,
  hasSlackReaderToken: () => true
}))
vi.mock('../slack/slack-reader', () => ({
  withSlackReader: (run: (access: string, owner: string) => Promise<unknown>) =>
    run('fixture', 'U000001')
}))
vi.mock('../slack/slack-request', () => ({
  asSlackRecord: (value: unknown) => value ?? {},
  slackRequest: async (_access: string, method: string, args?: Record<string, unknown>) =>
    source.slack(method, args)
}))
vi.mock('../clickup/clickup-credential-store', () => ({
  getStoredClickUpMetadata: () => source.connection,
  hasStoredClickUpCredential: () => true,
  loadStoredClickUpToken: () => 'fixture',
  setClickUpCredentialError: () => {}
}))
vi.mock('../clickup/clickup-request', () => ({
  clickUpRequest: async (_access: string, path: string) => source.clickup(path),
  ClickUpApiError: Error,
  isClickUpAuthError: () => false
}))
vi.mock('../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: async (args: string[]) => {
    if (
      args.length !== 4 ||
      args[0] !== 'api' ||
      args[1] !== '--hostname' ||
      args[2] !== 'gitlab.com'
    ) {
      throw new Error('Unsupported operation')
    }
    return { stdout: JSON.stringify(source.glab(args[3])) }
  }
}))

const at = 1_800_000_001_000
const first = '1800000000.000000'
const last = '1800000001.000000'
const stamp = new Date(at).toISOString()
const name = 'Reviewer'

function card(channel: string, ts: string, permalink: string, text: string): HqIntake {
  return {
    channel,
    ts,
    permalink,
    text,
    author: name,
    authorSlackId: null,
    at,
    threadTs: null,
    venue: 'channel',
    links: [],
    files: [],
    repoId: null,
    project: null,
    summary: ''
  }
}

function waiting(link: string, authorId: string, reply: string): PulseWaiting {
  return {
    id: 'waiting',
    direction: 'on-them',
    personId: null,
    project: null,
    title: 'Is it ready?',
    detail: null,
    source: 'agent',
    sourceRef: null,
    status: 'open',
    dueAt: null,
    resolution: null,
    createdAt: at - 5000,
    resolvedAt: null,
    agentSessionId: null,
    paneKey: null,
    worktreeId: null,
    reply,
    replyLink: link,
    replyAuthor: name,
    replyAuthorId: authorId,
    replyTs: last,
    repliedAt: at,
    replyDeliveredAt: null
  }
}

async function accepted(input: IncomingSourceInput) {
  const result = await verifyIncomingSource(input)
  if (!result.ok) {
    throw new Error(result.reason)
  }
  expect(result.current()).toBe(true)
  return result
}

async function held(input: IncomingSourceInput) {
  expect(await verifyIncomingSource(input)).toEqual({ ok: false, reason: expect.any(String) })
}

async function fresh(input: IncomingSourceInput) {
  const result = await verifyIncomingSource(input, 'refresh')
  if (!result.ok || !result.current() || !result.quote) {
    throw new Error('Unverified source')
  }
  return result.quote
}

describe('Slack source verification', () => {
  const root = '1799999999.000000'
  const link =
    'https://example.slack.com/archives/C000001/p1800000001000000?thread_ts=1799999999.000000&cid=C000001'
  const user = 'U000002'
  const original = 'Reviewer: First\nReviewer: Next & last'
  function input() {
    return {
      provider: 'slack' as const,
      link,
      author: name,
      original,
      intake: null,
      waiting: {
        ...waiting(link, user, original),
        sourceRef: 'slack:C000001:1799999999.000000',
        replyParts: [first, last]
      },
      sourceAccount: incomingSlackAccount()
    }
  }
  const head = { type: 'message', user, ts: first, text: 'First', thread_ts: root }
  const tail = { ...head, ts: last, text: 'Next &amp; last' }
  const question = { type: 'message', user: 'U000001', ts: root, text: 'Is it ready?' }
  function slack(
    messages: unknown[],
    actor = user,
    team = 'T000001',
    bot = false,
    asked: unknown[] = [question]
  ) {
    source.slack.mockImplementation((method, args) => {
      if (
        method.startsWith('conversations.') &&
        args?.oldest === args?.latest &&
        (args?.oldest === root || args?.oldest === '1799999999.500000')
      ) {
        return { messages: asked }
      }
      if (method === 'auth.test') {
        return { user_id: 'U000001', team_id: team, url: 'https://example.slack.com/' }
      }
      if (method === 'users.info') {
        return { user: { id: actor, is_bot: bot } }
      }
      return { messages }
    })
  }

  beforeEach(() => slack([head, tail]))

  it('rebuilds the entire saved Slack series by ID, preserving multiline corrections and edit stamps', async () => {
    const full = `First\nReviewer: ${'unchanged '.repeat(500)}end`
    const original = fitBodies([`Reviewer: ${full}`, 'Reviewer: Next & last'], '\n')
    const item = input()
    const clipped = { ...item, original, waiting: { ...item.waiting, reply: original } }
    slack([{ ...head, text: full }, tail])
    await held(clipped)
    expect((await fresh(clipped)).original).toBe(`Reviewer: ${full}\nReviewer: Next & last`)
    const edited = { ...head, text: 'Correction', edited: { user, ts: '1800000002.000000' } }
    slack([edited, tail])
    expect((await fresh(clipped)).original).toBe('Reviewer: Correction\nReviewer: Next & last')
    for (const row of [
      { ...tail, user: 'U000009' },
      { ...tail, thread_ts: null },
      { ...tail, bot_id: 'B000009' }
    ]) {
      slack([edited, row])
      expect((await verifyIncomingSource(clipped, 'refresh')).ok).toBe(false)
    }
    slack([{ ...edited, edited: { user: 'U000001', ts: '1800000002.000000' } }, tail])
    expect((await verifyIncomingSource(clipped, 'refresh')).ok).toBe(false)
  })

  it('binds a whole reply to the same Slack IDs through edits and invalidates a replaced connection', async () => {
    const reply = await accepted(input())
    slack([head, { ...tail, edited: { ts: '1800000002.000000', user } }])
    const edited = await accepted(input())
    expect(edited.identity).toBe(reply.identity)
    expect(edited.version).not.toBe(reply.version)
    source.reader = { ...source.reader }
    expect(edited.current()).toBe(false)
  })

  it('pins the owner question, even a later one in an existing thread, through confirmation', async () => {
    const sourceQuestionTs = '1799999999.500000'
    const value = { ...input(), sourceQuestionTs, question: 'Is it ready?' }
    const target = { ...question, ts: sourceQuestionTs, thread_ts: root }
    const set = (rows: unknown[]) => slack([head, tail], user, 'T000001', false, rows)
    set([target])
    const firstRead = await accepted(value)
    set([{ ...target, edited: { user: 'U000001', ts: '1800000003.000000' } }])
    expect((await accepted(value)).version).not.toBe(firstRead.version)
    for (const patch of [
      { text: 'Another question?' },
      { user },
      { thread_ts: first },
      { ts: root },
      { hidden: true },
      { bot_id: 'B000001' }
    ]) {
      set([{ ...target, ...patch }])
      await held(value)
    }
    set([])
    await held(value)
    set([target, target])
    await held(value)
  })

  it('reads a nested owner question from its thread even when the answer is a plain DM', async () => {
    const sourceQuestionTs = '1799999999.500000'
    const permalink = 'https://example.slack.com/archives/D000001/p1800000001000000'
    const message = { ...tail, thread_ts: null, text: 'Yes' }
    const target = { ...question, ts: sourceQuestionTs, thread_ts: root }
    const original = 'Reviewer: Yes'
    const value = {
      ...input(),
      link: permalink,
      sourceQuestionTs,
      question: target.text,
      original,
      waiting: { ...waiting(permalink, user, original), sourceRef: `slack:D000001:${root}` }
    }
    source.slack.mockImplementation((method, args) => {
      if (method === 'auth.test') {
        return { user_id: 'U000001', team_id: 'T000001', url: 'https://example.slack.com/' }
      }
      if (method === 'users.info') {
        return { user: { id: user, is_bot: false } }
      }
      if (
        method === 'conversations.replies' &&
        args?.ts === root &&
        args.oldest === sourceQuestionTs
      ) {
        return { messages: [target] }
      }
      if (method === 'conversations.history' && args?.oldest === last) {
        return { messages: [message] }
      }
      return { messages: [] }
    })
    await accepted(value)
    await held({ ...value, waiting: { ...value.waiting, sourceRef: `slack:D000002:${root}` } })
    await held({
      ...value,
      waiting: { ...value.waiting, sourceRef: 'slack:D000001:1799999998.000000' }
    })
  })

  it('verifies top-level DM parts in source order and rejects mismatched card boundaries', async () => {
    const permalink = 'https://example.slack.com/archives/D000001/p1800000000000000'
    const text = 'First\nNext & last'
    const intake = {
      ...card('D000001', first, permalink, text),
      authorSlackId: user,
      venue: 'dm' as const,
      more: [last],
      at: at - 1000,
      dmParts: [first, last].map((ts, i) => ({
        ts,
        length: i ? 11 : 5,
        files: [],
        links: [],
        at: i ? at : at - 1000,
        permalink: null
      }))
    }
    const dm = { ...input(), intake, original: text, link: permalink, waiting: null }
    slack([
      { ...tail, thread_ts: null },
      { ...head, thread_ts: null }
    ])
    await accepted(dm)
    await held({ ...dm, intake: { ...intake, more: [first] } })
    await held({ ...dm, intake: { ...intake, dmParts: intake.dmParts.toReversed() } })
    await held({ ...dm, intake: { ...intake, channel: 'D000002' } })
  })

  it('verifies a voice message by the transcript Slack still holds, and never one with another file', async () => {
    const link = 'https://example.slack.com/archives/D000001/p1800000000000000'
    const text = 'Check the payment form\n:voice_message:'
    const intake = {
      ...card('D000001', first, link, text),
      venue: 'dm' as const,
      authorSlackId: user,
      via: 'mention' as const
    }
    const value = {
      ...input(),
      link,
      original: text,
      waiting: null,
      intake
    }
    const heard = (content: string, status = 'complete', more = false) => ({
      name: 'audio_message.m4a',
      mimetype: 'audio/mp4',
      transcription: { status, preview: { content, has_more: more } }
    })
    const said = (files: unknown[]) =>
      slack([{ type: 'message', user, ts: first, text: '', files }])
    said([heard('Check the payment form')])
    await accepted(value)
    // Only the start was heard, and the card says so too: a person has to look.
    const cut = 'Check the payment form…\n:voice_message:'
    said([heard('Check the payment form', 'complete', true)])
    await held({ ...value, original: cut, intake: { ...intake, text: cut } })
    for (const files of [
      [heard('Pay the invoice')],
      [heard('Check the payment form', 'processing')],
      [heard('Check the payment form'), { name: 'plan.pdf', mimetype: 'application/pdf' }]
    ]) {
      said(files)
      await held(value)
    }
  })

  it('verifies a voice message this Mac transcribed by its file, and no other recording', async () => {
    const link = 'https://example.slack.com/archives/D000001/p1800000000000000'
    const text = 'Check the payment form\n:voice_message:'
    const intake = {
      ...card('D000001', first, link, text),
      venue: 'dm' as const,
      authorSlackId: user,
      via: 'mention' as const
    }
    const value = { ...input(), link, original: text, waiting: null, intake }
    const said = (id: string) =>
      slack([
        {
          type: 'message',
          user,
          ts: first,
          text: '',
          files: [{ id, name: 'audio_message.m4a', mimetype: 'audio/mp4' }]
        }
      ])
    setSlackVoiceBook(() => ({
      textOf: (id) => (id === 'F1' ? 'Check the payment form' : undefined),
      ask: () => 'done',
      late: () => [],
      lateRead: () => undefined,
      run: async () => undefined
    }))
    try {
      said('F1')
      await accepted(value)
      said('F2')
      await held(value)
    } finally {
      setSlackVoiceBook(null)
    }
  })

  it('recognizes a folded mention and its waiting receipt as the same event', async () => {
    const permalink = link.replace('p1800000001000000', 'p1800000000000000')
    const original = 'First\nNext & last'
    const intake = {
      ...card('C000001', first, permalink, original),
      authorSlackId: user,
      at: at - 1000,
      more: [last],
      threadTs: root,
      via: 'mention' as const
    }
    const reply = await accepted(input())
    const mention = await accepted({ ...input(), intake, original, waiting: null, link: permalink })
    expect(reply.identity).toBe(mention.identity)
  })

  it('refuses changed authors, missing messages, wrong threads, edits, bots and other teams', async () => {
    for (const replacement of [
      { user: 'U000003' },
      { thread_ts: null },
      { text: 'Different' },
      { bot_id: 'B000001' },
      { ts: '1800000003.000000' },
      { type: 'message_deleted' }
    ]) {
      slack([head, { ...tail, ...replacement }])
      await held(input())
    }
    slack([head, tail], user, 'T000002')
    await held(input())
    slack([head, tail], user, 'T000001', true)
    await held(input())
    slack([tail, head])
    await held(input())
    slack([head, { ...head, ts: '1800000000.500000' }, tail])
    await held(input())
  })

  it('refuses unbound or copied cards even if the text is identical', async () => {
    const reply = input()
    await held({ ...reply, provider: 'clickup' })
    await held({ ...reply, sourceAccount: undefined })
    await held({ ...reply, waiting: { ...reply.waiting, replyParts: [last, first] } })
    await held({ ...reply, waiting: { ...reply.waiting, replyAuthorId: null } })
    await held({
      ...reply,
      waiting: { ...reply.waiting, sourceRef: 'slack:C000001:1799999998.000000' }
    })
    await held({
      ...reply,
      waiting: { ...reply.waiting, replyLink: `${link}&cid=C000002` },
      link: `${link}&cid=C000002`
    })
  })
})

describe('ClickUp source verification', () => {
  const sourceAccount = clickUpCardAccount({ workspaceId: '20', id: '100' })
  const author = { id: '200', username: name }
  const task = { id: 'aa12', name: 'Example', team_id: '20', date_updated: at }
  const root = { id: '1', user: source.connection.viewer, date: at - 3000, comment_text: 'Ready?' }
  const head = { id: '2', user: author, date: at - 1000, comment_text: 'First' }
  const tail = { ...head, id: '3', date: at, comment_text: 'Next' }
  function replies(link = 'https://app.clickup.com/t/aa12?comment=1&threadedComment=3&also=2') {
    const original = 'First\n\nNext'
    return {
      provider: 'clickup' as const,
      link,
      author: name,
      original,
      sourceAccount,
      intake: null,
      waiting: {
        ...waiting(link, author.id, original),
        sourceRef: link.includes('/chat/') ? 'clickup:chat:example' : 'clickup:aa12:1',
        replyParts: [first, last]
      }
    }
  }
  function taskReader(comments: unknown[], answers: unknown[], record = task) {
    source.clickup.mockImplementation((path) => {
      if (path === '/user') {
        return { user: source.connection.viewer }
      }
      if (path === '/task/aa12?include_markdown_description=true') {
        return record
      }
      if (path === '/task/aa12/comment') {
        return { comments }
      }
      if (path === '/comment/1/reply') {
        return { comments: answers }
      }
      throw new Error('Unexpected address')
    })
  }

  it('proves the parent on its task, checks every older reply and invalidates changed permissions', async () => {
    taskReader([root], [head, tail])
    const result = await accepted(replies())
    source.connection = { ...source.connection }
    expect(result.current()).toBe(false)
    taskReader([], [head, tail])
    await held(replies())
    taskReader([root], [tail])
    await held(replies())
    taskReader([root], [{ ...head, user: { ...author, id: '201' } }, tail])
    await held(replies())
    taskReader([root], [head, tail], { ...task, team_id: '21' })
    await held(replies())
  })

  it('verifies a fresh task comment and refuses a different account or a truncated copy', async () => {
    const link = 'https://app.clickup.com/t/aa12?comment=3'
    const intake = { ...card('clickup', 'comment:3', link, 'Next'), sourceAccount }
    const input = {
      provider: 'clickup' as const,
      link,
      intake,
      waiting: null,
      author: name,
      original: 'Next',
      sourceAuthorId: author.id
    }
    taskReader([tail], [])
    const current = await accepted(input)
    await held({ ...input, sourceAccount: 'other' })
    await held({ ...input, sourceAuthorId: '100' })
    taskReader([{ ...tail, comment_text: 'Next part' }], [])
    await held(input)
    taskReader([tail], [], { ...task, date_updated: at + 1 })
    const edited = await accepted(input)
    expect(edited.identity).toBe(current.identity)
    expect(edited.version).not.toBe(current.version)
  })

  it('expands only the exact ClickUp ledger excerpt from the same task, author and comment', async () => {
    const link = 'https://app.clickup.com/t/aa12?comment=3'
    const full = `${'Line\n'.repeat(1200)}last line`
    const original = full.slice(0, 2000)
    const intake = { ...card('clickup', 'comment:3', link, original), sourceAccount }
    const value = {
      provider: 'clickup' as const,
      link,
      author: name,
      sourceAuthorId: author.id,
      original,
      intake,
      waiting: null
    }
    taskReader([{ ...tail, comment_text: full }], [])
    await held(value)
    expect((await fresh(value)).original).toBe(full)
    const shorter = original.slice(0, -1)
    expect(
      (
        await verifyIncomingSource(
          { ...value, original: shorter, intake: { ...intake, text: shorter } },
          'refresh'
        )
      ).ok
    ).toBe(false)
    taskReader([{ ...tail, id: '4', comment_text: full }], [])
    expect((await verifyIncomingSource(value, 'refresh')).ok).toBe(false)
  })

  it('binds the task reply to the original viewer question, including a nested question', async () => {
    const reply = replies()
    taskReader([{ ...root, user: author }], [head, tail])
    await held(reply)
    const nested = { ...root, id: '4', date: at - 2000 }
    taskReader([root], [nested, head, tail])
    const question = { ...reply.waiting, sourceRef: 'clickup:aa12:4' }
    await accepted({ ...reply, waiting: question })
    await held({ ...reply, waiting: { ...question, sourceRef: 'clickup:aa12:5' } })
    await held({ ...reply, waiting: { ...question, sourceRef: 'clickup:other:4' } })
    await held({ ...reply, waiting: { ...question, sourceRef: 'clickup:chat:example:4' } })
    await held({
      ...reply,
      waiting: { ...question, questionLink: 'https://app.clickup.com/t/aa12?comment=1' }
    })
    await held({
      ...reply,
      waiting: {
        ...question,
        sourceRef: 'clickup:other:4',
        questionLink: 'https://app.clickup.com/t/aa12?comment=1&threadedComment=4'
      }
    })
  })

  it('rejects hidden or duplicate also entries and out-of-order receipts', async () => {
    taskReader([root], [head, tail])
    for (const suffix of [',2', '&also=4', ',3', '%2C4', 'x']) {
      await held(replies(replies().link + suffix))
    }
    taskReader([root], [{ ...head, date: at + 500 }, tail])
    await held(replies())
  })

  function chat(direct: boolean, recipient = '200', changed = false, question = 'Ready?') {
    const channel = '/workspaces/20/chat/channels/example'
    const messages = [head, tail].map(({ id, date, comment_text }) => ({
      id,
      date,
      user_id: author.id,
      content: comment_text,
      parent_channel: 'example',
      parent_message: direct ? null : 'q',
      date_updated: changed ? date + 50 : date
    }))
    source.clickup.mockImplementation((path) => {
      if (path === '/user') {
        return { user: source.connection.viewer }
      }
      if (path === channel) {
        return { data: { id: 'example', workspace_id: '20', type: direct ? 'DM' : 'CHANNEL' } }
      }
      if (path === `${channel}/members`) {
        return { data: [{ id: '100' }, { id: recipient }] }
      }
      if (path === '/workspaces/20/chat/messages/q') {
        return {
          data: {
            id: 'q',
            date: at - 3000,
            user_id: '100',
            content: question,
            parent_channel: 'example'
          }
        }
      }
      if (
        path.startsWith(`${channel}/messages?`) ||
        path.startsWith('/workspaces/20/chat/messages/q/replies?')
      ) {
        return { data: messages }
      }
      throw new Error('Unexpected address')
    })
  }

  it('checks direct membership and the exact thread under a verified owner question', async () => {
    const dm = replies('https://app.clickup.com/20/chat/r/example/t/3?also=2')
    chat(true)
    const direct = await accepted(dm)
    chat(true, '201')
    await held(dm)
    chat(true, '200', true)
    await held(dm)
    chat(false)
    const thread = {
      ...dm,
      sourceThread: 'q',
      waiting: { ...dm.waiting, sourceRef: 'clickup:chat:example:q' }
    }
    expect((await accepted(thread)).identity).not.toBe(direct.identity)
    const question = `${'Long question '.repeat(120)}final words`
    chat(false, '200', false, question)
    expect((await fresh(thread)).question?.text).toBe(question)
    await held({ ...thread, question: 'Stale question' })
    await held({ ...thread, sourceThread: 'other' })
  })
})

describe('GitLab source verification', () => {
  const owner = { id: 100, username: 'example', state: 'active' }
  const author = { id: 200, username: 'reviewer', name, state: 'active' }
  const sourceAccount = incomingGitLabAccount(owner)
  const link = 'https://gitlab.com/example/project/-/merge_requests/8'
  const mr = {
    id: 80,
    iid: 8,
    project_id: 10,
    source_project_id: 10,
    source_branch: 'feature',
    web_url: link,
    title: 'Update',
    updated_at: stamp,
    state: 'opened',
    author: owner,
    merged_at: null,
    closed_at: null
  }
  const note = {
    id: 90,
    noteable_id: 80,
    noteable_iid: 8,
    project_id: 10,
    noteable_type: 'MergeRequest',
    author,
    system: false,
    body: 'Please check',
    created_at: stamp,
    updated_at: stamp
  }
  const input = {
    provider: 'gitlab' as const,
    sourceAccount,
    sourceProjectId: 10,
    sourceAuthorId: '200',
    link: `${link}#note_90`,
    sourceUpdatedAt: stamp,
    original: note.body,
    author: name,
    waiting: null,
    intake: card('gitlab', 'note:90', `${link}#note_90`, note.body)
  }
  function gitlab(request: object, comment: object = note, lastViewer = owner) {
    let seen = false
    source.glab.mockImplementation((path) => {
      if (path === 'user') {
        if (seen) {
          return lastViewer
        }
        seen = true
        return owner
      }
      if (path === 'projects/10/merge_requests/8') {
        return request
      }
      if (path === 'projects/10/merge_requests/8/notes/90') {
        return comment
      }
      if (path === 'projects/10/merge_requests/8/approvals') {
        return { id: 80, project_id: 10, iid: 8, approved_by: [{ user: author }] }
      }
      throw new Error('Unexpected address')
    })
  }

  it('binds a note on an owned MR to its exact project, branch and revision', async () => {
    gitlab(mr)
    const result = await accepted(input)
    expect(result.gitlab).toEqual({
      host: 'gitlab.com',
      projectId: 10,
      repo: 'example/project',
      iid: 8,
      branch: 'feature',
      noteId: '90'
    })
    gitlab({ ...mr, source_branch: 'another' })
    const other = await accepted(input)
    expect(result.current()).toBe(false)
    expect(other.identity).toBe(result.identity)
    expect(other.version).not.toBe(result.version)
  })

  it('reads only the pinned GitLab note and refreshes a newer revision without accepting a rollback', async () => {
    const full = `${'First '.repeat(1000)}end`
    const original = full.slice(0, 4000)
    const value = { ...input, original, intake: { ...input.intake, text: original } }
    gitlab(mr, { ...note, body: full })
    await held(value)
    expect((await fresh(value)).original).toBe(full)
    const updated_at = new Date(at + 1000).toISOString()
    gitlab(mr, { ...note, body: 'Edited again', updated_at })
    expect((await fresh(value)).original).toBe('Edited again')
    gitlab(mr, { ...note, body: 'Wrong version' })
    expect((await verifyIncomingSource(value, 'refresh')).ok).toBe(false)
    expect(
      (await verifyIncomingSource({ ...value, sourceUpdatedAt: updated_at }, 'refresh')).ok
    ).toBe(false)
    gitlab(mr, { ...note, author: { ...author, id: 201 }, updated_at })
    expect((await verifyIncomingSource(value, 'refresh')).ok).toBe(false)
  })

  it('holds a changed note or role even if its text and display name agree', async () => {
    for (const patch of [
      { author: { ...author, id: 201 } },
      { system: true },
      { author: { ...author, bot: true } },
      { updated_at: new Date(at + 1000).toISOString() },
      { noteable_id: 81 },
      { id: 91 },
      { body: 'Please check some more' }
    ]) {
      gitlab(mr, { ...note, ...patch })
      await held(input)
    }
    for (const patch of [
      { state: 'closed' },
      { author },
      { project_id: 11 },
      { source_project_id: 11 },
      { iid: 9 }
    ]) {
      gitlab({ ...mr, ...patch })
      await held(input)
    }
    gitlab(mr, note, { ...owner, id: 101 })
    await held(input)
  })

  it('holds noncanonical host or note addresses without executing a data-supplied path', async () => {
    gitlab(mr)
    for (const bad of [
      input.link.replace('gitlab.com', 'other.gitlab.com'),
      input.link.replace('gitlab.com', 'name@gitlab.com'),
      `${input.link}&extra`,
      `${input.link}/other`
    ]) {
      await held({ ...input, link: bad, intake: { ...input.intake, permalink: bad } })
    }
    source.glab.mockImplementation(() => {
      throw new Error('Private diagnostic')
    })
    const failure = await verifyIncomingSource(input)
    expect(failure.ok).toBe(false)
    expect(JSON.stringify(failure)).not.toContain('Private diagnostic')
  })

  function fact(sourceIntent: 'merge' | 'approve', original: string) {
    return {
      provider: 'gitlab' as const,
      sourceAccount,
      sourceProjectId: 10,
      sourceIntent,
      intake: null,
      original,
      link,
      author: 'GitLab',
      waiting: {
        ...waiting(link, 'gitlab', original),
        title: sourceIntent,
        sourceRef: link,
        replyAuthor: 'GitLab'
      }
    }
  }

  it('recomputes an explicit merge, closure or approval using the original question', async () => {
    const merged = { ...mr, author, state: 'merged', merged_by: author, merged_at: stamp }
    const reply = fact('merge', 'GitLab: MR !8 (example/project) merged by Reviewer — Update')
    gitlab(merged)
    expect((await accepted(reply)).gitlab?.noteId).toBeNull()
    await held({ ...reply, sourceIntent: 'approve' })
    await held({ ...reply, waiting: { ...reply.waiting, sourceRef: '!8' } })
    gitlab({ ...merged, merged_at: new Date(at - 1000).toISOString() })
    await held(reply)
    gitlab({ ...mr, state: 'closed', closed_at: stamp })
    await accepted(fact('merge', 'GitLab: MR !8 (example/project) closed without merging — Update'))
    gitlab(mr)
    await accepted(fact('approve', 'GitLab: MR !8 (example/project) approved by Reviewer — Update'))
    await held(reply)
  })
})
