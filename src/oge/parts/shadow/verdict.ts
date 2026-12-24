import type { OgeTx } from '../../store/oge-tx'
import type { Address } from '../address/find-address'
import { leadOfChat } from '../works/live-chat'
import { chainOf } from '../works/work-chain'
import { leadsOfWork } from '../works/work-leads'
import type { OrcaRecord } from './orca-record'

/** `team`: not the chat itself but one of the same work. `new`: a fresh chat was offered. `nobody`: OGE left
 *  it to a person. `undecided`: Orca+ has no decision on record. */
export type Landed = 'right' | 'team' | 'other' | 'new' | 'nobody' | 'undecided'
/** Against what the owner chose; null when there is no record of a choice. */
export type Agrees = 'same' | 'team' | 'no' | null

/** One led the other at that moment, one goes on with the other's talk, or both led one work. */
export function sameTeam(tx: OgeTx, named: string, right: string, at: number | null): boolean {
  const works = tx.all('SELECT work_id FROM works_lead WHERE chat = ?', named)
  return (
    leadOfChat(tx, named, at) === right ||
    leadOfChat(tx, right, at) === named ||
    chainOf(tx, named).includes(right) ||
    works.some((row) => leadsOfWork(tx, String(row.work_id)).some(({ chat }) => chat === right))
  )
}

function landedAt(tx: OgeTx, chat: string, right: string, at: number | null): Landed {
  if (!right) {
    return 'other'
  }
  if (chat.startsWith(right)) {
    return 'right'
  }
  const full = tx.all('SELECT id FROM chat WHERE id >= ? AND id < ?', right, `${right}g`)[0]?.id
  return full && sameTeam(tx, chat, String(full), at) ? 'team' : 'other'
}

export function orcaLanded(tx: OgeTx, { said, at }: OrcaRecord, right: string): Landed {
  if (said === null) {
    return 'undecided'
  }
  return said === 'new' ? 'new' : landedAt(tx, said, right, at)
}

export const ogeLanded = (
  tx: OgeTx,
  address: Pick<Address, 'chat' | 'at'> | null,
  right: string
): Landed => (address?.chat ? landedAt(tx, address.chat, right, address.at) : 'nobody')

/** Did he open a chat for it? Then the one he chose began after the card was decided on. */
export function openedNew(tx: OgeTx, { at, owner }: OrcaRecord): boolean {
  const opened = owner && tx.get('chat', owner)?.opened_at
  return !!opened && at !== null && Number(opened) >= at
}

/** `named` is a chat, or null for «no chat to offer», which is what a new chat of his agrees with. */
export function agreesWithOwner(tx: OgeTx, named: string | null, orca: OrcaRecord): Agrees {
  const chosen = orca.owner
  if (!chosen) {
    return null
  }
  if (openedNew(tx, orca)) {
    return named === null ? 'same' : 'no'
  }
  if (named === null) {
    return 'no'
  }
  return named === chosen ? 'same' : sameTeam(tx, named, chosen, orca.at) ? 'team' : 'no'
}
