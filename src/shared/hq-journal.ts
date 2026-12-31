// Custom build (hq-plus-journal): HQ+'s event journal — one record per thing that happened, each
// saying which room (HQ space) it belongs to and whose move it is next (`needs`). Agents read it
// through `orca hq events`; the stores it points at (waitings, drafts, decisions, inbox) stay as they are.
import { hqChatRoleTask, hqUniqueAddress, type HqChatRole } from './hq-chat-role'

/** Events of HQ+ itself, above the rooms. */
export const HQ_JOURNAL_ALL_ROOMS = '_all'
/** A record whose project no room claims; HQ+ asks the owner once where it belongs. */
export const HQ_JOURNAL_UNASSIGNED = '_unassigned'

export const HQ_JOURNAL_STATUSES = ['open', 'done', 'dropped'] as const
export type HqJournalStatus = (typeof HQ_JOURNAL_STATUSES)[number]

export const HQ_JOURNAL_TITLE_MAX = 140
export const HQ_JOURNAL_BODY_MAX = 4096

export const HQ_JOURNAL_KIND = {
  waitingOpen: 'waiting.open',
  waitingDone: 'waiting.done',
  approveRequest: 'approve.request',
  approveResult: 'approve.result',
  chatReport: 'chat.report',
  personReply: 'person.reply',
  reviewFinding: 'review.finding',
  crossRead: 'cross-read',
  /** A message handed to a chat by another chat or by HQ+ (`orca chat send`). */
  chatMessage: 'chat.message',
  sessionHandoff: 'session.handoff',
  /** Custom build (hq-plus-sessions): the dispatcher's moves — a chat opened, given more work in
   *  its thread, work queued for later, a chat closed to History, and what it would do in report mode. */
  sessionOpen: 'session.open',
  sessionContinue: 'session.continue',
  sessionQueued: 'session.queued',
  sessionClose: 'session.close',
  sessionPlan: 'session.plan',
  /** Custom build (hq-closed-loop): a background job's report (`orca hq job`). */
  jobReport: 'job.report',
  /** Custom build (router feedback R5a): where a routed card went — or why it did not. */
  routerOutcome: 'router.outcome'
} as const

/** Custom build (hq-closed-loop): the owner's answer that asks a job to take back what it learned. */
export const HQ_JOB_UNDO = 'undo'

/** Custom build (hq-owner-words, T44): the owner's words on a card on their way to a chat, and why they did
 *  not get there; the second stays open until they do. */
export const HQ_OWNER_WORDS_SOURCE = 'hq-owner-words'
export const HQ_OWNER_WORDS_UNDELIVERED_SOURCE = 'hq-owner-words-undelivered'

/** Custom build (hq-phone-press): the owner's card with a message that did not go; its text is nowhere else. */
export const HQ_PHONE_UNSENT_SOURCE = 'phone-unsent'
/** The dedupe key of the owner's own message, before its send id; its card's is `phone-unsent:<send id>:…`. */
export const HQ_OWNER_SEND_KEY = 'owner-send:'
/** Custom build (hq-lead-batch): the owner's card with messages no Lead took. */
export const HQ_LEAD_BATCH_SOURCE = 'lead-batch'
/** The owner's card about a worker's report nobody took. */
export const HQ_DELIVERY_CARD_SOURCE = 'worker-report-recovery'

/** Custom build (hq-owner-cards, VP9): cards with messages that did not go. Only the owner closes them (or a
 *  newer card that takes their messages over): the chat's next report or turn does not answer them. */
export const HQ_UNDELIVERED_CARD_SOURCES: readonly string[] = [
  HQ_PHONE_UNSENT_SOURCE,
  HQ_LEAD_BATCH_SOURCE
]
/** Rows of a chat's reports that are the owner's cards, never the chat's own words. */
export const HQ_OWNER_CARD_SOURCES: readonly string[] = [
  ...HQ_UNDELIVERED_CARD_SOURCES,
  HQ_DELIVERY_CARD_SOURCE
]
export const isHqUndeliveredCard = (row: { source: string | null }): boolean =>
  row.source !== null && HQ_UNDELIVERED_CARD_SOURCES.includes(row.source)

/** Who moves next: `nobody`, the owner (`owner:decide|approve|reply`), an agent (`agent:<address>`,
 *  `agent:new`) or a person (`person:<id>`). */
const NEEDS = /^(?:nobody|owner:(?:decide|approve|reply)|agent:\S{1,200}|person:\S{1,200})$/

export function isHqJournalNeeds(value: string): boolean {
  return NEEDS.test(value)
}

/** `--needs owner` matches every `owner:*`; a full value matches only itself. */
export const HQ_JOURNAL_NEEDS_PARTIES = ['nobody', 'owner', 'agent', 'person'] as const
export type HqJournalNeedsParty = (typeof HQ_JOURNAL_NEEDS_PARTIES)[number]

export type HqJournalLink = {
  kind: 'mr' | 'commit' | 'clickup' | 'slack' | 'artifact' | 'file' | 'url'
  url?: string
  id?: string
}

