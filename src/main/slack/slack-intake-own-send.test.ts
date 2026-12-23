import { afterEach, describe, expect, it, vi } from 'vitest'
import { hqDmOwnerTalk } from '../../shared/hq-dm-owner-talk'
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
