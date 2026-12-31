// Custom build (hq-plus-chat-tree, owner 04.11): which chat started which — the facts HQ+'s «By work»
// tree is drawn from. A link is written when a chat runs `orca agent launch`, never by `orca chat send`; a
// handoff is the same chat going on, so it is a continuation, never a child.

export const HQ_CHAT_LINK_VIA = ['launch', 'send'] as const
export type HqChatLinkVia = (typeof HQ_CHAT_LINK_VIA)[number]

/** `sessionId` was started by `parentSessionId`; as `send`, moved under it by a reassign with no launch. */
export type HqChatLink = {
  sessionId: string
  parentSessionId: string
  via: HqChatLinkVia
  at: number
}

/** `sessionId` continues `fromSessionId` after a handoff. */
export type HqChatContinuation = { sessionId: string; fromSessionId: string }

export type HqChatLinksResult = {
  links: HqChatLink[]
  continues: HqChatContinuation[]
  /** With `links: 'stored'`: the chats a lead move speaks for, so an older link of theirs is void. */
  moved?: string[]
  projectLabels?: Record<string, string>
  projectAliases?: Record<string, string[]>
  /** A part's slug → its parent project's slug (`parts` in board-projects.json). */
  projectParts?: Record<string, string>
  leadTitles?: {
    sessionId: string
    workspace: string
    title: string
    project?: string
    label?: string
    displayOnly?: true
  }[]
}

export function isHqChatContinuations(value: unknown): value is HqChatContinuation[] {
  return (
    Array.isArray(value) &&
    value.every(
      (step) => step && typeof step.sessionId === 'string' && typeof step.fromSessionId === 'string'
    )
  )
}

export function isHqChatLinksResult(value: unknown): value is HqChatLinksResult {
  if (!value || typeof value !== 'object') {
    return false
  }
  const links = Reflect.get(value, 'links')
  const continues = Reflect.get(value, 'continues')
  const aliases = Reflect.get(value, 'projectAliases')
  const labels = Reflect.get(value, 'projectLabels')
  const parts = Reflect.get(value, 'projectParts')
  const titles = Reflect.get(value, 'leadTitles')
  const moved = Reflect.get(value, 'moved')
  return (
    (moved === undefined ||
      (Array.isArray(moved) && moved.every((id) => typeof id === 'string'))) &&
    (aliases === undefined ||
      (!!aliases &&
        typeof aliases === 'object' &&
        !Array.isArray(aliases) &&
        Object.values(aliases).every(
          (names) => Array.isArray(names) && names.every((name) => typeof name === 'string')
        ))) &&
    (parts === undefined ||
      (!!parts &&
        typeof parts === 'object' &&
        !Array.isArray(parts) &&
        Object.values(parts).every((name) => typeof name === 'string'))) &&
    (labels === undefined ||
      (!!labels &&
        typeof labels === 'object' &&
        !Array.isArray(labels) &&
        Object.values(labels).every((name) => typeof name === 'string'))) &&
    (titles === undefined ||
      (Array.isArray(titles) &&
        titles.every(
          (entry) =>
            entry &&
            typeof entry.sessionId === 'string' &&
            typeof entry.workspace === 'string' &&
            typeof entry.title === 'string' &&
            (entry.displayOnly === undefined || entry.displayOnly === true) &&
            (entry.project === undefined || typeof entry.project === 'string') &&
            (entry.label === undefined || typeof entry.label === 'string')
        ))) &&
    Array.isArray(links) &&
    links.every(
      (link) =>
        link &&
        typeof link.sessionId === 'string' &&
        typeof link.parentSessionId === 'string' &&
        HQ_CHAT_LINK_VIA.includes(link.via)
    ) &&
    isHqChatContinuations(continues)
  )
}

// Custom build (hq-lead-reassign, owner 16.11): `orca hq reassign` — a Lead's chats go to another Lead.

/** A chat as `orca hq reassign` names it: its thread address when it has one, and its session now. */
export type HqLeadReassignChat = {
  address: string | null
  sessionId: string
  name: string | null
}

/** Custom build (hq-lead-reassign, T13 25.11): `--from none` takes chats that have no Lead; `--to none`
 *  gives such a chat back to no Lead (the undo). Also the old-Lead key of such a chat's move row. */
export const HQ_REASSIGN_NO_LEAD = 'none'

/** Custom build (hq-reassign-close, T4): the old Lead's tab after a whole team's move. `would close` —
 *  a dry run; `after turn` — it closes once its turn ends (looked at for 10 min); `kept` — `--keep-old`;
 *  `leads again` — it was given chats back meanwhile. */
export type HqLeadReassignOldLeadTab =
  | 'closed'
  | 'after turn'
  | 'would close'
  | 'kept'
  | 'leads again'
  | 'not closed'

export type HqLeadReassignResult = {
  dryRun: boolean
  /** Null: the chats had no Lead (`--from none`). */
  from: HqLeadReassignChat | null
  /** Null: the chats have no Lead now (`--to none`). */
  to: HqLeadReassignChat | null
  /** Moved under the new Lead (or, in a dry run, would be). */
  moved: HqLeadReassignChat[]
  /** Under the old Lead and left there, with why. */
  kept: (HqLeadReassignChat & { why: string })[]
  /** Plan files whose `Lead chat:` line now names the new Lead. */
  plans: string[]
  /** Messages held for the old Lead that went to the new one with its notice. */
  heldHandedOver: number
  toldNewLead: boolean
  /** No chat was open to move, but the old Lead's successor is on record now (in a dry run, would be). */
  handover?: true
  /** Absent: the old Lead's tab is left as it was (a part of the team moved, or it was not open). */
  oldLeadTab?: HqLeadReassignOldLeadTab
  /** Custom build (hq-close-keeps-messages, T2c): the unsent messages that kept its tab open. */
  oldLeadWaiting?: number
}
