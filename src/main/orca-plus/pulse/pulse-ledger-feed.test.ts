import { afterEach, describe, expect, it } from 'vitest'
import type { HqLedgerSignal } from '../../../shared/hq-ledger'
import { hqLedgerSignalOfCard } from '../../../shared/hq-ledger-from-inbox'
import { PulseDb } from './pulse-db'

const open: PulseDb[] = []
let tick = 0
function openDb(): PulseDb {
  let id = 0
  tick = 1_000_000
  const db = new PulseDb(':memory:', { now: () => tick, newId: () => `id-${++id}` })
  open.push(db)
  return db
}
afterEach(() => {
  for (const db of open.splice(0)) {
    db.close()
  }
})

const THREAD = 'slack:C0123HUBXY:1700000000.000100'
function signal(over: Partial<HqLedgerSignal>): HqLedgerSignal {
  return {
    key: THREAD,
    ts: '1700000001.000000',
    at: tick + 1,
    author: 'Ann',
    authorId: 'U_ANN',
    fromOwner: false,
    text: 'hi',
    link: null,
    reader: 'slack-mention',
    forOwner: true,
    project: null,
    title: 'Thread',
    ...over
  }
}

describe('ledger feed', () => {
  it('lists the window’s conversations with their messages and places every waiting', () => {
    const db = openDb()
    const asked = db.addWaiting({
      direction: 'on-them',
      title: 'Mark 37 pairs',
      source: 'slack',
      sourceRef:
        'https://acme.slack.com/archives/C0123HUBXY/p1700000000000100?thread_ts=1700000000.000100'
    })
    const elsewhere = db.addWaiting({
      direction: 'on-them',
      title: 'Review',
      source: 'clickup',
      sourceRef: 'https://app.clickup.com/t/31632516/DEV-1'
    })
    db.ingestLedgerSignal(signal({ fromOwner: true, author: 'Owner', text: 'Mark them?' }))
    db.ingestLedgerSignal(signal({ ts: '1700000002.000000', text: 'Done', at: tick + 2 }))

    const feed = db.listLedgerFeed(tick - 1)
    expect(feed.waitingPlaces).toEqual({ [asked.id]: THREAD, [elsewhere.id]: 'clickup:DEV-1' })
    expect(feed.conversations).toEqual([
      expect.objectContaining({
        key: THREAD,
        messages: [
          expect.objectContaining({ direction: 'out', text: 'Mark them?' }),
          expect.objectContaining({ direction: 'in', author: 'Ann', text: 'Done' })
        ]
      })
    ])
    // Why: a conversation older than the window stays while a waiting of the window lives in it.
    expect(db.listLedgerFeed(tick + 100).conversations.map((c) => c.key)).toEqual([THREAD])
  })

  it('keeps the owner’s project for the thread and gives a channel’s new threads the same', () => {
    const db = openDb()
    db.ingestLedgerSignal(signal({}))
    db.setLedgerProject(THREAD, 'hub')
    db.ingestLedgerSignal(signal({ key: 'slack:C0123HUBXY:1700000009.000100', ts: '1700000009.1' }))
    // A DM spans every project: no rule for its other talks.
    db.ingestLedgerSignal(signal({ key: 'slack:D0ANN:1700000000.1', ts: '1700000000.1' }))
    db.setLedgerProject('slack:D0ANN:1700000000.1', 'hub')
    db.ingestLedgerSignal(
      signal({ key: 'slack:D0ANN:1800000000.1', ts: '1800000000.1', at: tick + 1e9 })
    )

    const rows = db.listLedgerFeed(0).conversations
    expect(rows.map((row) => [row.key, row.project, row.projectHow])).toEqual([
      [THREAD, 'hub', 'owner'],
      ['slack:C0123HUBXY:1700000009.000100', 'hub', 'rule'],
      ['slack:D0ANN:1700000000.1', 'hub', 'owner'],
      ['slack:D0ANN:1800000000.1', null, null]
    ])
  })

  it('gives an MR’s repo the owner’s project, so its new MRs take it (hq-ledger-sources)', () => {
    const db = openDb()
    db.ingestLedgerSignal(signal({ key: 'gitlab:acme/app!1', ts: 'todo:1' }))
    db.setLedgerProject('gitlab:acme/app!1', 'hub')
    db.ingestLedgerSignal(signal({ key: 'gitlab:acme/app!2', ts: 'todo:2' }))
    db.ingestLedgerSignal(signal({ key: 'gitlab:acme/other!2', ts: 'todo:3' }))

    const rows = db.listLedgerFeed(0).conversations
    expect(rows.map((row) => [row.key, row.project, row.projectHow])).toEqual([
      ['gitlab:acme/app!1', 'hub', 'owner'],
      ['gitlab:acme/app!2', 'hub', 'rule'],
      ['gitlab:acme/other!2', null, null]
    ])
  })
})

