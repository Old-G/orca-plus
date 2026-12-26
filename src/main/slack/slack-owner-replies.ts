import { asSlackRecord } from './slack-request'

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

export type SentMessage = { channel: string; ts: string; at: number; text: string }

export function sentMessage(match: Record<string, unknown>): SentMessage {
  return {
    channel: String(asSlackRecord(match.channel).id),
    ts: String(match.ts),
    at: Math.round(Number(match.ts) * 1000),
    text: asString(match.text) ?? ''
  }
}

export function matchRoot(match: Record<string, unknown>): string | null {
  const permalink = asString(match.permalink)
  return (
    asString(match.thread_ts) ??
    (permalink && URL.canParse(permalink) ? new URL(permalink).searchParams.get('thread_ts') : null)
  )
}

/** When the owner last replied in each thread, by `channel:root`; `his` leaves out what a chat sent without him. */
export function ownerRepliesByThread(
  matches: readonly { entry: unknown }[],
  owner: string,
  his: (match: Record<string, unknown>) => boolean
): Map<string, number> {
  const last = new Map<string, number>()
  for (const { entry } of matches) {
    const match = asSlackRecord(entry)
    const root = matchRoot(match)
    if (match.user === owner && root && root !== match.ts && his(match)) {
      const thread = `${String(asSlackRecord(match.channel).id)}:${root}`
      last.set(thread, Math.max(last.get(thread) ?? 0, Math.round(Number(match.ts) * 1000)))
    }
  }
  return last
}
