import type { OgeVerifyContext } from '../kernel/part'
import { CORE_SOURCES } from '../read-orca/pulse-core-sources'
import { openPulse } from '../read-orca/pulse-source'

const TABLE_OF: Record<string, string> = {
  people: 'person',
  works: 'work',
  sessions: 'chat',
  waitings: 'wait',
  conversation_messages: 'message'
}

/** Rows in the live base against rows in OGE, table by table. */
export function verifyCore({ tx, pulseDb }: OgeVerifyContext): string[] {
  const pulse = openPulse(pulseDb)
  try {
    return CORE_SOURCES.filter((source) => TABLE_OF[source.name]).map((source) => {
      const live = pulse
        .prepare(
          `SELECT COUNT(*) AS n FROM ${source.from} ${source.where ? `WHERE ${source.where}` : ''}`
        )
        .get()?.n
      const mine = tx.all(`SELECT COUNT(*) AS n FROM ${TABLE_OF[source.name]}`)[0]?.n
      return `READ ${source.name} ${mine}/${live}`
    })
  } finally {
    pulse.close()
  }
}
