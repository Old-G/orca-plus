import type { HqRouterNoChat } from '../../shared/hq-router-fallback'
import type { HqIntake } from '../../shared/hq-slack-intake'
import type { HqRouterStop } from '../../shared/hq-router-stop'

/** The card with the limit note set or cleared; the same card when nothing changes, so a poll does not rewrite it. */
export function withLimit(card: HqIntake, limit: HqRouterNoChat['limit'] | null): HqIntake {
  const old = card.noChat?.limit
  if (!card.noChat || (old?.free === limit?.free && old?.min === limit?.min)) {
    return card
  }
  const { limit: _old, ...rest } = card.noChat
  return { ...card, noChat: limit ? { ...rest, limit } : rest }
}

/** The card with the reason its start placed it nowhere, or without one; its route stays as it was. */
export function withStop(
  card: HqIntake,
  stop: HqRouterStop | null,
  pick: HqRouterNoChat | undefined = card.noChat
): HqIntake {
  if ((card.noChat?.stop ?? null) === stop || !pick) {
    return card
  }
  const { stop: _old, ...rest } = card.noChat ?? pick
  return { ...card, noChat: stop ? { ...rest, stop } : rest }
}

/** The card told why no HQ chat opened; `note` gets the log line only when that reading is new, not every poll. */
export function limitRefusal(
  card: HqIntake,
  free: number | null,
  min: number,
  note: (line: string) => void
): HqIntake {
  const limit = { free: free !== null && Number.isFinite(free) ? Math.floor(free) : null, min }
  const next = withLimit(card, limit)
  if (next !== card) {
    note(
      `no chat → HQ chat not started: ${limit.free === null ? 'limit unreadable' : `${limit.free}% free < ${min}%`}`
    )
  }
  return next
}
