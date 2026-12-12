// Custom build (hq-fix-start-retry): a fixing chat's start, read from its journal.
import { journalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'
import { readJournalTurnOpenerRows } from '../native-chat/agent-session-journal/items/journal-turn-opener-rows'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readStructuredJournalPage } from '../runtime/orchestration/workers/archives/structured-worker-journal-page'
import { hqFixerStartOf, type HqFixerStart } from './hq-fixer-start'

/** The chat's start from its newest `limit` rows; null when its journal cannot be read. */
export async function readHqFixerStart(
  sessionId: string,
  limit: number
): Promise<HqFixerStart | null> {
  const page = await readStructuredJournalPage(sessionId, limit)
  if (!page) {
    return null
  }
  // Why (Codex P1 12.12): a turn names its opener by the Claude echo id; the journal's aliases lead to our
  // row. A reader-pool read opens no conversation; unread aliases confirm nothing (the safe side).
  const host = getStructuredAgentSessionHost()
  const rows = host
    ? await readJournalTurnOpenerRows(
        journalSqlReads(host.deps.journalDatabase.readers, sessionId),
        page.items
      ).catch(() => null)
    : null
  return hqFixerStartOf(page.items, { openerIds: rows?.openerIds, submissions: page.submissions })
}
