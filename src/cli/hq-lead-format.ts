// Custom build (hq-lead-of, A1): what `orca hq lead` prints.
import type { HqLeadResult } from '../shared/hq-lead-of'

export function formatHqLead(lead: HqLeadResult): string {
  const name = lead.address ? `${lead.address} (${lead.sessionId})` : lead.sessionId
  const state = lead.open === null ? '' : lead.open ? ' — open' : ' — closed'
  const lines = [
    lead.plan ? `Lead of ${lead.plan}: ${name}${state}` : `Supervising chat · ${name}${state}`
  ]
  if (lead.handedOffFrom) {
    lines.push(`The plan names ${lead.handedOffFrom}; it handed off to this chat.`)
  }
  if (lead.open === false) {
    lines.push(
      'The chat is closed. An explicit `orca chat send lead --revive "…"` will try to reopen it.'
    )
  } else {
    lines.push('Send to it: orca chat send lead "…"')
  }
  return lines.join('\n')
}
