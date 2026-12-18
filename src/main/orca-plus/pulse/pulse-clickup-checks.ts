import {
  clickUpQuestionRef,
  clickUpReadPlan,
  parseClickUpWaitingRef
} from '../../../shared/hq-clickup-waiting-source'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type { PulseCore } from './pulse-core'
import { optionalInteger, optionalText, text } from './pulse-row-fields'

export type ClickUpCheck = {
  account: string
  since: number
  questionLink: string | null
  scope: string
}

export function clickUpChecks(core: PulseCore) {
  const db = core.db
  return {
    previous(id: string) {
      const row = db.prepare('SELECT account,since FROM hq_clickup_checks WHERE question=?').get(id)
      return row && { account: optionalText(row, 'account'), since: optionalInteger(row, 'since') }
    },
    record(id: string, now: number, outcome: ClickUpCheck | string) {
      // Failed attempts never advance the read time or reset the first-enable boundary.
      if (typeof outcome === 'string') {
        db.prepare(`INSERT INTO hq_clickup_checks(question,attempted_at,failure) VALUES(?,?,?)
          ON CONFLICT(question) DO UPDATE SET attempted_at=excluded.attempted_at, failure=excluded.failure`).run(
          id,
          now,
          outcome
        )
        return
      }
      db.prepare(`INSERT INTO hq_clickup_checks(question,account,since,checked_at,attempted_at,failure,question_link,read_scope)
        VALUES(?,?,?,?,?,NULL,?,?) ON CONFLICT(question) DO UPDATE SET
        account=excluded.account, since=excluded.since, checked_at=excluded.checked_at,
        attempted_at=excluded.attempted_at, failure=NULL, question_link=excluded.question_link, read_scope=excluded.read_scope`).run(
        id,
        outcome.account,
        outcome.since,
        now,
        now,
        outcome.questionLink,
        outcome.scope
      )
    }
  }
}

export function questionSource(row: SqliteRow, mail: boolean, open: boolean) {
  const source = optionalText(row, 'key')?.split(':')[0]
  const clickUp =
    !mail &&
    clickUpQuestionRef({
      sourceRef: optionalText(row, 'source_ref'),
      source: text(row, 'source')
    })
  const ref = clickUp ? parseClickUpWaitingRef(clickUp) : null
  const plan = clickUpReadPlan(ref, optionalText(row, 'clickup_user_id'))
  return {
    reading:
      clickUp && open
        ? {
            scope: (!plan.reason && optionalText(row, 'read_scope')) || plan.scope,
            checkedAt: optionalInteger(row, 'checked_at'),
            attemptedAt: plan.reason ? null : optionalInteger(row, 'attempted_at'),
            reason: plan.reason ?? optionalText(row, 'failure')
          }
        : undefined,
    clickupTask:
      !mail && source === 'clickup' && !(ref && 'channelId' in ref)
        ? /^clickup:([a-zA-Z0-9_-]{1,64})$/.exec(String(row.key))?.[1]
        : undefined,
    source: mail
      ? 'Gmail'
      : clickUp
        ? 'clickup'
        : source && ['slack', 'clickup', 'gitlab'].includes(source)
          ? source
          : text(row, 'source')
  }
}
