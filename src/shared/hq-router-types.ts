// Custom build (hq-router): the route types — the router's input and the route it returns — split out of
// hq-router.ts (router v4 T5, max-lines). hq-router.ts re-exports them; import from either.
import type { HqRouterAutoClass } from './hq-router-auto'
import type { HqRouterCrumb } from './hq-router-crumb'
import type { HqRouteProject, HqRouterProject } from './hq-router-projects'
import type { HqRouterChat } from './hq-router'

/**
 * Router v2 T2 (owner 28.11): an open topic with the message's author — a work our recent message to them
 * came from, our open waiting on them, or a chat the owner sent their message to — named by the chat
 * that carries it now.
 */
export type HqRouterTopic = {
  /** The chat to send to: the work's live chat, or its Lead once that closed. */
  chat: string
  work: string
  /** Our last word on it (the question we asked), else theirs. */
  text: string
  at: number
  source: 'message' | 'waiting' | 'choice'
}

export type HqRouterInput = {
  text: string
  /** The author's own words, without the thread `text` may carry; absent = `text` is all theirs. */
  ownText?: string
  author: string
  venue: string
  /** The chat a breadcrumb in the message (or the one it answers) resolves to. */
  crumb: HqRouterCrumb | null
  /** The chat this thread was already sent to; its live successor. */
  boundChat: string | null
  /** The owner's own «Send» bound the thread (router_bindings 'choice'): the thread-choice class.
   *  A chat that only posted in the thread or was guessed to work on it is a hint, never auto. */
  boundByChoice?: boolean
  /** Chats the owner sent this author's messages to before, newest first. */
  history: readonly string[]
  chats: readonly HqRouterChat[]
  /** Router v2 T2: the author's open topics, newest first — read only for a DM with no breadcrumb. */
  topics?: readonly HqRouterTopic[]
  /** The author's DM with the owner over the last 24 h, oldest first, as «Name: text» — the model's context. */
  dmContext?: readonly string[]
  /** The room's projects, when the model is to name one in the same request. */
  projects?: readonly HqRouterProject[]
  now: number
}

export type HqRouteHow =
  | 'crumb'
  | 'thread'
  | 'question'
  | 'ref'
  | 'model'
  | 'fallback'
  | 'none'
  | 'new-mark'
  | 'topic'
  | 'topics'
  /** Router v4 T4: the dispatcher sent a guess's 👾 by its anchor (our message they answer). */
  | 'anchor'
export type HqRouteLevel = 'worker' | 'lead' | 'new'

export type HqRoute = {
  /** A session id, or `new`. */
  target: string
  /** Fingerprint of the source connection, room and any explicit work binding at choice time. */
  scope?: string
  targetTitle: string | null
  repoId: string | null
  /** The chosen chat's worktree, to reopen it when it has no tab or no live session. */
  worktreeId?: string | null
  project: string | null
  level: HqRouteLevel
  how: HqRouteHow
  /** Code-written, for the card: what the choice rests on. */
  why: string
  /** Sent without the owner's «Send»: a 🆕, or a class the router log has proved (router v2 T4). */
  auto: boolean
  autoClass?: HqRouterAutoClass | null // T4: the exact signal's class; a model's pick has none
  sendFirst?: boolean // T5: the middle zone — a 👾 sent to its pick at once; «Wrong chat» undoes it
  manual?: boolean // Router v4 T6h: the tail of a question — never sent or started by the router, the owner picks
  hqTarget?: boolean // a rule names HQ: the destination is an HQ chat, never a project's
  askFirst?: boolean // Router v3 T3: a guess by project — never sent before the owner's «Send»
  guessedChat?: boolean // 22.12: a likely or disputed chat — stays the owner's card, no triage
  exact?: boolean // the target is proved, not guessed: the card says so
  waitsForSend?: boolean // the thread or the task names the chat: stays the owner's card until «Send», no triage
  reopen?: boolean // the target is closed: the owner's «Send» opens it again
  topicVeto?: boolean // Codex 18.12: a signal was set aside on topic — the anchor never sends it by itself
  /** Two other open chats, best first (a «new» pick always shows them). */
  alternatives: {
    sessionId: string
    title: string
    repoId: string | null
    worktreeId?: string | null
  }[]
  /** Router v4 T5: the anchor resolver's hint for a 👾 — the chat it found (null: none) and its one-line chain. */
  anchor?: { target: string | null; why: string }
  /** Why (DM burst, owner 18.12): the author's DM over the last day, as the router read it — every forward of the card carries it as context. */
  dmContext?: string[]
  /** Up to three projects the message may belong to, best first: an offer on the card, never a send. */
  projects?: HqRouteProject[]
  /** The model's share for its pick, when a model chose. */
  confidence: number | null
  /** Which model answered, when one did. */
  model: string | null
}
