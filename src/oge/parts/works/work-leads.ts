import { hqChatLeadRoleFromAddress, hqLikelySameLeadWork } from '../../../shared/hq-chat-role'
import type { OgeLink } from '../../kernel/contract'
import type { OgeRow, OgeTx } from '../../store/oge-tx'
import { earlierOf, originOf } from './work-chain'

const MAX_LEADS = 200

export type WorkLead = { chat: string; since: number | null; until: number | null }

type KnownLead = WorkLead & { to?: string }

/** Who led this work: the current lead first, then each one before. */
export function leadsOfWork(tx: OgeTx, work: string): WorkLead[] {
  return tx
    .all('SELECT * FROM works_lead WHERE work_id = ? ORDER BY steps, until DESC, chat', work)
    .map((row) => ({
      chat: String(row.chat),
      since: row.since === null ? null : Number(row.since),
      until: row.until === null ? null : Number(row.until)
    }))
}

const chatsNamed = (tx: OgeTx, ref: string): string[] =>
  tx.all('SELECT id FROM chat WHERE id = ?1 OR address = ?1', ref).map((row) => String(row.id))

/** The chat's role as a lead; one launched before roles were recorded is known by its address. */
export function leadRoleOf(chat: OgeRow | undefined): string | null {
  const role = chat?.role ?? hqChatLeadRoleFromAddress(chat?.address ? String(chat.address) : null)
  return role === 'lead' || role === 'sublead' ? role : null
}

/** Why: a worker that started its lead's next chat stands in the same records, and it never led. */
const isHelper = (chat: OgeRow | undefined): boolean =>
  !leadRoleOf(chat) && (chat?.role != null || /\/(?:w|review)-/.test(String(chat?.address ?? '')))

/** The lead that launched this lead to go on with the same task: most leads hand over just so. */
function launcherBefore(tx: OgeTx, chat: string): { chat: string; at: number } | null {
  const origin = originOf(tx, chat)
  const [own, from] = [tx.get('chat', chat), tx.get('chat', origin?.launchedBy ?? '')]
  return origin?.launchedBy &&
    leadRoleOf(from) &&
    leadRoleOf(from) === leadRoleOf(own) &&
    from?.address &&
    own?.address &&
    hqLikelySameLeadWork(String(from.address), String(own.address))
    ? { chat: origin.launchedBy, at: origin.at }
    : null
}

/** The current lead and, back through handoffs and handovers, everyone who led before it. */
function walkBack(tx: OgeTx, current: string): KnownLead[] {
  const leads = new Map<string, KnownLead>()
  const queue: Omit<KnownLead, 'since'>[] = [{ chat: current, until: null }]
  for (let i = 0; i < queue.length && leads.size < MAX_LEADS; i++) {
    const { chat, until, to } = queue[i]!
    if (leads.has(chat) || (to && isHelper(tx.get('chat', chat)))) {
      continue
    }
    const address = tx.get('chat', chat)?.address
    // Why only earlier ones: Orca+ forgets A → B once B hands back to A, and this copy does not.
    const before = tx.all(
      `SELECT from_ref, at FROM works_handover WHERE (to_chat = ? OR to_ref = ?) AND at <= ? AND from_ref <> to_chat
       ORDER BY at DESC`,
      chat,
      address ? String(address) : null,
      until ?? Number.MAX_SAFE_INTEGER
    )
    const [, handedBy] = earlierOf(tx, chat)
    const opened = Number(tx.get('chat', chat)?.opened_at ?? 0) || null
    leads.set(chat, { chat, until, to, since: before[0] ? Number(before[0].at) : opened })
    if (handedBy) {
      queue.push({ chat: handedBy, until: opened, to: chat })
    }
    const launcher = launcherBefore(tx, chat)
    if (launcher && launcher.at <= (until ?? Number.MAX_SAFE_INTEGER)) {
      queue.push({ chat: launcher.chat, until: launcher.at, to: chat })
    }
    for (const row of before) {
      queue.push(
        ...chatsNamed(tx, String(row.from_ref)).map((id) => ({
          chat: id,
          until: Number(row.at),
          to: chat
        }))
      )
    }
  }
  return [...leads.values()]
}

/** Writes the leads of `work` anew. One that no record links any more stays as a former lead. */
export function rebuildLeads(tx: OgeTx, work: string): string[] {
  const plan = tx.all('SELECT lead FROM works_plan WHERE work_id = ?', work)[0]
  const known = leadsOfWork(tx, work)
  const leads = plan?.lead ? walkBack(tx, String(plan.lead)) : []
  const now = tx.now()
  for (const lead of known) {
    if (!leads.some(({ chat }) => chat === lead.chat)) {
      leads.push({ ...lead, until: lead.until ?? now })
    }
  }
  tx.all('DELETE FROM works_lead WHERE work_id = ?', work)
  leads.forEach((lead, steps) =>
    tx.all(
      'INSERT INTO works_lead VALUES (?, ?, ?, ?, ?)',
      work,
      lead.chat,
      lead.since,
      lead.until,
      steps
    )
  )
  tx.setLinks(
    `works:leads:${work}`,
    leads.flatMap((lead): OgeLink[] =>
      lead.to
        ? [
            {
              from: { type: 'chat', id: lead.chat },
              rel: 'handed_to',
              to: { type: 'chat', id: lead.to },
              at: lead.until ?? now
            }
          ]
        : []
    )
  )
  return leads.map(({ chat }) => chat)
}
