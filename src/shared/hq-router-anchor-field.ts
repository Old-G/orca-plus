/** Router v4 T5: the anchor hint a stored route carries; anything unreadable is dropped. */
export function hqRouteAnchorField(raw: unknown): {
  anchor?: { target: string | null; why: string }
} {
  if (!raw || typeof raw !== 'object') {
    return {}
  }
  const why = Reflect.get(raw, 'why')
  const target = Reflect.get(raw, 'target')
  return typeof why === 'string' && why
    ? { anchor: { target: typeof target === 'string' && target ? target : null, why } }
    : {}
}
