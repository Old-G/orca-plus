// Custom build (quiet-notifications): the names «Не закрывай: жду …» is matched against.
export const OWNER_NAMES_MAX_COUNT = 20
export const OWNER_NAME_MAX_LENGTH = 64

export function normalizeOwnerNames(names: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of names) {
    const name = raw.trim().slice(0, OWNER_NAME_MAX_LENGTH)
    const key = name.toLowerCase()
    if (name && !seen.has(key) && result.length < OWNER_NAMES_MAX_COUNT) {
      seen.add(key)
      result.push(name)
    }
  }
  return result
}

export function parseOwnerNamesText(text: string): string[] {
  return normalizeOwnerNames(text.split(/[,\n]/u))
}
