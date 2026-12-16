// Custom build (headquarters)
import { createHash } from 'node:crypto'
import { reviewActions, reviewCommand, type WorkReview } from '../../../shared/hq-work-review'
import type { HeadquartersCard } from '../../../shared/hq-headquarters'
import type { PulseCore } from './pulse-core'
import { headquarters } from './pulse-headquarters'
import { text } from './pulse-row-fields'

export const WORK_REVIEW_TABLE = `
CREATE TABLE IF NOT EXISTS hq_work_reviews (
  work_id TEXT NOT NULL, room TEXT NOT NULL, version INTEGER NOT NULL,
  basis TEXT NOT NULL, record TEXT NOT NULL,
  PRIMARY KEY(work_id,room,version)
);`

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function workBasis(card: HeadquartersCard) {
  return digest([card.workId, card.room, card.revision, card.lead, card.questions, card.decisions])
}

export function currentReview(core: PulseCore, card: HeadquartersCard): WorkReview | undefined {
  if (!card.room || !card.lead || card.review || !card.plan) {
    return undefined
  }
  const row = core.db
    .prepare(
      'SELECT basis,record FROM hq_work_reviews WHERE work_id=? AND room=? ORDER BY version DESC LIMIT 1'
    )
    .get(card.workId, card.room)
  const basis = workBasis(card)
  const record: WorkReview = row
    ? JSON.parse(text(row, 'record'))
    : {
        version: 0,
        attempt: 1,
        phase: 'proposed',
        lead: card.lead,
        scope: '',
        reason: '',
        evidence: '',
        at: 0
      }
  return { ...record, stale: !!row && row.basis !== basis, token: digest([basis, record.version]) }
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
      .run(card.workId, card.room, record.version, workBasis(card), JSON.stringify(record))
    return true
  })
}
