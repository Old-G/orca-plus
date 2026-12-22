// Custom build (hq-chat-roles, owner 14.11): a chat's role in a lead's work — lead, sub-lead, worker or
// reviewer. It is set when the chat is launched (`orca agent launch --role`), kept by Orca+, handed to
// the chat's process as ORCA_CHAT_ROLE so hooks need not guess from the prompt, and shown in HQ+.

export const HQ_CHAT_ROLES = ['lead', 'sublead', 'worker', 'review'] as const
export type HqChatRole = (typeof HQ_CHAT_ROLES)[number]

/** The chat's process sees its role here; absent for a chat launched without one. */
export const ORCA_CHAT_ROLE_ENV = 'ORCA_CHAT_ROLE'

/** The launch option the CLI's `--role` travels in to the host. */
export const HQ_CHAT_ROLE_SESSION_OPTION = 'orcaChatRole'

const LABEL: Record<HqChatRole, string> = {
  lead: 'LEAD',
  sublead: 'SUB-LEAD',
  worker: 'W',
  review: 'REVIEW'
}

const ADDRESS_PREFIX: Record<HqChatRole, string> = {
  lead: 'lead',
  sublead: 'sublead',
  worker: 'w',
  review: 'review'
}

export function isHqChatRole(value: unknown): value is HqChatRole {
  return typeof value === 'string' && (HQ_CHAT_ROLES as readonly string[]).includes(value)
}

/** The role's label in titles: LEAD, SUB-LEAD, W, REVIEW. */
export function hqChatRoleLabel(role: HqChatRole): string {
  return LABEL[role]
}

/** The first word of a role chat's task in its address: lead, sublead, w, review. */
export function hqChatRoleAddressPrefix(role: HqChatRole): string {
  return ADDRESS_PREFIX[role]
}

// Why a separator is required: «W · task» is a label, «Write the tests» is not.
const LEADING_LABEL = /^\s*(?:lead|sub-?lead|w|worker|review)\s*[\u00b7:|]\s*/i

// Why only lead labels: a lead launched without `--role` (a handoff, a hand-typed prompt) is still
// named «LEAD · …», and HQ keeps it on view by that name (owner 10.12).
const LEAD_LABEL = /^\s*(sub-?)?lead\s*[\u00b7:|]/i

/** The lead role the first line of a chat's brief announces — «LEAD · …» or «SUB-LEAD · …», exact, so no
 *  ordinary sentence gets one — else null. Not «W» or «REVIEW»: a role takes tools from those chats. */
export function hqChatLeadRoleFromBrief(brief: string): HqChatRole | null {
  const label = /^(LEAD|SUB-LEAD)[ \t]*\u00b7/.exec(brief.trimStart())?.[1]
  return label ? (label === 'LEAD' ? 'lead' : 'sublead') : null
}

/** A lead or a sub-lead: a chat HQ keeps on view while it is open. */
export function hqChatRoleLeads(role: HqChatRole | null | undefined): boolean {
  return role === 'lead' || role === 'sublead'
}

/** The lead role a chat's name announces — «LEAD · …» or «SUB-LEAD · …» — else null. */
export function hqChatLeadRoleFromName(name: string | null | undefined): HqChatRole | null {
  const match = LEAD_LABEL.exec(name ?? '')
  if (!match) {
    return null
  }
  return match[1] ? 'sublead' : 'lead'
}

/** The lead role a thread address announces — `room/lead-…` or `room/sublead-…` — else null. */
export function hqChatLeadRoleFromAddress(address: string | null | undefined): HqChatRole | null {
  const match = /(?:^|\/)(sub-?)?lead-[^/]+$/.exec(address ?? '')
  return match ? (match[1] ? 'sublead' : 'lead') : null
}

const END_NUMBER = /-[1-9]\d{0,2}$/

const leadTaskOf = (address: string): string =>
  address.replace(/^.*\//, '').replace(/^(?:(?:sub-?)?lead-)+/, '')

// «Продолжи по …», «Продолжение» as an address spells them: the next chat of the same task.
const CONTINUED = /-prodolzh(?:i|enie)(?:-po)?$/

/**
 * Two lead addresses name one task in full, apart from the role label, a copy number and «continue».
 * A number at the end is a copy («…-3») only when `known` holds every address before it, as
 * `hqUniqueAddress` gives them («…», «…-2»); else it is part of the task («…-90»).
 */
export function hqSameLeadTask(a: string, b: string, known: (address: string) => boolean): boolean {
  const names = (address: string): string[] => {
    const base = address.replace(END_NUMBER, '')
    const number = Number(address.slice(base.length + 1))
    const copy =
      number > 1 &&
      known(base) &&
      Array.from({ length: number - 2 }, (_, i) => `${base}-${i + 2}`).every(known)
    return (copy ? [address, base] : [address]).map((name) =>
      leadTaskOf(name).replace(CONTINUED, '')
    )
  }
  const own = names(a)
  return names(b).some((name) => own.includes(name))
}

/** Two lead addresses look like one line of work: the same first three words. A guess, not a match. */
export function hqLikelySameLeadWork(a: string, b: string): boolean {
  const starts = (address: string): string[] =>
    [address, address.replace(END_NUMBER, '')].map((name) =>
      leadTaskOf(name).split('-').slice(0, 3).join('-')
    )
  const own = starts(a)
  return starts(b).some((name) => own.includes(name))
}

/** A chat name without a leading role label («W · », «LEAD · », «Sub-lead: »). */
export function hqStripRoleLabel(name: string): string {
  return name.replace(LEADING_LABEL, '')
}

/** A role chat's task as its address names it: the name without its label, up to its first sentence end. */
export function hqChatRoleTask(role: HqChatRole, name: string): string {
  const bare = hqStripRoleLabel(name).trim()
  const end = bare.search(/[.!?\u2026](?=\s)|\n/)
  const task = (end === -1 ? bare : bare.slice(0, end)).trim()
  return `${ADDRESS_PREFIX[role]} ${task}`.trim()
}

/** `base`, else `base-2`, `base-3`… — the first one `taken` does not hold. */
export function hqUniqueAddress(base: string, taken: (address: string) => boolean): string {
  if (!taken(base)) {
    return base
  }
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const next = `${base}-${suffix}`
    if (!taken(next)) {
      return next
    }
  }
  return `${base}-${Date.now().toString(36)}`
}
