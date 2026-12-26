import { afterEach, describe, expect, it, vi } from 'vitest'
import { hqFoldDmBursts } from '../../shared/hq-dm-burst'
import { hqDmOwnerTalk } from '../../shared/hq-dm-owner-talk'
import { outgoingSentContext } from '../../shared/outgoing-approval/outgoing-sent-context'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { readSlackRequests } from './slack-intake-search'
import { slackRequest } from './slack-request'

vi.mock('./slack-request', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  slackRequest: vi.fn()
}))

const CHANNEL = 'D0ANN00002'
const BODY = 'Ann, the **export** is [ready](https://acme.example/x) \u2014 check the totals?'
const SEEN = 'Ann, the *export* is <https://acme.example/x|ready> \u2014 check the totals?'

let db: PulseDb
afterEach(() => db.close())

/** The owner approved BODY to Ann; nothing is known yet of where it landed. */
function approve(): number {
  db = new PulseDb(':memory:')
  const { record } = db.addDraft({
    kind: 'message',
    target: 'U0ANN00001',
    title: 'Slack',
    body: BODY,
    source: 'outgoing-gate',
    sourceRef: null,
    fingerprint: 'gate:s1:t1'
  })
  db.decideDraft(record.id, 'approved')
  return Date.now()
}

async function read(at: number, text: string) {
  const ts = `${Math.floor(at / 1000)}.900000`
  const reply = `${Math.floor(at / 1000) + 60}.000100`
  const row = (user: string, stamp: string, said: string) => ({
    channel: { id: CHANNEL },
    user,
    ts: stamp,
    text: said
  })
  vi.mocked(slackRequest).mockResolvedValue({
    messages: {
      matches: [row('UANN', reply, 'Is it final?'), row('UOWNER', ts, text)],
      paging: { pages: 1 }
    }
  })
  const drafts = await readSlackRequests({
    token: 't',
    owner: 'UOWNER',
    since: at - 60_000,
    name: async () => 'Ann',
    isBot: async () => false,
    direct: () => true,
    state: {
      windows: new Map(),
      partial: () => {},
      ours: (message) => db.router.ourSend(message)
    }
  })
  return { drafts, ts }
}

describe('a message our chat sent as the owner', () => {
  it('our own message without a footer raises no card', async () => {
    const at = approve()
    // The poll sees it before its send is recorded.
    const before = await read(at, SEEN)
    expect(before.drafts.map((draft) => draft.authorSlackId)).toEqual(['UANN'])
    const line = before.drafts[0].talk?.find((said) => said.ts === before.ts)
    expect(line).toMatchObject({ mine: true })
    expect(line?.hand).toBeUndefined()
    // Not the owner talking himself: Ann's answer goes the usual way, to the chat.
    expect(hqDmOwnerTalk(before.drafts, before.drafts[0].talk, at + 120_000)).toBeNull()

    db.recordAgentSend({
      key: `slack:${CHANNEL}:${before.ts}`,
      ts: before.ts,
      at,
      text: BODY,
      link: null,
      title: 'Export',
      project: null,
      sessionId: 'chat-1',
      call: { sessionId: 's1', toolUseId: 't1' }
    })
    const after = await read(at, SEEN)
    expect(after.drafts[0].talk?.find((said) => said.ts === before.ts)?.hand).toBeUndefined()
  })

  it('what the owner typed himself stays his', async () => {
    const at = approve()
    const { drafts, ts } = await read(at, 'Ann, give me ten minutes')
    expect(drafts[0].talk?.find((said) => said.ts === ts)?.hand).toBe(true)
    // The same words again, once the approved message is known by its own ts.
    db.recordAgentSend({
      key: `slack:${CHANNEL}:1700000000.000100`,
      ts: '1700000000.000100',
      at,
      text: BODY,
      link: null,
      title: 'Export',
      project: null,
      sessionId: 'chat-1',
      call: { sessionId: 's1', toolUseId: 't1' }
    })
    const again = await read(at, SEEN)
    expect(again.drafts[0].talk?.find((said) => said.ts === again.ts)?.hand).toBe(true)
  })
})

