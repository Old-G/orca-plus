// Custom build (T17a): logs/hq-sweep.log — why the HQ sweep left a chat open. One line per chat each time
// its reason changes, not every sweep, so a day's file shows what keeps chats from closing.
import { writeHqLogFile } from '../hq-today/hq-router-log'
import type { HqHeldLog } from './hq-session-cleanup'

const REMEMBERED_CHATS = 1000

export function hqSweepHeldLog(
  write: (line: string) => void = (line) => writeHqLogFile('hq-sweep.log', line),
  now: () => number = Date.now
): HqHeldLog {
  const last = new Map<string, string>()
  return (sessionId, label, why) => {
    if (why === null) {
      last.delete(sessionId)
      return
    }
    if (last.get(sessionId) === why) {
      return
    }
    last.delete(sessionId)
    last.set(sessionId, why)
    if (last.size > REMEMBERED_CHATS) {
      const oldest = last.keys().next().value
      if (oldest !== undefined) {
        last.delete(oldest)
      }
    }
    write(`${new Date(now()).toISOString()} ${sessionId} ${label} stays open: ${why}\n`)
  }
}
