// Custom build (chat-retention): one run. Each chat is read again right before it goes, and it goes
// only through the user's own Delete chat. A read that fails deletes nothing more.
import type { OrcaChatUnattendedDeleteResult } from '../../native-chat/chat-deletion/orca-chat-delete'
import type { ChatPulseHold } from './chat-pulse-hold'
import { chatKeptBecause, type ChatRetentionChat } from './chat-retention-selection'

const FIRST_RUN_CHATS = 2
const RUN_CHATS = 300
const RUN_MS = 5 * 60_000

export type ChatRetentionRun = {
  at: number
  deleted: number
  refused: Record<string, number>
  kept: Record<string, number>
  /** Why the run ended early on a failure. */
  stopped: string | null
}

export type ChatRetentionReads = {
  /** Every chat, or the chat holding exactly these sessions. */
  scan: (sessionIds: readonly string[] | null) => Promise<ChatRetentionChat[]>
  /** These sessions as they are now, on the journal heads the last scan read. */
  reread: (sessionIds: readonly string[]) => ChatRetentionChat[]
}

export type ChatRetentionDeps = {
  now: () => number
  /** Yields to the app between chats; longer after a delete. */
  pause: (deleted: boolean) => Promise<void>
  /** The kill switch, asked before every chat. */
  enabled: () => boolean
  /** Reads what one run needs once. */
  open: () => Promise<ChatRetentionReads>
  hold: (chat: ChatRetentionChat) => 'pinned' | ChatPulseHold | 'question' | null
  remove: (sessionId: string, ifStill: () => boolean) => Promise<OrcaChatUnattendedDeleteResult>
  runs: {
    hasDeleted: () => boolean
    record: (run: ChatRetentionRun) => void
  }
}

const count = (counts: Record<string, number>, reason: string): void => {
  counts[reason] = (counts[reason] ?? 0) + 1
}

export async function runChatRetention(deps: ChatRetentionDeps): Promise<ChatRetentionRun | null> {
  const run: ChatRetentionRun = { at: deps.now(), deleted: 0, refused: {}, kept: {}, stopped: null }
  try {
    if (!deps.enabled()) {
      return null
    }
    // Why not «a run happened»: the small first run is the trial, and it must delete to count.
    const limit = deps.runs.hasDeleted() ? RUN_CHATS : FIRST_RUN_CHATS
    const { scan, reread } = await deps.open()
    const old: ChatRetentionChat[] = []
    for (const chat of await scan(null)) {
      const reason = chatKeptBecause(chat, run.at)
      if (reason) {
        count(run.kept, reason)
      } else {
        old.push(chat)
      }
    }
    old.sort((a, b) => a.lastActivityAt - b.lastActivityAt)
    for (const chat of old) {
      if (run.deleted >= limit || deps.now() - run.at >= RUN_MS || !deps.enabled()) {
        break
      }
      const [fresh] = await scan(chat.sessionIds)
      const reason = fresh ? (chatKeptBecause(fresh, deps.now()) ?? deps.hold(fresh)) : 'changed'
      if (reason || !fresh) {
        count(run.kept, reason ?? 'changed')
        await deps.pause(false)
        continue
      }
      // Asked again by the delete, right before it commits.
      const result = await deps.remove(fresh.sessionIds[0]!, () => {
        const [now] = reread(fresh.sessionIds)
        return (
          deps.enabled() && !!now && !chatKeptBecause(now, deps.now()) && deps.hold(now) === null
        )
      })
      if (result.outcome === 'deleted') {
        run.deleted++
      } else if (result.outcome === 'changed') {
        count(run.kept, 'changed')
      } else {
        count(run.refused, result.reason)
        if (result.reason === 'unavailable') {
          run.stopped = 'unavailable'
          break
        }
      }
      await deps.pause(true)
    }
  } catch (error) {
    run.stopped = error instanceof Error ? error.message : String(error)
  }
  deps.runs.record(run)
  return run
}