describe('ledger-only places in the feed (hq-ledger-sources)', () => {
  it('lists an MR or a mail thread waiting on the owner however old, the rest by the window', () => {
    const db = openDb()
    const old = tick - 30 * 24 * 60 * 60_000
    db.ingestLedgerSignal(signal({ key: 'gitlab:acme/app!7', ts: 'todo:1', at: old }))
    db.ingestLedgerSignal(signal({ key: 'gmail:t1', ts: 'm1', at: old }))
    db.ingestLedgerSignal(signal({ key: 'gmail:t2', ts: 'm2', at: old, forOwner: false }))
    db.ingestLedgerSignal(signal({ key: 'slack:C0123HUBXY:1.2', ts: '1.2', at: old }))
    db.ingestLedgerSignal(signal({ key: 'gitlab:acme/app!8', ts: 'todo:2', at: old }))
    db.closeLedgerConversation('gitlab:acme/app!8')

    expect(db.listLedgerFeed(tick - 60_000).conversations.map((row) => row.key)).toEqual([
      'gitlab:acme/app!7',
      'gmail:t1'
    ])
  })
})

describe('closing a conversation (hq-ledger-sources)', () => {
  const MR = 'gitlab:acme/app!7'
  it('closes the owner’s move or news, never a wait, and lists a reader’s open places', () => {
    const db = openDb()
    db.ingestLedgerSignal(signal({ key: MR, ts: 'todo:1', reader: 'gitlab-todos' }))
    db.ingestLedgerSignal(
      signal({ key: 'gmail:t1', ts: 'm1', reader: 'gmail-letters', forOwner: false })
    )
    expect(db.listLedgerOpenKeys('gitlab-todos')).toEqual([MR])
    expect(db.listLedgerOpenKeys('gmail-letters')).toEqual(['gmail:t1'])

    expect(db.closeLedgerConversation(MR)).toBe(true)
    expect(db.closeLedgerConversation(MR)).toBe(false)
    expect(db.listLedgerOpenKeys('gitlab-todos')).toEqual([])
    expect(db.listLedgerConversations().map((row) => [row.key, row.state])).toEqual([
      [MR, 'done'],
      ['gmail:t1', 'fyi']
    ])

    db.addWaiting({ direction: 'on-them', title: 'Review !7', source: 'gitlab', sourceRef: MR })
    db.ingestLedgerSignal(signal({ key: MR, ts: 'out:1', fromOwner: true, at: tick + 5 }))
    expect(db.closeLedgerConversation(MR)).toBe(false)
  })
})