export type HqJournalEntry = {
  /** `e-<uuid>`. */
  id: string
  at: number
  /** The room's slug, HQ_JOURNAL_ALL_ROOMS or HQ_JOURNAL_UNASSIGNED. */
  workspace: string
  kind: string
  project: string | null
  /** The thread's `<project>/<task>`, once one is known. */
  address: string | null
  sessionId: string | null
  personId: string | null
  /** One line, at most HQ_JOURNAL_TITLE_MAX. */
  title: string
  body: string | null
  needs: string
  status: HqJournalStatus
  replyTo: string | null
  refKind: string | null
  refId: string | null
  links: HqJournalLink[]
  /** Who wrote it: `approve-gate`, `slack-reader`, `codex-review`, `hq-plus`… */
  source: string
  dedupeKey: string | null
}

export type HqJournalInput = Omit<HqJournalEntry, 'id' | 'at' | 'status' | 'links' | 'body'> & {
  at?: number
  status?: HqJournalStatus
  links?: HqJournalLink[]
  body?: string | null
  /** How sure the source is of the room: `firm` (a room claims it) moves a row placed elsewhere,
   *  `fallback` moves only a row nobody had placed; absent, a written row never moves. */
  placement?: 'firm' | 'fallback'
  /** One open row per kind and ref: this one settles the ref's older open rows of its kind. */
  supersedes?: boolean
}

export type HqJournalRecordResult = { added: number; settled: number; moved: number }

/** What a journal read returns to a caller that may see every room: no bodies, no links. */
export type HqJournalHeader = Pick<
  HqJournalEntry,
  'id' | 'at' | 'workspace' | 'kind' | 'project' | 'address' | 'title' | 'needs' | 'status'
>

/** Custom build (hq-plus-ui): a project's newest work row within one time slot. */
export type HqJournalActivity = {
  project: string
  workspace: string
  at: number
  sessionId: string | null
}

export type HqJournalQuery = {
  /** Only these rooms; absent = every room. */
  workspaces?: readonly string[]
  since?: number
  project?: string
  /** A party (`owner`) or one exact value (`owner:approve`). */
  needs?: string
  status?: HqJournalStatus
  /** One kind, or a family with a trailing `*` (`approve.*`). */
  kind?: string
  limit?: number
  /** Custom build (hq-plus-reports): one thread, or one session's rows. */
  address?: string
  sessionId?: string
  source?: string
  /** Custom build (hq-owner-cards): only what chats said, without the owner's cards. */
  withoutOwnerCards?: boolean
  /** Custom build (hq-owner-cards): what `orca hq` prints, so any agent may read it: neither a card with an
   *  unpaired phone's words (a message or the note of a permission) nor the message row they were written
   *  down in before they were taken back. */
  withoutUnsentWords?: boolean
  /** Custom build (pulse-hot-indexes): the one row written under this key. */
  dedupeKey?: string
  /** Custom build (hq-fix-now-p1-only): rows pointing at this ref, e.g. one Codex report's findings. */
  refId?: string
  /** Oldest first, as a thread reads; newest first otherwise. */
  oldestFirst?: boolean
  /** Exclusive chronological cursor, including rows with identical timestamps. */
  afterEntry?: string
  /** Custom build (hq-plus-ask): rows holding every word of it, see hqJournalMatches. */
  text?: string
}

/** `hq.events`: HQ+ gets every room's headings; a room's chat gets its room's whole entries. */
export type HqEventsResult =
  | { scope: 'overview'; headers: HqJournalHeader[] }
  | { scope: 'room'; room: string; roomName: string | null; entries: HqJournalEntry[] }

/** `hq.whoami`: where the calling chat works. */
export type HqWhoami = {
  sessionId: string | null
  /** A chat in the HQ repo: HQ+, which sees every room's headings. */
  overview: boolean
  room: string | null
  roomName: string | null
  project: string | null
  address: string | null
  task: string | null
  worktreeId: string | null
  /** Custom build (hq-plus-room-mcp): MCP servers the room's chats start without; absent from an
   *  older Orca. */
  mcpHidden?: string[]
}

export const HQ_JOURNAL_DEFAULT_LIMIT = 50
export const HQ_JOURNAL_MAX_LIMIT = 500

export const HQ_SESSION_STATES = ['queued', 'working', 'waiting', 'done', 'closed'] as const
export type HqSessionState = (typeof HQ_SESSION_STATES)[number]

/** One agent chat and the thread it works on. */
export type HqSession = {
  sessionId: string
  address: string | null
  agent: string | null
  worktreeId: string | null
  workspace: string
  project: string | null
  state: HqSessionState
  contextPct: number | null
  openedAt: number
  lastActivityAt: number
  closedAt: number | null
  parentSessionId: string | null
  taskRef: string | null
}

/** A sighting of the session at `at`; fields left null keep what is known. */
export type HqSessionInput = Omit<HqSession, 'openedAt' | 'lastActivityAt' | 'closedAt'> & {
  at: number
}

/** A journal title: one line, at most HQ_JOURNAL_TITLE_MAX. */
export function hqJournalTitle(value: string): string {
  const line = value.replace(/\s+/g, ' ').trim()
  return line.length > HQ_JOURNAL_TITLE_MAX
    ? `${line.slice(0, HQ_JOURNAL_TITLE_MAX - 1).trimEnd()}…`
    : line
}

