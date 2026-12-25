// Custom build (oge-actions): who had decided when the owner acted on an incoming card — the old router or
// OGE. The week's comparison of the two; router_log, which teaches the auto gate, is not touched.
import type { PulseCore } from './pulse-core'
import { ROUTER_PROJECTS_TABLE, routerProjectsApi } from './pulse-router-projects'

/** Part of ROUTER_TABLES (created on every open, no version bump), with the project journal beside it. */
export const ROUTER_ENGINE_LOG_TABLE = `
CREATE TABLE IF NOT EXISTS router_engine_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  at INTEGER NOT NULL,
  engine TEXT NOT NULL,
  fallback_why TEXT,
  orca_target TEXT,
  oge_target TEXT,
  oge_trust TEXT,
  fold_size INTEGER NOT NULL,
  action TEXT NOT NULL,
  chosen TEXT
);
`.concat(ROUTER_PROJECTS_TABLE)

export type RouterEngineEntry = {
  key: string
  at: number
  engine: 'orca' | 'oge'
  /** Why the old router's word stood although the switch said `oge`. */
  fallbackWhy: string | null
  orcaTarget: string | null
  ogeTarget: string | null
  ogeTrust: string | null
  foldSize: number
  action: 'send' | 'start' | 'skip' | 'later' | 'done' | 'ok' | 'cancel'
  chosen: string | null
}

export function routerEngineLogApi(core: () => PulseCore) {
  return {
    ...routerProjectsApi(core),
    logEngine: (entry: RouterEngineEntry): void =>
      void core()
        .db.prepare(
          'INSERT INTO router_engine_log (key, at, engine, fallback_why, orca_target, oge_target, ' +
            'oge_trust, fold_size, action, chosen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          entry.key,
          entry.at,
          entry.engine,
          entry.fallbackWhy,
          entry.orcaTarget,
          entry.ogeTarget,
          entry.ogeTrust,
          entry.foldSize,
          entry.action,
          entry.chosen
        )
  }
}
