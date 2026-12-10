// Custom build (HX T2c, owner 10.12): the owner's «Always for this» rules from Approve cards — the same
// service, operation and addressee go on without a card until the rule expires. A side table (no
// user_version bump, like chat_roles); undo = DROP TABLE outgoing_rules.
import {
  STANDING_RULE_TTL_MS,
  type OutgoingStandingRule
} from '../../../shared/outgoing-approval/outgoing-standing-rules'
import type { PulseCore } from './pulse-core'

export type OutgoingRuleInput = {
  service: string
  operation: string
  target: string
  draftId: string | null
}

type RuleRow = {
  id: string
  service: string
  operation: string
  target: string
  created_at: number
  expires_at: number
  created_from_draft: string | null
}

function fromRow(row: RuleRow): OutgoingStandingRule {
  return {
    id: row.id,
    service: row.service,
    operation: row.operation,
    target: row.target,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    createdFromDraft: row.created_from_draft
  }
}

export function pulseOutgoingRules(core: () => PulseCore) {
  return {
    /** Saves a rule for 30 days; the same action and addressee again renews the one it has. */
    add(input: OutgoingRuleInput): OutgoingStandingRule {
      const c = core()
      const now = c.clock.now()
      const target = input.target.trim()
      return c.transaction(() => {
        const existing = c.db
          .prepare(
            'SELECT * FROM outgoing_rules WHERE service = ? AND operation = ? AND target = ? AND expires_at > ? ORDER BY created_at DESC LIMIT 1'
          )
          .get(input.service, input.operation, target, now) as RuleRow | undefined
        if (existing) {
          c.db
            .prepare('UPDATE outgoing_rules SET expires_at = ? WHERE id = ?')
            .run(now + STANDING_RULE_TTL_MS, existing.id)
          return fromRow({ ...existing, expires_at: now + STANDING_RULE_TTL_MS })
        }
        const row: RuleRow = {
          id: c.clock.newId(),
          service: input.service,
          operation: input.operation,
          target,
          created_at: now,
          expires_at: now + STANDING_RULE_TTL_MS,
          created_from_draft: input.draftId
        }
        c.db
          .prepare(
            'INSERT INTO outgoing_rules (id, service, operation, target, created_at, expires_at, created_from_draft) VALUES (?, ?, ?, ?, ?, ?, ?)'
          )
          .run(
            row.id,
            row.service,
            row.operation,
            row.target,
            row.created_at,
            row.expires_at,
            row.created_from_draft
          )
        return fromRow(row)
      })
    },
    /** Rules still in force at `now`, newest first. */
    listLive(now: number): OutgoingStandingRule[] {
      return (
        core()
          .db.prepare(
            'SELECT * FROM outgoing_rules WHERE expires_at > ? ORDER BY created_at DESC'
          )
          .all(now) as RuleRow[]
      ).map(fromRow)
    },
    get(id: string): OutgoingStandingRule | null {
      const row = core().db.prepare('SELECT * FROM outgoing_rules WHERE id = ?').get(id) as
        | RuleRow
        | undefined
      return row ? fromRow(row) : null
    },
    remove(id: string): boolean {
      return core().db.prepare('DELETE FROM outgoing_rules WHERE id = ?').run(id).changes > 0
    }
  }
}
