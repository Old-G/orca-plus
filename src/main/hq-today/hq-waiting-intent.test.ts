import { afterEach, expect, it } from 'vitest'
import type { ClickUpComment } from '../../shared/clickup-types'
import { hqDmParts, hqJoinDm } from '../../shared/hq-dm-burst'
import { hqClickUpCardIds, hqSameExternalMessage } from '../../shared/hq-intake-external'
import {
  hqIntakeBellItem,
  hqIntakeKey,
  hqIntakePrompt,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import { hqReplyIntent, hqReplySpeech } from '../../shared/hq-waiting-intent'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import {
  pollHqClickUpWaitingReplies,
  type HqClickUpWaitingDeps
} from './hq-clickup-waiting-replies'
import {
  pollHqSlackWaitingReplies,
  type HqSlackWaitingDeps,
  type SlackReadMessage
} from './hq-slack-waiting-replies'
import { sameClickUpAccount } from './hq-router-scope'
import { hqWaitingReviews } from './hq-waiting-review'
import { answersWaiting } from './hq-intake-answers'

const now = 1_800_000_000_000
const stamp = (delta: number) => ((now + delta) / 1000).toFixed(6)
const closing: PulseDb[] = []
afterEach(() => {
  for (const db of closing.splice(0)) {
    db.close()
  }
})

function setup() {
  const db = new PulseDb(':memory:', { now: () => now })
  closing.push(db)
  const ann = db.upsertPerson({ name: 'Ann', slackUserId: 'UANN', clickupUserId: '2' })
  const ask = (title: string, sourceRef: string | null, source = 'agent') =>
    db.addWaiting({
      title,
      direction: 'on-them',
      sourceRef,
      source,
      personId: ann.id,
      project: 'acme',
      allowDuplicate: true
    })
  const reviews = (since?: number) =>
    hqWaitingReviews(
      {
        pulseListInbox: (includeDone, filter) => db.listInbox({ ...filter, includeDone }),
        pulseAddInboxItem: (item) => db.addInboxItem(item),
        pulseGetSession: (id) => db.getSession(id),
        pulseRouter: () => db.router,
        pulseSetInboxCard: (id, item) => db.setInboxCard(id, item)
      },
      async () => ({
        key: 'acme-room',
        room: 'work',
        projects: ['acme'],
        repos: [],
        projectOfRepo: new Map(),
        placeProject: null,
        watchedLead: null,
        dmHistory: false
      }),
      since
    )
  const common = {
    listOpen: () => db.listWaitings({ status: 'open' }),
    reviews,
    mechanical: () => true,
    recordReply: db.recordWaitingReply.bind(db)
  }
  const task: ClickUpComment[] = [
    comment('q1', -5, 'Когда выгрузка?', '1'),
    comment('q2', -3, 'Когда доступ?', '1')
  ]
  const threads = new Map<string, ClickUpComment[]>()
  const click: HqClickUpWaitingDeps = {
    ...common,
    taskId: async () => 'task',
    clickUpUserId: () => '2',
    listComments: async () => task,
    listReplies: async (id) => threads.get(id) ?? [],
    viewer: async () => ({ id: '1', username: 'Owner', workspaceId: '123' })
  }
  const messages: SlackReadMessage[] = []
  const slack: HqSlackWaitingDeps = {
    ...common,
    now: () => now + 120_000,
    listTaken: () => db.listWaitings().filter((item) => !!item.replyTs),
    personSlackId: () => 'UANN',
    knownName: () => 'Ann',
    isAnswer: async () => {
      throw new Error('No model')
    },
    read: async (run) =>
      run({
        owner: 'UOWNER',
        history: async () => messages.filter((m) => !m.threadTs),
        replies: async (_channel, thread) => messages.filter((m) => m.threadTs === thread),
        dmChannel: async () => null,
        userName: async (id) => id,
        permalink: async (channel, ts) =>
          `https://acme.slack.com/archives/${channel}/p${ts.replace('.', '')}`
      })
  }
  return { db, ask, click, threads, task, slack, messages, reviews }
}

function comment(id: string, at: number, body: string, author = '2'): ClickUpComment {
  return {
    id,
    body,
    createdAt: now + at,
    author: { id: author, username: author === '2' ? 'Ann' : 'Guest', initials: null, color: null }
  }
}

function message(
  at: number,
  text: string,
  threadTs: string | null = null,
  user = 'UANN'
): SlackReadMessage {
  return { ts: stamp(at), user, text, threadTs, bot: false }
}

it('preserves both real sources for a reply under the wrong ClickUp question, even after the other closes', async () => {
  const { db, ask, click, threads } = setup()
  const first = ask('Выгрузка', 'clickup:task:q1')
  const second = ask('Доступ', 'clickup:task:q2')
  threads.set('q1', [comment('r', 50, 'По второму вопросу, доступ выдали')])
  expect(await pollHqClickUpWaitingReplies(click)).toBe(0)
  expect(db.getWaiting(first.id)?.reply).toBeNull()
  expect(db.getWaiting(second.id)?.reply).toBeNull()
  const inbox = db.listInbox()
  expect(inbox).toHaveLength(1)
  expect(readHqIntake(inbox[0].refId)).toMatchObject({
    ts: 'comment:r',
    permalink: 'https://app.clickup.com/t/task?comment=q1&threadedComment=r',
    waitingReview: [
      'https://app.clickup.com/t/task?comment=q2',
      'https://app.clickup.com/t/task?comment=q1'
    ]
  })
  const original = readHqIntake(inbox[0].refId)!
  expect(sameClickUpAccount(original, { id: '1', workspaceId: '123' })).toBe(true)
  expect(sameClickUpAccount(original, { id: '2', workspaceId: '123' })).toBe(false)
  expect(sameClickUpAccount(original, { id: '1', workspaceId: '456' })).toBe(false)
  click.listOpen = () => [first]
  expect(await pollHqClickUpWaitingReplies(click)).toBe(0)
  expect(await pollHqClickUpWaitingReplies({ ...click, mechanical: () => false })).toBe(0)
  expect(db.listInbox()).toHaveLength(1)
})

it('does not take over another ClickUp account’s open card or save a stale review', async () => {
  const { db, reviews } = setup()
  const item: HqIntake = {
    channel: 'clickup',
    ts: 'comment:q',
    threadTs: null,
    author: 'Ann',
    authorSlackId: null,
    venue: 'channel',
    text: 'Ready',
    at: now,
    permalink: 'https://app.clickup.com/t/acme?comment=q',
    sourceAccount: 'first',
    repoId: null,
    project: null,
    summary: '',
    links: [],
    files: []
  }
  db.addInboxItem({ ...hqIntakeBellItem(item), kind: 'hq-intake' })
  const before = db.listInbox()
  const review = { kind: 'ambiguous' as const, choices: [], why: 'Select a question' }
  await reviews().show({ ...item, sourceAccount: 'second' }, review, () => true)
  expect(db.listInbox()).toEqual(before)
  let active = true
  const pending = reviews().show(item, review, () => active)
  active = false
  await pending
  expect(db.listInbox()).toEqual(before)
})

it('matches two distinct task replies by subject and never by question number alone', async () => {
  const { db, ask, click, task } = setup()
  const first = ask('Выгрузка', 'clickup:task:q1')
  const second = ask('Доступ', 'clickup:task:q2')
  task.push(
    comment('a', 50, 'По второму вопросу, доступ выдали'),
    comment('b', 60, 'Выгрузка готова'),
    comment('c', 85_000, 'По первому вопросу, да')
  )
  expect(await pollHqClickUpWaitingReplies(click)).toBe(2)
  expect(db.getWaiting(first.id)?.reply).toBe('Выгрузка готова')
  expect(db.getWaiting(second.id)?.reply).toBe('По второму вопросу, доступ выдали')
  expect(db.listInbox().map((row) => row.dedupeKey)).toEqual(['hq-intake:clickup:comment:c'])
})

it('leaves independent questions and requests out of a ClickUp thread reply and attributes each sender separately', async () => {
  const { db, ask, click, threads } = setup()
  const waiting = ask('Выгрузка', 'clickup:task:q1')
  threads.set('q1', [
    comment('a', 10, '@Owner когда договор?'),
    comment('b', 20, 'Выгрузка готова. А договор подписан?'),
    comment('c', 30, '[@Guest](#user_mention#9) проверь выгрузку'),
    comment('d', 40, 'Я тоже проверил', '9')
  ])
  expect(await pollHqClickUpWaitingReplies(click)).toBe(1)
  expect(db.getWaiting(waiting.id)).toMatchObject({
    reply: 'Выгрузка готова. А договор подписан?',
    replyAuthor: 'Ann',
    replyAuthorId: '2',
    replyLink: 'https://app.clickup.com/t/task?comment=q1&threadedComment=b'
  })
  expect(db.listInbox().map((row) => readHqIntake(row.refId)?.author)).toEqual(['Guest'])
})

it('keeps the author and ID of each contribution in a manual ClickUp batch', async () => {
  const { db, ask, click, threads } = setup()
  const waiting = ask('Export', 'clickup:task:q1')
  threads.set('q1', [comment('a', 10, 'Ready'), comment('b', 20, 'Tested', '9')])
  expect(await pollHqClickUpWaitingReplies({ ...click, mechanical: () => false })).toBe(1)
  const answer = db.getWaiting(waiting.id)!
  expect(answer).toMatchObject({
    reply: 'Ann (2): Ready\n\nGuest (9): Tested',
    replyAuthor: null,
    replyAuthorId: null
  })
  expect(hqClickUpCardIds(answer.replyLink ?? null)).toEqual(['comment:b', 'comment:a'])
  expect(hqSameExternalMessage('https://app.clickup.com/t/task?comment=a', answer.replyLink!)).toBe(
    true
  )
  expect(
    hqSameExternalMessage('https://app.clickup.com/t/task?comment=q1', answer.replyLink!)
  ).toBe(false)
})

it('claims only answering Slack parts when a new request sits between updates', async () => {
  const { db, ask, slack, messages } = setup()
  const first = ask('Выгрузка', `slack:DANN001:${stamp(-200)}`)
  const second = ask('Доступ', `slack:DANN001:${stamp(-100)}`)
  messages.push(
    message(10, 'Выгрузка готова'),
    message(20, 'вот файл'),
    message(30, 'когда'),
    message(40, 'будет'),
    message(50, 'готово?'),
    message(60, 'Доступ выдали'),
    message(70, 'Подпишешь договор?')
  )
  expect(await pollHqSlackWaitingReplies(slack)).toBe(2)
  expect(db.getWaiting(first.id)).toMatchObject({
    reply: 'Ann: Выгрузка готова\nAnn: вот файл',
    replyParts: [stamp(10), stamp(20)]
  })
  expect(db.getWaiting(second.id)).toMatchObject({
    reply: 'Ann: Доступ выдали',
    replyTs: stamp(60)
  })
  expect(db.listInbox()).toEqual([])
  expect(await pollHqSlackWaitingReplies(slack)).toBe(0)
})

it('keeps a new Slack question visible beside an answer and ignores thanks, requests and messages addressed elsewhere', async () => {
  const { db, ask, slack, messages } = setup()
  const waiting = ask('Выгрузка', null, `slack:DANN001:${stamp(-200)}`)
  messages.push(
    message(10, 'Спасибо'),
    message(20, 'Когда договор?'),
    message(30, 'Пришли договор'),
    message(40, '<@UOTHER> готово')
  )
  expect(await pollHqSlackWaitingReplies(slack)).toBe(0)
  expect(db.getWaiting(waiting.id)?.reply).toBeNull()
  const draft = {
    channel: 'DANN001',
    ts: stamp(20),
    threadTs: null,
    venue: 'dm' as const,
    author: 'Ann',
    authorSlackId: 'UANN',
    text: 'Когда договор?',
    at: now + 20,
    links: [],
    files: [],
    permalink: null
  }
  expect(
    answersWaiting(draft, [
      { channel: draft.channel, ts: stamp(5), authorSlackId: 'UANN', at: now + 5 }
    ])
  ).toBe(false)
})

it('keeps a fast Slack answer after its verified send, and asks before changing channels or authors', async () => {
  const { db, ask, slack, messages } = setup()
  const waiting = ask('Выгрузка', `slack:DANN001:${stamp(-200)}`)
  const other = ask('Доступ', 'clickup:task:q2')
  slack.listOpen = () => [{ ...waiting, sentAt: now - 200 }, other]
  messages.push(
    message(-100, 'Выгрузка готова'),
    message(10, 'Доступ выдали'),
    message(20, 'Выгрузка готова', stamp(-200), 'UGUEST')
  )
  expect(await pollHqSlackWaitingReplies(slack)).toBe(1)
  expect(db.getWaiting(waiting.id)?.replyTs).toBe(stamp(-100))
  expect(db.getWaiting(other.id)?.reply).toBeNull()
  expect(db.listInbox()).toHaveLength(2)
})

it('distinguishes a request from a mixed answer or a quoted question', () => {
  expect(hqReplySpeech('Пришли договор')).toBe('question')
  expect(hqReplySpeech('Okay. Cancel the order')).toBe('question')
  expect(hqReplySpeech('Когда релиз?')).toBe('question')
  expect(hqReplySpeech('Да, а когда релиз?')).toBe('mixed')
  expect(hqReplySpeech('> Когда релиз?\nВ пятницу')).toBe('answer')
  expect(hqReplySpeech('И тебе спасибо! Дай знать, если что-то надо')).toBeNull()
  expect(hqReplySpeech('Готово, дай знать если что')).toBe('answer')
  expect(hqReplySpeech('Дай знать, когда релиз')).toBe('question')
  expect(hqReplySpeech('No problem.')).toBe('answer')
  expect(hqReplySpeech('Не за что!')).toBeNull()
  expect(hqReplySpeech('))')).toBeNull()
})

it('reads the task a mixed reply names after its courtesy opener', () => {
  const { ask } = setup()
  const waiting = ask('Is DEV-456 done?', 'slack:C1:1792600000.000100')
  const read = (id: string) =>
    hqReplyIntent(`Не за что! Готово ${id}. Когда релиз?`, 'UANN', [
      { waiting, recipient: 'UANN', place: 'thread' }
    ])?.kind
  expect([read('DEV-456'), read('DEV-123')]).toEqual(['mixed', 'ambiguous'])
})

it('keeps the ClickUp Chat question in source and chooses the matching recipient in the actual chat', async () => {
  const { db, ask, click } = setup()
  const first = ask('Выгрузка', null, 'clickup:chat:dm-1:q1')
  const second = ask('Доступ', 'clickup:chat:dm-1:q2')
  const chatMessage = (
    id: string,
    delta: number,
    text: string,
    author = '2',
    parentId: string | null = null
  ) => ({
    ...comment(id, delta, text, author),
    createdAt: now + delta,
    editedAt: null,
    parentId
  })
  click.chat = async (ref) => ({
    direct: true,
    question: chatMessage(
      ref.messageId!,
      -100,
      ref.messageId === 'q1' ? 'Когда выгрузка?' : 'Когда доступ?',
      '1'
    ),
    messages: [
      chatMessage('a', -50, 'Выгрузка готова. А когда доступ?'),
      chatMessage('b', 10, 'Когда подпишешь договор?'),
      chatMessage('c', 20, 'Доступ выдали', '9', 'q2')
    ]
  })
  expect(await pollHqClickUpWaitingReplies(click)).toBe(1)
  expect(db.getWaiting(first.id)).toMatchObject({
    reply: 'Выгрузка готова. А когда доступ?',
    replyAuthorId: '2',
    replyLink: 'https://app.clickup.com/123/chat/r/dm-1/t/a'
  })
  expect(db.getWaiting(second.id)?.reply).toBeNull()
  expect(db.listInbox().map((item) => item.dedupeKey)).toEqual(['hq-intake:clickup:chat:dm-1:c'])
  const previous = click.chat
  click.chat = async (...args) => {
    const read = await previous(...args)
    read.messages.push(
      chatMessage('owner', 30, 'Спасибо', '1'),
      chatMessage('d', 40, 'Доступ выдали')
    )
    return read
  }
  expect(await pollHqClickUpWaitingReplies(click)).toBe(1)
  expect(db.getWaiting(second.id)?.replyLink).toBe('https://app.clickup.com/123/chat/r/dm-1/t/d')
})

it('retains the authors and source IDs when a held ClickUp message leaves the next read', () => {
  const { db, ask } = setup()
  const waiting = ask('Export', 'clickup:task:q1')
  const link = 'https://app.clickup.com/t/task?comment='
  const part = (id: string, delta: number, authorId: string, author: string) =>
    db.recordWaitingReply(waiting.id, {
      text: id,
      author,
      authorId,
      ts: stamp(delta),
      parts: [stamp(delta)],
      link: link + id,
      keepUnread: true
    })
  part('a', 10, '2', 'Ann')
  part('b', 20, '2', 'Ann')
  part('c', 30, '9', 'Guest')
  db.markWaitingReplyDelivered(waiting.id, stamp(10))
  expect(db.getWaiting(waiting.id)).toMatchObject({
    reply: 'Ann (2): b\n\nGuest (9): c',
    replyAuthor: null,
    replyAuthorId: null,
    replyLink: `${link}c&also=b`
  })
})

it('saves a manual card without exposing a lone candidate from another room', async () => {
  const { db, ask, reviews } = setup()
  const waiting = ask('Private question', 'clickup:task:secret')
  db.noteSessions([
    {
      sessionId: 'outside',
      address: 'private/chat',
      agent: null,
      worktreeId: null,
      project: 'acme',
      workspace: 'personal',
      state: 'working',
      contextPct: null,
      parentSessionId: null,
      taskRef: 'DEV-123',
      at: now
    }
  ])
  await reviews().show(
    {
      channel: 'clickup',
      ts: 'comment:new',
      threadTs: null,
      author: 'Ann',
      authorSlackId: null,
      venue: 'channel',
      text: 'Ready',
      at: now,
      permalink: 'https://app.clickup.com/t/task?comment=new'
    },
    {
      kind: 'ambiguous',
      why: 'Confirm the question',
      choices: [{ ...waiting, agentSessionId: 'outside' }]
    }
  )
  const [item] = db.listInbox()
  const card = readHqIntake(item.refId)
  expect(card).toMatchObject({ sourceScope: 'acme-room', waitingReview: [], text: 'Ready' })
  expect(card?.route).toBeUndefined()
  expect(JSON.stringify(item)).not.toMatch(/private|secret|outside/i)
  expect(reviews().held('clickup', 'comment:new')).toBe(true)
})

it('keeps the original key and every message when the middle of an open DM needs review', async () => {
  const { db, reviews } = setup()
  const head: HqIntake = {
    channel: 'DANN001',
    ts: stamp(0),
    threadTs: null,
    author: 'Ann',
    authorSlackId: 'UANN',
    venue: 'dm',
    at: now,
    text: 'Export\nReady\nSee attached',
    links: [],
    files: ['report.csv'],
    permalink: null,
    via: 'mention',
    directRequest: true,
    repoId: null,
    project: null,
    summary: '',
    more: [stamp(100), stamp(200)]
  }
  db.addInboxItem({ ...hqIntakeBellItem(head), kind: 'hq-intake' })
  const view = reviews()
  await view.show(
    {
      channel: head.channel,
      ts: stamp(100),
      threadTs: null,
      author: head.author,
      authorSlackId: head.authorSlackId,
      venue: 'dm',
      at: now + 100,
      text: 'Ready',
      permalink: null
    },
    { kind: 'ambiguous', choices: [], why: 'Choose the question' }
  )
  const [row] = db.listInbox()
  expect(row.dedupeKey).toBe(hqIntakeKey(head))
  expect(readHqIntake(row.refId)).toMatchObject({
    ts: head.ts,
    text: head.text,
    files: head.files,
    more: head.more,
    waitingReview: []
  })
  for (const ts of [head.ts, ...head.more!]) {
    expect(view.held(head.channel, ts)).toBe(true)
    expect(reviews().held(head.channel, ts)).toBe(true)
  }
})

function dmPart(delta: number, text: string): HqIntake {
  return {
    channel: 'DANN001',
    ts: stamp(delta),
    threadTs: null,
    author: 'Ann',
    authorSlackId: 'UANN',
    venue: 'dm',
    at: now + delta,
    dmSeenAt: now + delta + 1,
    text,
    links: [],
    files: [],
    permalink: `https://acme.slack.com/archives/DANN001/p${stamp(delta).replace('.', '')}`,
    via: 'mention',
    directRequest: true,
    repoId: null,
    project: null,
    summary: ''
  }
}

it.each(['structured', 'legacy'])(
  'forwards each overlapping DM part once from a %s card',
  async (format) => {
    const { db, ask, messages, slack, reviews } = setup()
    ask('Export', `slack:DANN001:${stamp(-200)}`)
    ask('Access', `slack:DANN001:${stamp(-100)}`)
    const first = dmPart(0, 'Details')
    const second = { ...dmPart(10, 'Ready\nconfirmed'), files: ['report.csv'] }
    const third = { ...dmPart(20, 'Confirmed'), links: ['https://acme.example/report'] }
    const head = hqJoinDm([first, second, third])
    if (format === 'legacy') {
      delete head.dmParts
    }
    db.addInboxItem({ ...hqIntakeBellItem(head), kind: 'hq-intake' })
    messages.push(
      {
        ...message(30, 'Confirmed [file: final.csv]'),
        fileShare: { text: 'Confirmed', files: ['final.csv'] }
      },
      {
        ...message(20, 'Confirmed [file: notes.csv]'),
        fileShare: { text: third.text, files: ['notes.csv'] }
      },
      message(10, second.text)
    )
    expect(await pollHqSlackWaitingReplies(slack)).toBe(0)
    const rows = db.listInbox()
    expect(rows).toHaveLength(1)
    expect(rows[0].dedupeKey).toBe(hqIntakeKey(first))
    const card = readHqIntake(rows[0].refId)!
    expect(card).toMatchObject({
      ts: first.ts,
      more: [second.ts, third.ts, stamp(30)],
      lastAt: now + 30,
      text: 'Details\nReady\nconfirmed\nConfirmed\nConfirmed',
      links: third.links,
      files: ['report.csv', 'notes.csv', 'final.csv'],
      permalink: first.permalink
    })
    if (format === 'structured') {
      expect(hqDmParts(card)).toMatchObject([
        { ts: first.ts, text: first.text, permalink: first.permalink },
        { ts: second.ts, text: second.text, files: second.files, dmSeenAt: second.dmSeenAt },
        {
          ts: third.ts,
          text: third.text,
          links: third.links,
          files: ['notes.csv'],
          permalink: third.permalink
        },
        {
          ts: stamp(30),
          text: 'Confirmed',
          files: ['final.csv'],
          permalink: dmPart(30, 'Confirmed').permalink
        }
      ])
    }
    expect(hqIntakePrompt(card, { projectName: null, note: '' }).split('"""')[1]).toBe(
      '\nDetails\nReady\nconfirmed\nConfirmed\nConfirmed\n'
    )
    const reread = reviews(now + 10)
    expect([0, 10, 20, 30].every((at) => reread.held(first.channel, stamp(at)))).toBe(true)
    messages.splice(1)
    expect(await pollHqSlackWaitingReplies(slack)).toBe(0)
    expect(db.listInbox()).toEqual(rows)
    expect(db.intake.finishDirectSend(rows[0].id, head)).toBe(true)
    const unsent = db.listInbox()
    expect(unsent).toHaveLength(1)
    expect(readHqIntake(unsent[0].refId)).toMatchObject({
      ts: stamp(30),
      text: 'Confirmed',
      files: ['final.csv'],
      links: [],
      permalink: dmPart(30, 'Confirmed').permalink
    })
  }
)

it('keeps a new topic visible when the first part of its batch was just held for review', async () => {
  const { db, ask, messages, slack } = setup()
  ask('Export', `slack:DANN001:${stamp(-200)}`)
  ask('Access', `slack:DANN001:${stamp(-100)}`)
  const head = hqJoinDm([dmPart(0, 'Details'), dmPart(10, 'Ready'), dmPart(20, 'Separately, yes')])
  db.addInboxItem({ ...hqIntakeBellItem(head), kind: 'hq-intake' })
  messages.push(message(10, 'Ready'), message(20, 'Separately, yes'), message(30, 'Confirmed'))
  expect(await pollHqSlackWaitingReplies(slack)).toBe(0)
  const cards = db.listInbox().map((item) => readHqIntake(item.refId)!)
  expect(cards.map((card) => card.text).sort()).toEqual([
    'Confirmed',
    'Details\nReady\nSeparately, yes'
  ])
  expect(cards.flatMap((card) => [card.ts, ...(card.more ?? [])]).sort()).toEqual(
    [0, 10, 20, 30].map(stamp)
  )
})

it('does not deliver an earlier answer also included in a later review card', async () => {
  const { db, ask, messages, slack } = setup()
  const waiting = ask('Export', `slack:DANN001:${stamp(-200)}`)
  ask('Access', `slack:DANN001:${stamp(-100)}`)
  const head = hqJoinDm([dmPart(10, 'Export ready'), dmPart(20, 'Separately, yes')])
  db.addInboxItem({ ...hqIntakeBellItem(head), kind: 'hq-intake' })
  messages.push(message(10, 'Export ready'), message(20, 'Separately, yes'))
  expect(await pollHqSlackWaitingReplies(slack)).toBe(0)
  expect(db.getWaiting(waiting.id)?.reply).toBeNull()
  expect(readHqIntake(db.listInbox()[0].refId)?.waitingReview).toHaveLength(2)
})
