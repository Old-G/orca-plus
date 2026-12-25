// Which projects the router offered for a message, and which one the owner picked: the evidence for asking
// less. A table of its own, since router_log has no row for a message that only needs a review.
import type { HqRouteProject } from '../../../shared/hq-router-projects'
import type { PulseCore } from './pulse-core'

/** Created with ROUTER_ENGINE_LOG_TABLE (on every open, no version bump). */
export const ROUTER_PROJECTS_TABLE = `
CREATE TABLE IF NOT EXISTS router_projects (
  key TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  offered TEXT NOT NULL,
  chosen TEXT,
  chosen_at INTEGER
);
`

export function routerProjectsApi(core: () => PulseCore) {
  return {
    /** A new route replaces the offer until the owner picked; none offered leaves no new row. */
    logProjects: (key: string, offered: readonly HqRouteProject[], at: number): void => {
      const row = JSON.stringify(offered.map(({ slug, share }) => ({ slug, share })))
      if (offered.length === 0) {
        core()
          .db.prepare(
            'UPDATE router_projects SET offered = ?, at = ? WHERE key = ? AND chosen IS NULL'
          )
          .run(row, at, key)
        return
      }
      core()
        .db.prepare(
          'INSERT INTO router_projects (key, at, offered) VALUES (?, ?, ?) ' +
            'ON CONFLICT(key) DO UPDATE SET at = excluded.at, offered = excluded.offered ' +
            'WHERE router_projects.chosen IS NULL'
        )
        .run(key, at, row)
    },
    /** The project the owner sent it to; kept also when none had been offered. */
    logProjectChoice: (key: string, chosen: string, at: number): void =>
      void core()
        .db.prepare(
          "INSERT INTO router_projects (key, at, offered, chosen, chosen_at) VALUES (?, ?, '[]', ?, ?) " +
            'ON CONFLICT(key) DO UPDATE SET chosen = excluded.chosen, chosen_at = excluded.chosen_at'
        )
        .run(key, at, chosen, at)
  }
}
