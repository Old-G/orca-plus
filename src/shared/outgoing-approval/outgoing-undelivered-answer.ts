// Custom build (phone-permission): what the pulse RPCs show of an answer its asking chat does not have. Any
// agent may call them; the owner's own card reads the database, not these.
import type { PulseDecision, PulseEvent } from '../pulse-types'

function without<T extends object>(value: T, ...keys: string[]): T {
  const rest = { ...value }
  for (const key of keys) {
    Reflect.deleteProperty(rest, key)
  }
  return rest
}

function withoutWords<T>(context: T): T {
  if (!context || typeof context !== 'object') {
    return context
  }
  const state: unknown = Reflect.get(context, 'permissionDelivery')
  return state && state !== 'delivered'
    ? without(context, 'permissionText', 'permissionNote')
    : context
}

export const decisionForAgents = (decision: PulseDecision): PulseDecision => ({
  ...decision,
  sentContext: withoutWords(decision.sentContext)
})

/** Why no words of any journal row: they are read through `orca hq events`, which keeps to the caller's
 *  room and leaves out what was taken back. */
export function eventForAgents(event: PulseEvent): PulseEvent {
  const { payload } = event
  if (!payload || typeof payload !== 'object') {
    return event
  }
  if (event.entity === 'journal') {
    return { ...event, payload: without(payload, 'title', 'body') }
  }
  if (event.kind === 'decision.context') {
    return { ...event, payload: withoutWords(payload) }
  }
  return 'sentContext' in payload
    ? { ...event, payload: { ...payload, sentContext: withoutWords(payload.sentContext) } }
    : event
}
