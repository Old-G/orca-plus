import { expect, it } from 'vitest'
import { PulseCore } from './pulse-core'
import { syncWorks } from './pulse-works'
import { headquarters } from './pulse-headquarters'
import { reviewWork } from './pulse-headquarters-snapshot'
import { markWaitingReplyDelivered } from './pulse-waitings'
import { intake } from './pulse-intake'

const lead = 'aaaaaaaa-1111-2222-3333-444444444444'
function setup() {
  const core = new PulseCore(':memory:')
  core.db
    .prepare(
      "INSERT INTO sessions(session_id,address,workspace,state,opened_at,last_activity_at) VALUES (?,'shop/checkout','work','working',1,1)"
    )
    .run(lead)
  const file = {
    key: 'order',
    path: 'order.md',
    mtime: 1,
    text: 'Lead chat: shop/checkout\n| # | Task | Status |\n|---|---|---|\n| T1 | First | TODO |\n| T2 | Later | TODO |'
  }
  syncWorks(core, [file])
  const current = () => headquarters(core, 'work').cards[0]
  return { core, file, current }
}
it('invalidates evidence when a later task changes without changing the summary', () => {
  const { core, file, current } = setup()
  try {
    const cmd = (action: string) => ({
      room: 'work',
      workId: current().workId,
      token: current().result?.token,
      action,
      note: 'Check scope'
    })
    expect(reviewWork(core, cmd('accept'))).toBe(true)
    expect(reviewWork(core, cmd('report'))).toBe(true)
    const verify = cmd('verify')
    syncWorks(core, [{ ...file, text: file.text.replace('Later', 'Revised') }])
    expect(reviewWork(core, verify)).toBe(false)
    expect(current().result?.stale).toBe(true)
  } finally {
    core.close()
  }
})
it('keeps both pre-upgrade answers when skipping the first before any new input', () => {
  const { core, current } = setup()
  try {
    core.db
      .prepare(`INSERT INTO waitings(id,direction,title,source,status,created_at,agent_session_id,reply,reply_ts,replied_at,reply_next)
      VALUES ('q','on-them','Check','clickup','open',1,?,'First','101',2,?)`)
      .run(lead, JSON.stringify({ ts: '102', text: 'Second', author: 'QA' }))
    const history = () => current().questions[0].answers.map((a) => a.text)
    expect(history()).toEqual(['First', 'Second'])
    markWaitingReplyDelivered(core, 'q', '101', true)
    expect(history()).toEqual(['First', 'Second'])
    expect(current().questions[0].pendingTs).toBe('102')
  } finally {
    core.close()
  }
})
it('follows the one same-room continuation at an address and refuses a fork', () => {
  const { core, file, current } = setup()
  try {
    const add = core.db.prepare(
      "INSERT INTO sessions(session_id,address,workspace,state,opened_at,last_activity_at,parent_session_id) VALUES (?,'shop/checkout','work','working',2,2,?)"
    )
    add.run('next', lead)
    syncWorks(core, [file])
    expect(current().lead).toBe('next')
    add.run('fork', lead)
    syncWorks(core, [file])
    expect(headquarters(core, null).cards[0].lead).toBeNull()
  } finally {
    core.close()
  }
})
it('releases a thread only after its previous plan was retired', async () => {
  const { core, file, current } = setup()
  try {
    const c = { provider: 'slack' as const, tenant: 'T1', account: 'bot', self: ['self'] }
    const command = () =>
      intake(() => core).command(c, {
        room: 'work',
        workId: current().workId,
        token: current().result?.token,
        action: 'watch',
        channel: 'C0123456',
        thread: '1800000000.000001'
      })
    expect(await command()).toBe(true)
    expect(await command()).toBe(false)
    core.db.prepare('UPDATE works SET gone_at=5').run()
    syncWorks(core, [{ ...file, key: 'other', path: 'other.md' }])
    expect(await command()).toBe(true)
    expect(current().sources?.[0].count).toBe(0)
  } finally {
    core.close()
  }
})
