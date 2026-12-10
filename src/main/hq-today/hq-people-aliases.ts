// Custom build (hq-aliases): other names of a person live on their HQ page (`aliases:`), not in the
// pulse database (a new column would need a migration an older build cannot open). They are mixed
// into people on read, from a copy of the pages that is at most a minute old.
import type { PulsePerson } from '../../shared/pulse-types'
import { readHqPeopleFiles } from './hq-people'

const FRESH_MS = 60_000

let hqPathOf: () => string | null = () => null
let byPerson = new Map<string, string[]>()
let loadedAt = 0
// Why: until the pages were read once for the current folder the cache is cold, and a synchronous
// caller (a person added right after start) must not see "no aliases".
let warm = false
// The folder the cache was read from: the getter is set once, the setting can change later.
let loadedFor: string | null = null
let loading: Promise<void> | null = null
// Why: a read that began before the folder changed must not overwrite the newer one.
let generation = 0

/** Where the HQ folder is; no folder, no aliases. */
export function setHqAliasesSource(hqPath: () => string | null): void {
  hqPathOf = hqPath
  loadedAt = 0
  warm = false
  loadedFor = null
  // Why: aliases of the old folder's people must not outlive the folder.
  byPerson = new Map()
  generation += 1
  loading = null
  void refreshHqPersonAliases()
}

/** Reads the pages again; a read already running is shared. Never throws. */
export function refreshHqPersonAliases(): Promise<void> {
  if (loading) {
    return loading
  }
  const mine = generation
  let loadedForNext: string | null = null
  const run = (async () => {
    try {
      const hqPath = hqPathOf()
      loadedForNext = hqPath
      const next = new Map<string, string[]>()
      if (hqPath) {
        for (const page of (await readHqPeopleFiles(hqPath)).pages) {
          const aliases = (page.dossier?.aliases ?? []).map((alias) => alias.trim()).filter(Boolean)
          if (page.pulsePersonId && aliases.length > 0) {
            next.set(page.pulsePersonId, aliases)
          }
        }
      }
      if (mine === generation) {
        byPerson = next
        loadedFor = loadedForNext
        warm = true
      }
    } catch (error) {
      console.warn('[hq-aliases] read failed:', error instanceof Error ? error.message : error)
    } finally {
      if (mine === generation) {
        loadedAt = Date.now()
        loading = null
      }
    }
  })()
  loading = run
  return run
}

/** Drops what was read from another folder than the one set now (the setting can change later). */
function dropIfFolderChanged(): void {
  if (warm && hqPathOf() !== loadedFor) {
    byPerson = new Map()
    warm = false
    loadedAt = 0
    generation += 1
    loading = null
  }
}

/**
 * Waits for the first read of the pages (or the first after the folder changed). Pulse requests that
 * match people by name await it, so a person added right after start still meets their alias.
 */
export async function ensureHqPersonAliases(): Promise<void> {
  dropIfFolderChanged()
  if (!warm) {
    await refreshHqPersonAliases()
  }
}

/** The people with `aliases` filled from the cache; a cold or stale cache is read for the next call (requests await `ensureHqPersonAliases` first). */
export function withHqAliases(people: PulsePerson[]): PulsePerson[] {
  dropIfFolderChanged()
  if (Date.now() - loadedAt > FRESH_MS) {
    void refreshHqPersonAliases()
  }
  if (byPerson.size === 0) {
    return people
  }
  return people.map((person) => {
    const aliases = byPerson.get(person.id)
    return aliases ? { ...person, aliases } : person
  })
}

/** Test hook: drops what was read. */
export function resetHqPersonAliasesForTest(): void {
  hqPathOf = () => null
  byPerson = new Map()
  loadedAt = 0
  warm = false
  loadedFor = null
  loading = null
  generation += 1
}
