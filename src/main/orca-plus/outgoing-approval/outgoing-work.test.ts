import { describe, expect, it } from 'vitest'
import type { HqRouterChat } from '../../../shared/hq-router'
import type { PulseDraft } from '../../../shared/pulse-types'
import { outgoingWorkPlan, type OutgoingWorkSources } from './outgoing-work'

const chat = (
  id: string,
  role: HqRouterChat['role'],
  extra: Partial<HqRouterChat> = {}
): HqRouterChat => ({
  sessionId: id,
  title: `Chat ${id}`,
  project: 'acme',
  repoId: null,
  role,
  leadId: null,
  taskRef: null,
  lastReport: null,
  waitsOnAuthor: [],
  lastActivityAt: 1,
  ...extra
})

const draft = (body: string, toolInput: Record<string, unknown> = {}): PulseDraft =>
  ({
    id: 'd1',
    body,
    target: 'C0AAAAAAAAA',
    call: {
      service: 'Slack',
      operation: 'send message',
      agentSessionId: 'ask',
      toolInput,
      cwd: '/p/acme'
    }
  }) as unknown as PulseDraft

function sources(over: Partial<OutgoingWorkSources> = {}): OutgoingWorkSources {
  return {
    senderWork: () => ({ work: 'ask', known: false }),
    threadWork: () => null,
    chats: () => [
      chat('W1', 'worker', { taskRef: 'DEV-123' }),
      chat('L1', 'lead', { lastActivityAt: 5 }),
      chat('L2', 'lead', { lastActivityAt: 9 }),
      chat('L3', 'lead', { lastActivityAt: 2 })
    ],
    workOfChat: (id) => (id === 'W2' ? 'W1' : id),
    liveChat: (work) => (work === 'W1' ? 'W2' : work),
    title: (id) => `Chat ${id}`,
    ...over
  }
}

describe('outgoing work plan (router v2 T1)', () => {
  it('a chat with a work of its own binds it; the thread’s and the open Leads are the other picks', () => {
    const plan = outgoingWorkPlan(
      draft('Status update', { thread_ts: '1792000000.000100' }),
      sources({
        senderWork: () => ({ work: 'W1', known: true }),
        threadWork: () => 'L1'
      })
    )
    expect(plan).toEqual({
      current: 'W1',
      suggested: false,
      choices: [
        { id: 'W1', title: 'Chat W2', why: 'this chat’s work' },
        { id: 'L1', title: 'Chat L1', why: 'this thread’s work' },
        { id: 'L2', title: 'Chat L2', why: 'an open Lead' }
      ]
    })
  })

  it('a one-off chat gets the router’s guess: the thread’s work first', () => {
    const plan = outgoingWorkPlan(
      draft('About DEV-123', { thread_ts: '1792000000.000100' }),
      sources({ threadWork: () => 'L3' })
    )
    expect(plan?.current).toBe('L3')
    expect(plan?.suggested).toBe(true)
    expect(plan?.choices.map((choice) => choice.id)).toEqual(['L3', 'W1', 'ask', 'L2', 'L1'])
  })

  it('a one-off chat with no bound thread gets the work its text names, else stays its own', () => {
    expect(outgoingWorkPlan(draft('DEV-123 is merged'), sources())?.current).toBe('W1')
    const plain = outgoingWorkPlan(draft('Thanks!'), sources())
    expect(plain).toMatchObject({ current: 'ask', suggested: false })
  })

  it('a linked MR binds only to the chat with the same link; a likely one is a pick, never the default', () => {
    const link = 'https://git.example.com/acme/api/-/merge_requests/12'
    const plan = (taskRef: string, body = `See ${link}`) =>
      outgoingWorkPlan(
        draft(body),
        sources({ chats: () => [chat('W1', 'worker', { project: 'api', taskRef })] })
      )
    expect(plan(link)?.current).toBe('W1')
    for (const taskRef of [
      'https://github.com/acme/api/pull/12',
      'https://git.example.com:8443/acme/api/-/merge_requests/12',
      '!12'
    ]) {
      const likely = plan(taskRef)
      expect(likely).toMatchObject({ current: 'ask', suggested: false })
      expect(likely?.choices.map((choice) => choice.id)).toEqual(['ask', 'W1'])
    }
    // The host of one link and the path of another prove nothing.
    const two = `${link} and https://github.com/acme/web/pull/12`
    expect(plan('https://github.com/acme/api/pull/12', two)?.current).toBe('ask')
    expect(plan('!12', 'See !12')?.current).toBe('W1')
  })

  it('a chat that links the MR and the same number of another repository is a pick, never the default', () => {
    const web = 'https://git.example.com/acme/web/-/merge_requests/42'
    const mixed = chat('A', 'worker', {
      taskRef: 'https://git.example.com/acme/api/-/merge_requests/42',
      lastReport: `Waits for ${web}`
    })
    const bare = chat('B', 'worker', { project: 'shop', taskRef: '!42' })
    const exact = chat('B', 'worker', { taskRef: web })
    const plan = (...chats: HqRouterChat[]) =>
      outgoingWorkPlan(draft(`See ${web}`), sources({ chats: () => chats }))
    for (const chats of [
      [mixed, bare],
      [bare, mixed]
    ]) {
      expect(plan(...chats)).toMatchObject({ current: 'ask', suggested: false })
    }
    for (const chats of [
      [mixed, exact],
      [exact, mixed]
    ]) {
      expect(plan(...chats)?.choices.map((choice) => choice.id)).toEqual(['B', 'ask', 'A'])
    }
  })

  it('a chat whose report mentions the MR does not go before the chat whose task it is', () => {
    const web = 'https://git.example.com/acme/web/-/merge_requests/42'
    const mention = chat('M', 'worker', { lastReport: `Waits for ${web}` })
    const first = (...chats: HqRouterChat[]) =>
      outgoingWorkPlan(draft(`See ${web}`), sources({ chats: () => chats }))?.current
    const foreign = 'After https://git.example.com/acme/api/-/merge_requests/42'
    expect(first(mention)).toBe('M')
    expect(first(mention, chat('A', 'worker', { taskRef: web }))).toBe('A')
    expect(first(mention, chat('A', 'worker', { taskRef: web, lastReport: foreign }))).toBe('ask')
    expect(first(mention, chat('A', 'worker', { project: 'web', taskRef: '!42' }))).toBe('ask')
    // A task of another repository claims nothing here.
    expect(first(mention, chat('A', 'worker', { taskRef: foreign }))).toBe('M')
  })

  it('offers nothing without a sending chat', () => {
    const none = { ...draft('x'), call: { ...draft('x').call, agentSessionId: null } }
    expect(outgoingWorkPlan(none as PulseDraft, sources())).toBeNull()
  })
})
