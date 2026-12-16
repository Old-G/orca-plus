// Custom build (hq-waiting-replies)
import { HQ_WAITING_REPLY_MAX } from '../../shared/hq-waiting-replies'

/** Codex 16.12: the bodies of one reply within the reply limit — a long one is shortened so every
 *  comment, the newest above all, still shows; the link opens the rest. */
export function fitBodies(bodies: readonly string[]): string {
  let budget = HQ_WAITING_REPLY_MAX - 2 * Math.max(0, bodies.length - 1)
  const room = new Map<number, number>()
  const byLength = bodies.map((body, index) => ({ body, index }))
  byLength.sort((a, b) => a.body.length - b.body.length)
  byLength.forEach(({ body, index }, rank) => {
    const share = Math.floor(budget / (byLength.length - rank))
    room.set(index, Math.min(body.length, share))
    budget -= room.get(index) ?? 0
  })
  return bodies
    .map((body, index) => {
      const keep = room.get(index) ?? 0
      return keep < body.length ? `${body.slice(0, Math.max(0, keep - 1))}…` : body
    })
    .join('\n\n')
}
