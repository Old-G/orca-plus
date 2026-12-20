import { holdRequest, legacyGeneration } from './hq-incoming-hold'

// Recording a successful Do removes its scout row before the new worktree is ready.
const created = new Map<string, { task: string; expires: number; generation: number }>()

export function noteLegacyCreation(id: string, task?: string) {
  const now = Date.now()
  for (const [key, entry] of created) {
    if (entry.expires <= now) {
      created.delete(key)
    }
  }
  if (task && !holdRequest(id)) {
    created.set(id, { task, expires: now + 5 * 60_000, generation: legacyGeneration() })
  }
}

export function claimLegacyCreation(id: string, task: string) {
  const entry = created.get(id)
  if (
    !entry ||
    entry.task !== task ||
    entry.generation !== legacyGeneration() ||
    entry.expires <= Date.now() ||
    holdRequest(id)
  ) {
    return false
  }
  created.delete(id)
  return true
}