export function hqJournalBody(value: string | null | undefined): string | null {
  // Why not trimmed: a long message is kept in parts, and a cut can fall on a space.
  return value?.trim() ? value.slice(0, HQ_JOURNAL_BODY_MAX) : null
}

// Custom build (hq-plus-ask): «what did we decide about X» finds its rows by words.
function foldText(value: string): string {
  return value.toLocaleLowerCase().replace(/\u0451/g, '\u0435')
}

/** True when every word of `text` (as written, so a root like «анн» finds «Анне») is in the
 *  row's title, body, project, address, kind or links. */
export function hqJournalMatches(entry: HqJournalEntry, text: string): boolean {
  const haystack = foldText(
    [
      entry.title,
      entry.body ?? '',
      entry.project ?? '',
      entry.address ?? '',
      entry.kind,
      ...entry.links.map((link) => link.url ?? link.id ?? '')
    ].join('\n')
  )
  return foldText(text)
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word))
}

const SINCE_UNIT_MS: Readonly<Record<string, number>> = {
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000
}

/** `24h`, `90m`, `7d`, `2w` or an ISO date → epoch ms; null when it is neither. */
export function parseHqJournalSince(value: string, now: number): number | null {
  const relative = /^(\d{1,5})([mhdw])$/.exec(value.trim())
  const unit = relative ? SINCE_UNIT_MS[relative[2] ?? ''] : undefined
  if (relative && unit) {
    return now - Number(relative[1]) * unit
  }
  const at = Date.parse(value)
  return Number.isNaN(at) ? null : at
}

// Custom build (hq-plus-reports): thread addresses, turn reports, threads and messages between chats.

const CYRILLIC: Readonly<Record<string, string>> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya'
}

/** Lower-case latin, digits and dashes, Cyrillic spelled out, so it is typed in a shell as is. */
export function hqSlug(value: string): string {
  return [...value.toLowerCase()]
    .map((char) => CYRILLIC[char] ?? char)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '')
}

/** `<project>/<task>`, each part an hqSlug. */
export function hqThreadAddress(project: string | null, task: string): string | null {
  const head = hqSlug(project ?? 'chat') || 'chat'
  const tail = hqSlug(task)
  return tail ? `${head}/${tail}` : null
}

/**
 * Custom build (chat-send-anywhere): the address a chat gets before it names one — by its name, else
 * its session id's tail. Custom build (hq-chat-roles, owner 14.11): a chat with a role is
 * `<project>/<w|lead|sublead|review>-<task>`; an address `taken` by another chat gets `-2`, `-3`…
 */
export function hqChatAddress(
  project: string | null,
  name: string | null,
  sessionId: string,
  extra: { role?: HqChatRole | null; taken?: (address: string) => boolean } = {}
): string {
  const { role, taken } = extra
  const tail = sessionId.slice(-8).toLowerCase()
  const base =
    (name ? hqThreadAddress(project, role ? hqChatRoleTask(role, name) : name) : null) ??
    (role ? hqThreadAddress(project, hqChatRoleTask(role, tail)) : null) ??
    hqThreadAddress(project, tail) ??
    `${hqSlug(project ?? 'chat') || 'chat'}/${tail}`
  return taken ? hqUniqueAddress(base, taken) : base
}

const ADDRESS = /^[a-z0-9][a-z0-9_.-]{0,80}\/[a-z0-9][a-z0-9_.-]{0,80}$/

export function isHqThreadAddress(value: string): boolean {
  return ADDRESS.test(value)
}

/** The `source` of rows a chat wrote itself with `orca hq report`. */
export const HQ_JOURNAL_REPORT_SOURCE = 'chat-report'

/** `orca hq report`: what a turn did, what it asks the owner, what comes next. */
export type HqReportInput = {
  done: string
  ask?: string
  options?: string[]
  next?: string
  /** `person:<name or id>` the work now waits on. */
  blockedBy?: string
  links?: string[]
  /** Names this chat's thread; kept for later reports and handoffs. */
  address?: string
}

export type HqReportResult = { entry: HqJournalEntry; address: string }

export type HqThreadResult = {
  address: string
  /** Oldest first; a row answering another names it in `replyTo`. */
  entries: HqJournalEntry[]
  sessions: HqSession[]
}

export type HqChatSendResult = {
  entry: HqJournalEntry
  sessionId: string
  reopened: boolean
  /** Custom build (hq-lead-batch): held for the Lead's next batch, which goes by this time at the latest. */
  heldUntil?: number
  /** Custom build (hq-lead-reassign): the old Lead it was sent to; it went to the chat's Lead now. */
  forwardedFrom?: string
  /** Custom build (hq-handoff-parked, T7): `forwardedFrom` handed off; the chat that continues it took it. */
  handedOff?: true
  /** Custom build (hq-cold-handoff, L3): the chat named was quiet and full; a new chat started from its
   *  report took the message instead, `sessionId`. */
  coldHandoff?: true
}