describe('MR comments beside to-dos (T14)', () => {
  const MR = 'gitlab:acme/app!7'
  it('keeps an MR open for its comment when the to-do reader would close it', () => {
    const db = openDb()
    db.ingestLedgerSignal(signal({ key: MR, ts: 'todo:1', reader: 'gitlab-todos', at: tick + 1 }))
    expect(db.listLedgerOpenKeys('gitlab-todos')).toEqual([MR])
    db.ingestLedgerSignal(
      signal({ key: MR, ts: 'note:9', reader: 'gitlab-mr-notes', at: tick + 2 })
    )
    expect(db.listLedgerOpenKeys('gitlab-todos')).toEqual([])
    expect(db.listLedgerOpenKeys('gitlab-mr-notes')).toEqual([MR])
  })

  it('gives a conversation a chat only when none holds it', () => {
    const db = openDb()
    db.ingestLedgerSignal(signal({ key: 'clickup:DEV-1', ts: 'comment:1', reader: 'clickup-api' }))
    db.setConversationChatIfNone('clickup:DEV-1', 'chat-a')
    db.setConversationChatIfNone('clickup:DEV-1', 'chat-b')
    const row = db.listLedgerFeed(0).conversations.find((c) => c.key === 'clickup:DEV-1')
    expect(row?.sessionId).toBe('chat-a')
    // Codex 02.12: a chat set here may be a branch guess — it does not prove who made the MR.
    expect(db.conversationWriterOf('clickup:DEV-1', 'https://')).toBeNull()
  })

  it('names the chat that posted on the MR itself, not a forward or a chat set on it (Codex 02.12)', () => {
    const db = openDb()
    const key = 'gitlab:acme/app!7'
    const url = 'https://gitlab.com/acme/app/-/merge_requests/7'
    db.ingestLedgerSignal(signal({ key, ts: 'note:1', reader: 'gitlab-mr-notes' }))
    db.setConversationChatIfNone(key, 'chat-guess')
    // A forward into a chat is an out message with that chat and no link.
    db.ingestLedgerSignal(
      signal({ key, ts: 'sent:2', fromOwner: true, sessionId: 'chat-guess', link: null, at: 2 })
    )
    expect(db.conversationWriterOf(key, `${url}#`)).toBeNull()
    // The same path on another GitLab host is another MR.
    db.ingestLedgerSignal(
      signal({
        key,
        ts: 'note:3',
        fromOwner: true,
        sessionId: 'chat-elsewhere',
        link: 'https://git.acme.example/acme/app/-/merge_requests/7#note_3',
        at: 3
      })
    )
    expect(db.conversationWriterOf(key, `${url}#`)).toBeNull()
    db.ingestLedgerSignal(
      signal({
        key,
        ts: 'note:4',
        fromOwner: true,
        sessionId: 'chat-made-it',
        link: `${url}#note_4`,
        at: 4
      })
    )
    expect(db.conversationWriterOf(key, `${url}#`)).toBe('chat-made-it')
  })
})

