// Custom build (p1c-feed-delta): what `pulseBell:changed` says about the writes it stands for — the
// union of what they touched, or null when one of them did not say (it may be anything).
import type { PulseEntity } from './pulse-types'

export type PulseBellChange = { entities: PulseEntity[] | null }

/** The change a listener got, as the bell sent it; anything else (an older host sent nothing) is null. */
export function readPulseBellChange(value: unknown): PulseBellChange | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const entities: unknown = Reflect.get(value, 'entities')
  if (entities === null) {
    return { entities: null }
  }
  return Array.isArray(entities) && entities.every((entity) => typeof entity === 'string')
    ? { entities: entities as PulseEntity[] }
    : null
}

/** Whether the change may concern a reader of `wanted`; no change (the timer, a button) concerns all. */
export function pulseBellChangeTouches(
  change: PulseBellChange | null | undefined,
  wanted: readonly PulseEntity[]
): boolean {
  if (!change || !change.entities) {
    return true
  }
  return change.entities.some((entity) => wanted.includes(entity))
}
