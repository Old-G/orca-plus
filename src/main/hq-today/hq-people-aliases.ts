// Custom build (hq-aliases): other names of a person live on their HQ page (`aliases:`), not in the
// pulse database (a new column would need a migration an older build cannot open). They are mixed
// into people on read, from a copy of the pages that is at most a minute old.
import type { PulsePerson } from '../../shared/pulse-types'
import { readHqPeopleFiles } from './hq-people'

const FRESH_MS = 60_000

let hqPathOf: () => string | null = () => null
let byPerson = new Map<string, string[]>()
let loadedAt = 0
let loading: Promise<void> | null = null
// Why: a read that began before the folder changed must not overwrite the newer one.
let generation = 0

/** Where the HQ folder is; no folder, no aliases. */
export function setHqAliasesSource(hqPath: () => string | null): void {
  hqPathOf = hqPath
  loadedAt = 0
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
  const run = (async () => {
    try {
      const hqPath = hqPathOf()
      const next = new Map<string, string[]>()
      if (hqPath) {
        for (const page of (await readHqPeopleFiles(hqPath)).pages) {
          const aliases = page.dossier.aliases.map((alias) => alias.trim()).filter(Boolean)
          if (page.pulsePersonId && aliases.length > 0) {
            next.set(page.pulsePersonId, aliases)
          }
        }
      }
      if (mine === generation) {
        byPerson = next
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

/** The people with `aliases` filled from the cache; a stale cache is refreshed for the next call. */
export function withHqAliases(people: PulsePerson[]): PulsePerson[] {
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
  loading = null
  generation += 1
}
