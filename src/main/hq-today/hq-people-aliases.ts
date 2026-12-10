// Custom build (hq-aliases): other names of a person live on their HQ page (`aliases:`), not in the
// pulse database (a new column would need a migration an older build cannot open). They are mixed
// into people on read, from a copy of the pages that is at most a minute old.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { HQ_PEOPLE_DIR } from '../../shared/hq-people'
import type { PulsePerson } from '../../shared/pulse-types'
import { PERSON_ID_KEY, readFrontValue } from '../hq-pulse-mirror/hq-pulse-pages'
import { readHqPeopleFiles } from './hq-people'
import { readHqPersonDossier } from './hq-person-dossier'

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
          const aliases = page.dossier.aliases.map((alias) => alias.trim()).filter(Boolean)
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

/** Cold-cache read, in one go: the same pages, aliases only. Never throws. */
function readAliasesSync(hqPath: string): Map<string, string[]> {
  const next = new Map<string, string[]>()
  const dir = join(hqPath, HQ_PEOPLE_DIR)
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return next
  }
  for (const name of names.filter((entry) => entry.endsWith('.md'))) {
    try {
      const markdown = readFileSync(join(dir, name), 'utf8')
      const personId = readFrontValue(markdown, PERSON_ID_KEY)
      const aliases = readHqPersonDossier(markdown)
        .aliases.map((alias) => alias.trim())
        .filter(Boolean)
      if (personId && aliases.length > 0) {
        next.set(personId, aliases)
      }
    } catch {
      // one unreadable page does not hide the others
    }
  }
  return next
}

function warmUpSync(): void {
  try {
    const hqPath = hqPathOf()
    byPerson = hqPath ? readAliasesSync(hqPath) : new Map()
    loadedFor = hqPath
    loadedAt = Date.now()
    // Why: no folder is a settled answer too; the next setHqAliasesSource makes it cold again.
    warm = true
  } catch (error) {
    console.warn('[hq-aliases] cold read failed:', error instanceof Error ? error.message : error)
  }
}

/** The people with `aliases` filled from the cache; a cold cache is read now, a stale one for the next call. */
export function withHqAliases(people: PulsePerson[]): PulsePerson[] {
  if (warm && hqPathOf() !== loadedFor) {
    // The HQ folder changed under us: nothing read from the old one is kept.
    byPerson = new Map()
    warm = false
    generation += 1
    loading = null
  }
  if (!warm) {
    warmUpSync()
  }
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
