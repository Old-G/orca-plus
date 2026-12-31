// Custom build (hq-fix-start-retry): a fixing chat's start, read from its journal.
import { journalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'
import { readJournalTurnOpenerRows } from '../native-chat/agent-session-journal/items/journal-turn-opener-rows'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  readStructuredJournalPage,
  readStructuredJournalUntil
} from '../runtime/orchestration/workers/archives/structured-worker-journal-page'
import { isTextBlock } from '../../shared/native-chat/native-chat-types'
import { hqFixerStartOf, hqNamesFinding, type HqFixerStart } from './hq-fixer-start'

/** Why a cap: a finding no message names would read a chat's whole history on every look (31.12: 1000 rows at most). */
const MAX_PAGES = 10

/** The chat's start from its newest `limit` rows, or, with `findings`, from as far back as the messages that
 *  handed them over; null when its journal cannot be read. */
export async function readHqFixerStart(
  sessionId: string,
  limit: number,
  findings: readonly string[] = []
): Promise<HqFixerStart | null> {
  const page =
    findings.length === 0
      ? await readStructuredJournalPage(sessionId, limit)
      : await readStructuredJournalUntil(sessionId, MAX_PAGES, (items) => {
          const asked = items.flatMap(({ body }) =>
            body.kind === 'message' && body.role === 'user'
              ? body.blocks.filter(isTextBlock).map((block) => block.text)
              : []
          )
          return findings.every((id) => asked.some((text) => hqNamesFinding(text, id)))
        })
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
