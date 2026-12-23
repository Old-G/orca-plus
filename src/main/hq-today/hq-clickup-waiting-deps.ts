// Custom build: what the ClickUp waiting reader (hq-clickup-waiting-replies) reads and writes through.
import type { ClickUpComment } from '../../shared/clickup-types'
import type { PulseWaiting, PulseWaitingReply } from '../../shared/pulse-types'
import type { getClickUpChat, listWaitingTaskComments } from '../clickup/clickup-waiting'
import type { clickUpChecks } from '../orca-plus/pulse/pulse-clickup-checks'
import type { HqWaitingReviews } from './hq-waiting-review'

export type HqClickUpWaitingDeps = {
  listOpen: () => PulseWaiting[]
  reviews?: (since: number) => HqWaitingReviews
  /** The task's own id for a custom id such as DEV-123. */
  taskId: (taskRef: string, workspaceId?: string) => Promise<string | null>
  listComments: typeof listWaitingTaskComments
  listReplies: (commentId: string) => Promise<ClickUpComment[]>
  /** The owner — the account ClickUp is connected with. */
  viewer: () => Promise<{ id: string; username: string; workspaceId?: string }>
  /** Router T1b: the agents' own accounts — their comments are the owner's side, no answer. */
  ownAccounts?: () => Promise<ReadonlySet<string>>
  chat?: typeof getClickUpChat
  recipientName?: (personId: string) => string | null
  checks?: () => ReturnType<typeof clickUpChecks>
  startedAt?: number
  accountCurrent?: () => boolean
  /** The ClickUp user id of the person a waiting is on, when known. */
  clickUpUserId: (personId: string) => string | null
  recordReply: (id: string, reply: PulseWaitingReply) => PulseWaiting | null
  /** Custom build (hq-ledger-answers): the comments that answer a waiting since it was asked, for
   *  the ledger's answers in shadow. */
  observe?: (waitingId: string, answers: readonly ClickUpComment[], taskId: string) => void
  /** Codex 02.12 (as Slack's): in the mechanical feed every answer goes straight to its chat, so once the
   *  owner writes in the question's place the talk is his; in Full mode each answer is a card he reads. */
  mechanical?: () => boolean
  /** Codex 02.12: closed waitings that took an answer lately; the comment each took stays its own. */
  listTaken?: () => PulseWaiting[]
  /** Codex 03.12: every answer link a waiting took lately, oldest first — kept across restarts, since a
   *  waiting's record names only its newest answer. */
  listClaims?: () => readonly { waitingId: string; link: string }[]
}
