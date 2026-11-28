// Custom build (p1c-feed-delta): the host side of `hq.feed` deltas — a hash of every row of the
// versions it last sent, so the next answer carries only what changed since the version the screen
// names. A screen naming a version this host does not remember (another run, evicted) gets every row.
import { createHash, randomBytes } from 'node:crypto'
import type { HqFeedResult } from '../../../../shared/hq-plus-screen'
import {
  HQ_FEED_DELTA_SECTIONS,
  hqFeedDeltaKeys,
  hqFeedDeltaSections,
  type HqFeedDelta,
  type HqFeedDeltaPart,
  type HqFeedDeltaSection
} from '../../../../shared/hq-feed-delta'

/** Versions remembered: a few screens (windows, the phone) each a step or two behind. */
const KEEP_VERSIONS = 8

type Snapshot = {
  ids: Record<HqFeedDeltaSection, string[]>
  hashes: Record<HqFeedDeltaSection, Map<string, string>>
  places: string
}

function hash(value: unknown): string {
  return createHash('sha1')
    .update(JSON.stringify(value) ?? 'undefined')
    .digest('base64')
}

function sameSnapshot(a: Snapshot, b: Snapshot): boolean {
  if (a.places !== b.places) {
    return false
  }
  return HQ_FEED_DELTA_SECTIONS.every((section) => {
    const ids = a.ids[section]
    const other = b.ids[section]
    return (
      ids.length === other.length &&
      ids.every(
        (id, index) =>
          id === other[index] && a.hashes[section].get(id) === b.hashes[section].get(id)
      )
    )
  })
}

export class HqFeedDeltaEncoder {
  private readonly versions = new Map<string, Snapshot>()
  // Why: a version from an earlier run must not match this run's counter.
  private readonly run = randomBytes(4).toString('hex')
  private counter = 0

  /** The delta from `basis` ('' — none) to `result`. */
  encode(result: HqFeedResult, basis: string): HqFeedDelta {
    const sections = hqFeedDeltaSections(result)
    const places = result.ledger?.waitingPlaces ?? null
    const rows = {} as Record<HqFeedDeltaSection, Map<string, unknown>>
    const snapshot: Snapshot = {
      ids: {} as Snapshot['ids'],
      hashes: {} as Snapshot['hashes'],
      places: hash(places)
    }
    for (const section of HQ_FEED_DELTA_SECTIONS) {
      const list = sections[section]
      const ids = hqFeedDeltaKeys(section, list)
      const hashes = new Map<string, string>()
      const byKey = new Map<string, unknown>()
      ids.forEach((id, index) => {
        hashes.set(id, hash(list[index]))
        byKey.set(id, list[index])
      })
      snapshot.ids[section] = ids
      snapshot.hashes[section] = hashes
      rows[section] = byKey
    }
    const base = basis ? this.versions.get(basis) : undefined
    if (base && sameSnapshot(base, snapshot)) {
      this.remember(basis, base)
      return {
        version: basis,
        basis,
        same: true,
        now: result.now,
        parts: null,
        waitingPlaces: null
      }
    }
    const version = `${this.run}-${++this.counter}`
    this.remember(version, snapshot)
    const parts = {} as Record<HqFeedDeltaSection, HqFeedDeltaPart>
    for (const section of HQ_FEED_DELTA_SECTIONS) {
      // Why: no prototype, so an id like `__proto__` is a plain key.
      const changed: Record<string, unknown> = Object.create(null)
      for (const id of snapshot.ids[section]) {
        if (!base || base.hashes[section].get(id) !== snapshot.hashes[section].get(id)) {
          changed[id] = rows[section].get(id)
        }
      }
      parts[section] = { ids: snapshot.ids[section], rows: changed }
    }
    return {
      version,
      basis: base ? basis : null,
      same: false,
      now: result.now,
      parts,
      waitingPlaces: places
    }
  }

  private remember(version: string, snapshot: Snapshot): void {
    // Why: Map keeps insertion order; re-adding marks the version as just used.
    this.versions.delete(version)
    this.versions.set(version, snapshot)
    while (this.versions.size > KEEP_VERSIONS) {
      const oldest = this.versions.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.versions.delete(oldest)
    }
  }
}