describe('ledger states the feed relies on (Codex, 30.10)', () => {
  const stateOf = (db: PulseDb, key = THREAD): string | undefined =>
    db.listLedgerConversations().find((row) => row.key === key)?.state

  it('settles a conversation whose waiting closes with no word from the person, and a new message raises it again', () => {
    const db = openDb()
    const asked = db.addWaiting({
      direction: 'on-them',
      title: 'Mark 37 pairs',
      source: 'slack',
      sourceRef: THREAD
    })
    // Why: the person's request came before the owner's side asked; nothing came after.
    db.ingestLedgerSignal(signal({ text: 'Can you mark 37 pairs?', at: tick - 5 }))
    expect(stateOf(db)).toBe('you')
    db.closeWaiting(asked.id, 'resolved', 'Close waiting')
    expect(stateOf(db)).toBe('done')
    db.ingestLedgerSignal(signal({ ts: '1700000005.000000', text: 'One more thing', at: tick + 5 }))
    expect(stateOf(db)).toBe('you')
  })

  it('keeps a newer request when the waiting it followed is closed (Codex, 31.10)', () => {
    const db = openDb()
    const asked = db.addWaiting({
      direction: 'on-them',
      title: 'Mark 37 pairs',
      source: 'slack',
      sourceRef: THREAD
    })
    db.ingestLedgerSignal(signal({ text: 'Done' }))
    db.ingestLedgerSignal(
      signal({ ts: '1700000003.000000', text: 'Also, can you check 12 more?', at: tick + 3 })
    )
    db.closeWaiting(asked.id, 'resolved', 'Close waiting')
    expect(stateOf(db)).toBe('you')
  })

  it("keeps the person's answer on the owner after a chat closes its waiting (owner, 04.11)", () => {
    const db = openDb()
    const asked = db.addWaiting({
      direction: 'on-them',
      title: 'Mark 37 pairs',
      source: 'slack',
      sourceRef: THREAD
    })
    db.ingestLedgerSignal(signal({ text: 'Working on it' }))
    db.ingestLedgerSignal(signal({ ts: '1700000003.000000', text: 'Done', at: tick + 3 }))
    db.recordWaitingReply(asked.id, { ts: '1700000003.000000', text: 'Done', author: 'Ann' })
    db.closeWaiting(asked.id, 'resolved', 'Close waiting')
    expect(stateOf(db)).toBe('you')
  })

  it('does not let a late guess raise a conversation the owner already answered', () => {
    const db = openDb()
    const first = db.ingestLedgerSignal(signal({ forOwner: false, text: 'fyi: deploy at 5' }))
    db.ingestLedgerSignal(
      signal({ ts: '1700000002.000000', fromOwner: true, author: 'Owner', at: tick + 2 })
    )
    db.setLedgerGuess(first.conversationId, {
      project: 'hub',
      how: 'model',
      state: 'you',
      gist: 'Deploy'
    })
    expect(stateOf(db)).toBe('fyi')
    // The guess still raises a talk whose newest message is the person's.
    db.ingestLedgerSignal(
      signal({ ts: '1700000003.000000', forOwner: false, text: 'and?', at: tick + 3 })
    )
    db.setLedgerGuess(first.conversationId, {
      project: null,
      how: 'model',
      state: 'you',
      gist: null
    })
    expect(stateOf(db)).toBe('you')
  })

  it('reads a card the owner already handled as waiting on nobody', () => {
    const lookups = { waitingRef: () => null, personAuthorId: () => null }
    const card = {
      kind: 'hq-intake',
      title: 'Ann: hi',
      createdAt: tick,
      refId: JSON.stringify({ channel: 'C0123HUBXY', ts: '1700000000.000100', author: 'Ann' })
    }
    expect(hqLedgerSignalOfCard(card, lookups)?.forOwner).toBe(true)
    expect(hqLedgerSignalOfCard({ ...card, doneAt: tick }, lookups)?.forOwner).toBe(false)
  })
})

describe('«Send to chat» leaves its line (T14)', () => {
  it('records the send as the owner’s side, so the next send carries only what came after', () => {
    const db = openDb()
    const MR = 'gitlab:acme/app!9'
    db.ingestLedgerSignal(signal({ key: MR, ts: 'note:1', reader: 'gitlab-mr-notes', text: 'A' }))
    db.ingestLedgerSignal(
      signal({
        key: MR,
        ts: 'sent:1',
        reader: 'hq-send-to-chat',
        fromOwner: true,
        forOwner: false,
        author: null,
        authorId: null,
        text: 'Sent to chat «W · x»',
        at: tick + 2,
        sessionId: 'chat-1'
      })
    )
    expect(db.closeLedgerConversation(MR)).toBe(true)
    db.ingestLedgerSignal(
      signal({ key: MR, ts: 'note:2', reader: 'gitlab-mr-notes', text: 'B', at: tick + 3 })
    )
    const row = db.listLedgerFeed(0).conversations.find((c) => c.key === MR)
    expect(row?.state).toBe('you')
    expect(row?.sessionId).toBe('chat-1')
    expect(row?.messages.map((m) => [m.direction, m.text])).toEqual([
      ['in', 'A'],
      ['out', 'Sent to chat «W · x»'],
      ['in', 'B']
    ])
  })

  it('brings the card back for a comment read late with a time before the send', () => {
    const db = openDb()
    const MR = 'gitlab:acme/app!10'
    db.ingestLedgerSignal(signal({ key: MR, ts: 'note:1', reader: 'gitlab-mr-notes', at: 100 }))
    // Why 101: the RPC stamps the line just after the newest comment sent.
    db.ingestLedgerSignal(
      signal({
        key: MR,
        ts: 'sent:1',
        reader: 'hq-send-to-chat',
        fromOwner: true,
        forOwner: false,
        text: 'Sent to chat «W · x»',
        at: 101,
        sessionId: 'chat-1'
      })
    )
    expect(db.closeLedgerConversation(MR)).toBe(true)
    db.ingestLedgerSignal(signal({ key: MR, ts: 'note:2', reader: 'gitlab-mr-notes', at: 150 }))
    const row = db.listLedgerFeed(0).conversations.find((c) => c.key === MR)
    expect(row?.state).toBe('you')
    expect(row?.messages.at(-1)?.text).toBe('hi')
  })
})

