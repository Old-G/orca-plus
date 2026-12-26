// Custom build (P3f): the one place where a plan cell becomes a project name, or none.

export type HqProgressKnownProject = { displayName: string; path: string }

export const hqProjectKey = (name: string): string =>
  name.trim().toLowerCase().replace(/[_\s]/g, '-')

/** Every spelling Orca knows a project by (its name, its folder) → the name it shows. */
export function hqProjectNames(projects: readonly HqProgressKnownProject[]): Map<string, string> {
  const names = new Map<string, string>()
  for (const { displayName, path } of projects) {
    const folder = path.split(/[\\/]/).findLast(Boolean)
    if (folder) {
      names.set(hqProjectKey(folder), displayName)
    }
  }
  // Why second: a shown name wins over another project's folder of the same spelling.
  for (const { displayName } of projects) {
    names.set(hqProjectKey(displayName), displayName)
  }
  return names
}

/** The first known project a cell names: «repo/sub», «repo (note)», «a, repo» all lead to it. */
export function hqKnownProject(
  cell: string | null | undefined,
  names: ReadonlyMap<string, string>
): string | null {
  for (const part of (cell ?? '').replaceAll('`', '').split(/[()\\,;+|&→]| [/—–-] | и /)) {
    // Why from the end: in a path the deepest known folder is the project meant.
    for (const folder of part.split('/').toReversed()) {
      const name = names.get(hqProjectKey(folder))
      if (name) {
        return name
      }
    }
  }
  return null
}
