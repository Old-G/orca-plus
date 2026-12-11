// Custom build (HX T2c, owner 10.12): the owner's «Always for this» rules from Approve cards — the same
// service, operation and addressee go on without a card until the rule expires. A side table (no
// user_version bump, like chat_roles); undo = DROP TABLE outgoing_rules.
import type Database from '../../sqlite/sync-database'
import {
  STANDING_RULE_TOP_LEVEL,
  STANDING_RULE_TTL_MS,
  type OutgoingStandingRule
} from '../../../shared/outgoing-approval/outgoing-standing-rules'
import type { PulseCore } from './pulse-core'

/** HX T11c: the `scope` column — 'top-level' on every rule kept from now on; older rows stay NULL and
 *  never match. Why outside STEPS: an added column needs no version bump, so an older build still
 *  opens the file and reads rows with SELECT *. */
export function ensureOutgoingRuleScopeColumn(db: Database.Database): void {
  const have = db
    .prepare('PRAGMA table_info(outgoing_rules)')
    .all()
    .some((row) => (row as { name?: unknown }).name === 'scope')
  if (!have) {
    db.exec('ALTER TABLE outgoing_rules ADD COLUMN scope TEXT')
  }
}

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
  scope: string | null
}

function fromRow(row: RuleRow): OutgoingStandingRule {
  return {
    id: row.id,
    service: row.service,
    operation: row.operation,
    target: row.target,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    createdFromDraft: row.created_from_draft,
    scope: row.scope === STANDING_RULE_TOP_LEVEL ? STANDING_RULE_TOP_LEVEL : null
  }
}

export function pulseOutgoingRules(core: () => PulseCore) {
  return {
    /** Saves a top-level rule for 30 days; the same action and addressee again renews the one it has.
     *  Every caller keeps a rule only from a post outside any thread (decideOutgoingCall), so the row
     *  is marked 'top-level' here; an unmarked older row is left alone and a new one is written. */
    add(input: OutgoingRuleInput): OutgoingStandingRule {
      const c = core()
      const now = c.clock.now()
      const target = input.target.trim()
      return c.transaction(() => {
        const existing = c.db
          .prepare(
            'SELECT * FROM outgoing_rules WHERE service = ? AND operation = ? AND target = ? AND expires_at > ? AND scope = ? ORDER BY created_at DESC LIMIT 1'
          )
          .get(input.service, input.operation, target, now, STANDING_RULE_TOP_LEVEL) as
          | RuleRow
          | undefined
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
          created_from_draft: input.draftId,
          scope: STANDING_RULE_TOP_LEVEL
        }
        c.db
          .prepare(
            'INSERT INTO outgoing_rules (id, service, operation, target, created_at, expires_at, created_from_draft, scope) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .run(
            row.id,
            row.service,
            row.operation,
            row.target,
            row.created_at,
            row.expires_at,
            row.created_from_draft,
            row.scope
          )
        return fromRow(row)
      })
    },
    /** Rules still in force at `now`, newest first. */
    listLive(now: number): OutgoingStandingRule[] {
      return (
        core()
          .db.prepare('SELECT * FROM outgoing_rules WHERE expires_at > ? ORDER BY created_at DESC')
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
