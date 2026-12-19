// Custom build (hq-chat-pin, owner 19.12): `orca chat pin` — the owner pins a chat; cleanup never closes
// it and messages to it are never batched. The target is a session id, its 8-char prefix or a thread address.
import type { HqLiveSession } from '../../shared/hq-sessions'

export type HqChatPinResult = { sessionId: string; address: string | null; pinned: boolean }

const LIST_MAX = 5
const PREFIX_LEN = 8

/** The chat a handoff chain ends in: what the owner sees and messages go to. */
function chainEnd(rows: ReadonlyMap<string, HqLiveSession>, row: HqLiveSession): HqLiveSession {
  const seen = new Set<string>()
  let current = row
  while (current.handedOffTo && !seen.has(current.sessionId)) {
    seen.add(current.sessionId)
    const next = rows.get(current.handedOffTo)
    if (!next) {
      break
    }
    current = next
  }
  return current
}

export function resolveHqPinTarget(
  rows: readonly HqLiveSession[],
  target: string,
  pinned = true
): HqLiveSession {
  const wanted = target.trim()
  const byId = new Map(rows.map((row) => [row.sessionId, row]))
  const exact = byId.get(wanted)
  // Why: an unpin by full id takes the pin off that very chat, even after a handoff.
  if (exact && !pinned) {
    return exact
  }
  const matches = exact
    ? [exact]
    : rows.filter((row) =>
        wanted.includes('/')
          ? row.address === wanted
          : wanted.length >= PREFIX_LEN && row.sessionId.startsWith(wanted)
      )
  const ends = [
    ...new Map(matches.map((row) => [chainEnd(byId, row).sessionId, chainEnd(byId, row)])).values()
  ]
  if (ends.length === 0) {
    throw new Error(`No chat ${wanted}; \`orca hq sessions --json\` lists the chats.`)
  }
  if (ends.length > 1) {
    const list = ends
      .slice(0, LIST_MAX)
      .map((row) => `${row.sessionId} (${row.state})`)
      .join(', ')
    throw new Error(`${ends.length} chats match ${wanted}: ${list}. Pin one by its sessionId.`)
  }
  return ends[0]
}
