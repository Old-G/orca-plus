import type { HeadquartersSnapshot } from '../../../shared/hq-headquarters'
import { reviewActions, reviewCommand } from '../../../shared/hq-work-review'
import type { PulseCore } from './pulse-core'
import { workBasis } from './pulse-work-review'
import { getSession } from './pulse-sessions'
import { hqSessionClosed } from '../../../shared/hq-sessions'
import { successorsOf } from './pulse-chat-chain'
import { headquarters } from './pulse-headquarters'

export { stoppedChats } from './pulse-stopped-chats'

// Only committed reads can use this copy. A command always checks its basis inside BEGIN IMMEDIATE.
const recent = new WeakMap<
  PulseCore,
  { version: unknown; changes: unknown; value: HeadquartersSnapshot }
>()
export function readWorkSnapshot(core: PulseCore, room: string | null) {
  const db = core.db
  const version = db.pragma('main.data_version', { simple: true })
  const changes = db.prepare('SELECT total_changes() AS n').get()?.n
  const prior = recent.get(core)
  if (
    prior &&
    prior.value.room === room &&
    prior.version === version &&
    prior.changes === changes
  ) {
    return prior.value
  }
  db.exec('BEGIN')
  try {
    const value = headquarters(core, room)
    db.exec('COMMIT')
    recent.set(core, { version, changes, value })
    return value
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function reviewWork(core: PulseCore, input: unknown): boolean {
  const cmd = reviewCommand.parse(input)
  return core.transaction(() => {
    const card = headquarters(core, cmd.room).cards.find((c) => c.workId === cmd.workId)
    const current = card?.result
    if (
      !card?.lead ||
      !current ||
      current.token !== cmd.token ||
      !reviewActions(current).includes(cmd.action)
    ) {
      return false
    }
    if (cmd.action !== 'verify' && !cmd.note) {
      return false
    }
    let basis = workBasis(card)
    if (cmd.successor) {
      const target = getSession(core, cmd.successor)
      if (
        cmd.action !== 'revise' ||
        card.lead === cmd.successor ||
        !card.members.includes(cmd.successor) ||
        !target ||
        hqSessionClosed(target) ||
        target.workspace !== cmd.room ||
        successorsOf(core, cmd.successor).length
      ) {
        return false
      }
      core.db
        .prepare(`INSERT OR REPLACE INTO hq_work_roles(work_id,room,original,lead)
       SELECT work_id,room,lead,? FROM hq_work WHERE work_id=? AND room=?`)
        .run(cmd.successor, card.workId, cmd.room)
      const next = headquarters(core, cmd.room).cards.find((item) => item.workId === cmd.workId)
      if (!next || next.lead !== cmd.successor || !next.result) {
        throw new Error('The new lead no longer belongs to this work.')
      }
      basis = workBasis(next)
      card.lead = cmd.successor
    }
    const record = {
      ...current,
      version: current.version + 1,
      at: core.clock.now(),
      lead: card.lead,
      token: '',
      stale: false
    }
    switch (cmd.action) {
      case 'accept':
        record.scope = cmd.note
        record.phase = 'accepted'
        break
      case 'report':
        record.evidence = cmd.note
        record.phase = 'reported'
        break
      case 'verify':
        record.phase = 'verified'
        break
      case 'decline':
        record.phase = 'declined'
        record.reason = cmd.note
        break
      case 'revise':
        record.attempt++
        record.phase = 'proposed'
        record.reason = cmd.note
        record.scope = ''
        record.evidence = ''
        break
    }
    core.db
      .prepare('INSERT INTO hq_work_reviews(work_id,room,version,basis,record) VALUES(?,?,?,?,?)')
      .run(card.workId, card.room, record.version, basis, JSON.stringify(record))
    return true
  })
}
