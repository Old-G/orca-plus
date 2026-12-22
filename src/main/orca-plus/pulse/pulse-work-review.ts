// Custom build (headquarters)
import { createHash } from 'node:crypto'
import type { WorkReview } from '../../../shared/hq-work-review'
import type { HeadquartersCard } from '../../../shared/hq-headquarters'
import type { PulseCore } from './pulse-core'
import { text } from './pulse-row-fields'

export const WORK_REVIEW_TABLE = `
CREATE TABLE IF NOT EXISTS hq_phone_decisions (
  draft_id TEXT PRIMARY KEY REFERENCES drafts(id) ON DELETE CASCADE, grant_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS hq_phone_access (
  device TEXT PRIMARY KEY, paired_at INTEGER NOT NULL, grant_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS hq_work_roles (
  work_id TEXT PRIMARY KEY REFERENCES hq_work(work_id), room TEXT NOT NULL,
  original TEXT NOT NULL, lead TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS hq_work_reviews (
  work_id TEXT NOT NULL, room TEXT NOT NULL, version INTEGER NOT NULL,
  basis TEXT NOT NULL, record TEXT NOT NULL,
  PRIMARY KEY(work_id,room,version)
);`

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function workBasis(card: HeadquartersCard) {
  return digest([
    card.workId,
    card.room,
    card.revision,
    card.lead,
    card.worktreeId,
    card.related
      ?.map((member) => [member.sessionId, member.worktreeId])
      .sort(([a], [b]) => a.localeCompare(b)),
    // A background check, or a card opening or closing, never changes the work under review.
    card.questions.map(({ reading: _reading, live: _live, ...question }) => question),
    card.decisions.map(({ live: _live, ...decision }) => decision),
    card.sources?.map((s) => s.event).filter(Boolean)
  ])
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
