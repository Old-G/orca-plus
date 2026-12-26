// Custom build (P3f): the one place where a plan cell becomes a project name, or none.

export type HqProgressKnownProject = { id: string; displayName: string; path: string }

/** By repo, never by the shown name: a display name may equal another project's slug. */
export type HqProgressProjectRef = { repoId: string; name: string }

const hqProjectKey = (name: string): string => name.trim().toLowerCase().replace(/[_\s]/g, '-')

/** Every spelling Orca knows a project by (its name, its folder) → the project. */
export function hqProjectNames(
  projects: readonly HqProgressKnownProject[]
): Map<string, HqProgressProjectRef> {
  const names = new Map<string, HqProgressProjectRef>()
  const add = (written: string | undefined, { id, displayName }: HqProgressKnownProject): void => {
    if (written) {
      names.set(hqProjectKey(written), { repoId: id, name: displayName })
    }
  }
  for (const project of projects) {
    add(project.displayName, project)
  }
  // Why second: the folder is the slug plans and rooms use; a display name is only an alias.
  for (const project of projects) {
    add(project.path.split(/[\\/]/).findLast(Boolean), project)
  }
  return names
}

/** The first known project a cell names: «repo/sub», «repo (note)», «a, repo» all lead to it. */
export function hqKnownProject(
  cell: string | null | undefined,
  names: ReadonlyMap<string, HqProgressProjectRef>
): HqProgressProjectRef | null {
  for (const part of (cell ?? '').replaceAll('`', '').split(/[()\\,;+|&→]| [/—–-] | и /)) {
    // Why from the end: in a path the deepest known folder is the project meant.
    for (const folder of part.split('/').toReversed()) {
      const project = names.get(hqProjectKey(folder))
      if (project) {
        return project
      }
    }
  }
  return null
}

/** The project in whose folder a file lies; the deepest one when folders nest. */
export function hqProjectAround(
  file: string,
  projects: readonly HqProgressKnownProject[]
): HqProgressProjectRef | null {
  const slashed = (path: string): string => path.replaceAll('\\', '/').replace(/\/+$/, '')
  const at = slashed(file)
  const around = projects
    .filter(({ path }) => slashed(path) && at.startsWith(`${slashed(path)}/`))
    .toSorted((a, b) => slashed(b.path).length - slashed(a.path).length)[0]
  return around ? { repoId: around.id, name: around.displayName } : null
}