describe('a DM’s project from routing.yaml (hq-dm-default-project)', () => {
  const rows = (db: PulseDb) =>
    db.listLedgerFeed(0).conversations.map((row) => [row.key, row.project, row.projectHow])
  const later = (n: number) => tick + n * 1e9

  it('beats the sending chat’s project and a waiting’s; the owner’s pick and other places stay', () => {
    const db = openDb()
    expect(db.replaceLedgerDmRules([{ slackUserId: 'U_ANN', project: 'HQ' }])).toBe(true)
    expect(db.replaceLedgerDmRules([{ slackUserId: 'U_ANN', project: 'HQ' }])).toBe(false)
    // Ann writes first; later a chat of «hub» writes to her; a question asked in her DM is answered.
    db.ingestLedgerSignal(signal({ key: 'slack:D0ANN:1.1', ts: '1.1' }))
    db.ingestLedgerSignal(
      signal({
        key: 'slack:D0ANN:2.1',
        ts: '2.1',
        at: later(1),
        fromOwner: true,
        authorId: 'U_OWNER',
        project: 'hub'
      })
    )
    const ann = db.upsertPerson({ name: 'Ann', slackUserId: 'U_ANN' })
    db.addWaiting({
      direction: 'on-them',
      title: 'Mark 37 pairs',
      personId: ann.id,
      source: 'slack',
      sourceRef: 'slack:D0ANN:3.1',
      project: 'hub'
    })
    db.ingestLedgerSignal(signal({ key: 'slack:D0ANN:3.1', ts: '3.2', at: later(2) }))
    // Bob has no rule; Ann in a channel neither.
    db.ingestLedgerSignal(
      signal({ key: 'slack:D0BOB:4.1', ts: '4.1', authorId: 'U_BOB', project: 'hub' })
    )
    db.ingestLedgerSignal(signal({ key: THREAD, ts: '5.1' }))
    // The owner moves Ann's first talk; her next line there keeps his pick.
    db.setLedgerProject('slack:D0ANN:1.1', 'hub')
    db.ingestLedgerSignal(signal({ key: 'slack:D0ANN:1.1', ts: '1.2', at: tick + 2 }))

    expect(rows(db)).toEqual(
      expect.arrayContaining([
        ['slack:D0ANN:1.1', 'hub', 'owner'],
        ['slack:D0ANN:2.1', 'HQ', 'rule'],
        ['slack:D0ANN:3.1', 'HQ', 'rule'],
        ['slack:D0BOB:4.1', 'hub', 'rule'],
        [THREAD, null, null]
      ])
    )
  })

  it('moves a DM talk that started before the rule on its next line', () => {
    const db = openDb()
    db.ingestLedgerSignal(signal({ key: 'slack:D0ANN:1.1', ts: '1.1', project: 'hub' }))
    db.replaceLedgerDmRules([{ slackUserId: 'U_ANN', project: 'HQ' }])
    db.ingestLedgerSignal(signal({ key: 'slack:D0ANN:1.1', ts: '1.2', at: tick + 2 }))
    expect(rows(db)).toEqual([['slack:D0ANN:1.1', 'HQ', 'rule']])
  })
})
