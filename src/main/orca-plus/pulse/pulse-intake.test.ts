import { reviewWork } from './pulse-headquarters-snapshot'
import { expect, it } from 'vitest'
import { parseIntake, type IntakeConnection } from '../../../shared/hq-intake-event'
import { PulseCore } from './pulse-core'
import { syncWorks } from './pulse-works'
import { headquarters } from './pulse-headquarters'
import { intake, receive, revoke } from './pulse-intake'

const account: IntakeConnection = {
  provider: 'slack',
  tenant: 'T1',
  account: 'worker',
  self: ['self', 'bot']
}
const channel = 'C0123456'
const thread = '1800000000.000001'
function payload(event_id: string, ts: string, user = 'person') {
  return {
    team_id: 'T1',
    event_id,
    event: { type: 'message', channel, thread_ts: thread, ts, user, text: 'must stay out' }
  }
}
it('limits intake to the bound account and thread, survives replays and fences the bot reaction on acceptance', async () => {
  const core = new PulseCore(':memory:')
  try {
    const lead = 'aaaaaaaa-1111-2222-3333-444444444444'
    core.db
      .prepare(
        "INSERT INTO sessions(session_id,workspace,state,opened_at,last_activity_at) VALUES(?,'work','working',1,1)"
      )
      .run(lead)
    syncWorks(core, [
      { key: 'release', text: `Lead chat: (${lead})`, path: 'release.md', mtime: 1 }
    ])
    const current = () => headquarters(core, 'work').cards.find((c) => c.plan === 'release')!
    const service = intake(() => core)
    const args = { workId: current().workId, room: 'work', channel, thread }
    const watch = { ...args, action: 'watch', phone: true, token: current().result?.token }
    const msg = payload('e1', '1800000001.000001')
    expect(receive(core, account, msg)).toBe(0)
    expect(await service.command(account, watch)).toBe(true)
    expect(receive(core, { ...account, account: 'other' }, msg)).toBe(0)
    expect(receive(core, account, payload('e0', '1.0', 'self'))).toBe(0)
    expect(receive(core, account, { ...msg, event: { ...msg.event, channel: 'D0123456' } })).toBe(0)
    expect(receive(core, account, { ...msg, event: { ...msg.event, thread_ts: '99.0' } })).toBe(0)
    const notified: string[] = []
    const notify = (id: string) => notified.push(id)
    expect(receive(core, account, msg, undefined, notify)).toBe(1)
    expect(receive(core, account, msg, undefined, notify)).toBe(0)
    expect(notified).toEqual([args.workId])
    expect(receive(core, account, msg)).toBe(0)
    expect(receive(core, account, { ...msg, event_id: 'retry' })).toBe(0)
    const edit = {
      ...msg,
      event_id: 'e2',
      event: {
        type: 'message',
        subtype: 'message_changed',
        channel,
        message: { ...msg.event, edited: { ts: '1800000002.000001' } }
      }
    }
    expect(receive(core, account, edit)).toBe(1)
    expect(current().sources?.[0]).toMatchObject({ count: 2, lastMessage: '1800000001.000001' })
    expect(JSON.stringify(current())).not.toContain('must stay out')
    const reaction = {
      ...args,
      action: 'react',
      token: current().result?.token,
      event: current().sources?.[0].event
    }
    expect(await service.command(account, reaction)).toBe(false)
    expect(
      reviewWork(core, {
        workId: args.workId,
        room: 'work',
        action: 'accept',
        note: 'Check once',
        token: current().result?.token
      })
    ).toBe(true)
    expect(await service.command(account, reaction)).toBe(false)
    const send = { ...reaction, token: current().result?.token }
    const claims = await Promise.all([
      service.command(account, send),
      service.command(account, send)
    ])
    expect(claims.filter(Boolean)).toHaveLength(1)
    expect(current().sources?.[0].reaction).toBe('pending')
    core.db.prepare("UPDATE hq_watches SET room='old'").run()
    expect(await service.command(account, { ...watch, token: current().result?.token })).toBe(true)
    expect(current().sources?.[0]?.count).toBe(2)
    core.db.prepare("UPDATE hq_watches SET room='old'").run()
    const other = 'bbbbbbbb-1111-2222-3333-444444444444'
    core.db
      .prepare(
        "INSERT INTO sessions(session_id,workspace,state,opened_at,last_activity_at) VALUES(?,'work','working',1,1)"
      )
      .run(other)
    syncWorks(core, [
      { key: 'release', text: `Lead chat: (${lead})`, path: 'release.md', mtime: 1 },
      { key: 'next', text: `Lead chat: (${other})`, path: 'next.md', mtime: 2 }
    ])
    const next = headquarters(core, 'work').cards.find((c) => c.plan === 'next')!
    expect(
      await service.command(account, { ...watch, workId: next.workId, token: next.result?.token })
    ).toBe(true)
    expect(receive(core, account, msg)).toBe(1)
    expect(await service.command(account, { ...watch, token: current().result?.token })).toBe(false)
    revoke(core, account)
    expect(receive(core, account, edit)).toBe(0)
    expect(current().sources).toEqual([])
  } finally {
    core.close()
  }
})

it('separates provider deliveries from object revisions and ignores unauthenticated shapes', () => {
  const parse = (provider: IntakeConnection['provider'], payload: unknown) =>
    parseIntake({ ...account, provider }, payload, 'd1')
  expect(
    parse('clickup', {
      task_id: 'a',
      webhook_id: 'w',
      history_items: [1, 2].map((id) => ({ id, date: '100', user: { id: 9 } }))
    }).map((x) => x.message)
  ).toEqual(['1', '2'])
  expect(
    parse('github', {
      repository: { id: 1 },
      issue: { number: 4 },
      comment: { id: 5, user: { id: 2 }, updated_at: 'now' },
      sender: { id: 3 }
    })
  ).toEqual([
    { place: '1', thread: '4', message: '5', version: 'now', delivery: 'd1', author: '3' }
  ])
  expect(
    parse('gitlab', {
      object_kind: 'note',
      project: { id: 1 },
      merge_request: { iid: 2 },
      object_attributes: { id: 8, updated_at: 'now' },
      user: { id: 3 }
    })[0].thread
  ).toBe('mr:2')
  expect(
    parse('jira', {
      issue: { id: 1, fields: { project: { id: 3 } } },
      comment: { id: 3, updated: 'now' },
      user: { accountId: '4' }
    })[0].place
  ).toBe('3')
  expect(
    parse('telegram', {
      update_id: 8,
      message: { chat: { id: -123 }, message_id: 7, from: { id: 6, is_bot: false }, date: 44 }
    })[0].delivery
  ).toBe('8')
  expect(
    parse('gmail', { label: 'x', historyId: '5', threadId: 'ab', id: 'm', body: 'private' })[0]
  ).toMatchObject({ thread: 'ab', message: 'm' })
  expect(
    parse('other', { place: 'x', message: 'y', author: 'z', thread: 'f', version: '2' })[0].version
  ).toBe('2')
  expect(
    parse('slack', {
      team_id: 'T1',
      event_id: '4',
      event: { type: 'reaction_added', user: 'person' }
    })
  ).toEqual([])
})