describe('what our chats sent as the owner under a request', () => {
  const ROOT = `${Math.floor(Date.now() / 1000) - 600}.000100`
  const ANSWER = `${Math.floor(Date.now() / 1000)}.000100`

  /** The gate's record of the reply: his Approve, an automatic one, or none; then the send itself. */
  function reply(approval: 'owner' | 'auto' | null, sent: boolean, dm = false): void {
    db = new PulseDb(':memory:')
    if (approval) {
      const { record } = db.addDraft({
        kind: 'message',
        target: dm ? 'U0ANN00001' : 'C0ACME0001',
        title: 'Slack',
        body: 'Report **fixed**',
        source: 'outgoing-gate',
        sourceRef: null,
        fingerprint: 'gate:s1:t1'
      })
      db.decideDraft(
        record.id,
        'approved',
        undefined,
        approval === 'auto' ? { ...outgoingSentContext(record), autoApproved: true } : undefined
      )
    }
    if (sent) {
      db.recordAgentSend({
        key: `slack:${dm ? CHANNEL : 'C0ACME0001'}:${ROOT}`,
        ts: ANSWER,
        at: Date.now(),
        text: 'Report **fixed**',
        link: null,
        title: 'Report',
        project: null,
        sessionId: 'chat-1',
        call: { sessionId: 's1', toolUseId: 't1' }
      })
    }
  }

  async function raised(said: Record<string, unknown> = {}, dm = false): Promise<number> {
    const row = { channel: { id: dm ? CHANNEL : 'C0ACME0001' } }
    const asked = { ...row, user: 'UBOB', ts: ROOT, text: 'Ann, please fix the report' }
    const answer = { ...row, user: 'UOWNER', ts: ANSWER, thread_ts: ROOT, text: 'Report *fixed*' }
    vi.mocked(slackRequest).mockResolvedValue({
      messages: { matches: [asked, { ...answer, ...said }], paging: { pages: 1 } }
    })
    const drafts = await readSlackRequests({
      token: 't',
      owner: 'UOWNER',
      ownerNames: ['Ann'],
      since: Date.now() - 3_600_000,
      name: async () => 'Bob',
      isBot: async () => false,
      direct: () => true,
      state: {
        windows: new Map(),
        partial: () => {},
        ours: (message) => db.router.ourSend(message),
        answerOf: (message) => db.router.sentAnswerOf(message)
      }
    })
    return hqFoldDmBursts(drafts).drafts.length
  }

  it.each<[string, 'owner' | 'auto' | null, boolean, number]>([
    ['he approved it', 'owner', true, 0],
    ['he approved it, the send is not recorded yet', 'owner', false, 0],
    ['it was approved automatically', 'auto', true, 1],
    ['it was approved automatically, the send is not recorded yet', 'auto', false, 1],
    ['it went without an approval', null, true, 1],
    ['nothing is recorded: he typed it himself', null, false, 0]
  ])('the request stays open only when it was answered without him: %s', async (_, by, sent, n) => {
    reply(by, sent)
    expect(await raised()).toBe(n)
    db.close()
    reply(by, sent, true)
    expect(await raised({}, true)).toBe(n)
    // Same words are no receipt: an app's message is his answer only once its own send is recorded.
    expect(await raised({ bot_id: 'B1' }, true)).toBe(sent ? n : 1)
  })

  it.each<[string, Record<string, unknown>]>([
    ['a signature', { text: 'Report *fixed*\n*Sent using* Claude' }],
    ['a bot id', { bot_id: 'B1' }]
  ])('without a send record %s alone does not reopen the request', async (_, said) => {
    reply(null, false)
    expect(await raised(said)).toBe(0)
  })
})
