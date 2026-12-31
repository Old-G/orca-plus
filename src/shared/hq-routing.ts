// Custom build (hq-plus-routing): HQ's routing.yaml — «an event of this kind → this action», which
// Orca+ carries out by itself and notes in the journal. The first kind it acts on is the evening
// Codex review: serious findings open a fixing chat per project, the minor ones wait.
import type { HqReplyRouteAction, HqReplyRule } from './hq-reply-routing'
import type { HqLadder } from './hq-ladder'

export const HQ_ROUTING_FILE = 'routing.yaml'

/** Journal kinds and sources the routing writes. */
export const HQ_ROUTING_KIND = {
  action: 'routing.action',
  settled: 'entry.settled'
} as const
export const HQ_ROUTING_SOURCE = 'hq-routing'

export const HQ_ROUTING_DO = ['open_session', 'collect'] as const
export type HqRoutingDo = (typeof HQ_ROUTING_DO)[number]

export type HqFindingRule = {
  /** Severity levels it covers: 0 for P0, 1 for P1… */
  sev: number[]
  /** Local time of day it acts from, as minutes after midnight; null acts at once. */
  atMinute: number | null
  do: HqRoutingDo
  /** Findings recorded before this moment are not its business (epoch ms); null takes all. */
  since: number | null
}

/** Custom build (hq-dm-default-project): `intake.project` — a person's DM with the owner belongs here. */
export type HqDmProjectRule = {
  /** People as HQ names them: a name, a Slack user id. */
  people: string[]
  project: string
}

export type HqRouting = {
  findings: HqFindingRule[]
  dmProjects: HqDmProjectRule[]
  /** Custom build (hq-plus-person-replies): what a person's answer does; null leaves every answer a card. */
  replies: HqReplyRule | null
  /** The share of the Claude limit that must stay free before a chat is started by itself. */
  minFreePercent: number
  /** Custom build (hq-plus-ladder): the trust ladder — how far each kind of action may go alone. */
  ladder: HqLadder
  /** What in the file was not understood; such a line acts on nothing. */
  problems: string[]
}

export const HQ_ROUTING_DEFAULT_MIN_FREE = 20

/**
 * open a fixing chat · hand more to today's chat · ask the owner (level 0) · wait (limit, retry) ·
 * rethink: back after HQ_CODEX_FIX_MAX_ROUNDS fixes, the owner rethinks the approach (hq-review-ship)
 */
export type HqRouteActionKind = 'open' | 'continue' | 'suggest' | 'wait' | 'rethink'

export type HqRouteAction = {
  kind: HqRouteActionKind
  project: string
  workspace: string
  /** Journal ids of the findings it covers. */
  findings: string[]
  level: number | null
  address: string | null
  sessionId: string | null
  /** Why it waits, or what went wrong carrying it out. */
  note: string | null
  /** Custom build (Codex 07.12, r2): a level-0 suggestion because HQ autonomy.yaml was refused, kept apart from
   *  `note`, which a busy or failed start replaces. */
  refused?: boolean
  /** Custom build (codex-fix-skip, owner 23.12): it waits because Orca+ cannot tell whether the code is in an open MR. */
  unclearMr?: boolean
  /** The launch outlived the pass and still runs; not a failure (owner 31.12). */
  starting?: true
}

/** Custom build (hq-fix-now-all): a finding «Fix now» left alone — a chat already has it. */
export type HqRouteHandled = {
  project: string
  title: string
  /** The thread that took it. */
  address: string | null
  /** The commit it was closed with, when the chat named one. */
  commit: string | null
  /** The chat still holding it, for the card's link; absent once closed or when the chat is not today's. */
  sessionId?: string
}

/** Custom build (hq-fix-start-retry, owner 11.12): a fixing chat whose Claude never started, and what the router
 *  does about it — sent the task again, waits for the pause, would send it (dry run) or gave up and asked the owner. */
export type HqRouteStartFailed = {
  project: string
  address: string | null
  /** Empty for findings whose fixing chat is not known. */
  sessionId: string
  findings: string[]
  /** Retries made so far. */
  attempts: number
  /** `returned`: while «Fix now» waited, the pass took these findings back; no chat has them. */
  state: 'retried' | 'waiting' | 'due' | 'gave_up' | 'unconfirmed' | 'returned'
  /** When the next retry may go; null once it gave up. */
  nextAt: number | null
  /** `unconfirmed` whose start did fail: its project fell to level 0, so the task is not sent again. */
  failed?: true
}

/** A fixing chat seen answering its task. */
export type HqRouteWorking = { project: string; address: string | null; sessionId: string }

export type HqRouteResult = {
  dryRun: boolean
  actions: HqRouteAction[]
  /** Custom build (hq-fix-now-all): with a report given, its findings some chat already took. */
  handled?: HqRouteHandled[]
  /** Custom build (hq-fix-now-p1-only): with a report given, its P3 and unlevelled findings no chat took — left for the owner's ask (P2 are fixed since 20.12). */
  minorLeft?: number
  /** Custom build (hq-fix-now-p1-only): the report's findings were read up to the journal's limit — some may be unseen. */
  partial?: boolean
  /** Custom build (hq-plus-person-replies): answers passed on, or left for the owner, and why. */
  replies?: HqReplyRouteAction[]
  /** Custom build (hq-fix-start-retry): fixing chats that never started; their findings are not handled. */
  startFailed?: HqRouteStartFailed[]
  /** With a report given: the chats this press opened or waited for that answered. Absent from an older host. */
  working?: HqRouteWorking[]
  problems: string[]
}

export type HqSettleResult = { settled: boolean; entryId: string; status: 'done' | 'dropped' }

/** Custom build (hq-fix-now-all): `hq.mergeSlot` — the slot taken, refused (held by someone else) or given back. */
export type HqMergeSlotResult =
  | { project: string; action: 'status'; slot: { holder: string; since: number } | null }
  | { project: string; action: 'take'; holder: string; ok: true; renewed: boolean }
  | { project: string; action: 'take'; holder: string; ok: false; since: number }
  | { project: string; action: 'release'; holder: string; ok: boolean }

/** Custom build (hq-fix-p2, owner 20.12 «чтобы P2 тоже фиксились сами»): P0–P2 go to a fixing chat; P3 only counts. */
export const HQ_FIX_MAX_LEVEL = 2
