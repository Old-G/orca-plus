// Custom build (hq-plus-journal): params of `hq.events` and `hq.whoami`. The caller fields come
// from the agent's environment; the host decides from them which room the caller may read.
import * as z from 'zod'
import {
  OptionalBoolean,
  OptionalFiniteNumber,
  OptionalPositiveInt,
  OptionalString,
  requiredString
} from './rpc-param-primitives'

const CallerFields = {
  callerSessionId: OptionalString,
  callerWorktreeId: OptionalString,
  callerCwd: OptionalString
}

export const HqWhoamiParams = z.object(CallerFields)

export const HqEventsParams = z.object({
  ...CallerFields,
  since: OptionalFiniteNumber,
  project: OptionalString,
  needs: OptionalString,
  kind: OptionalString,
  limit: OptionalPositiveInt,
  /** One room's whole entries; only HQ+ may ask, and the read is journaled. */
  room: OptionalString,
  /** Custom build (hq-plus-ask): words every row must hold. */
  query: OptionalString
})

// Custom build (hq-plus-reports)
export const HqReportParams = z.object({
  ...CallerFields,
  done: requiredString('--done is required: what this turn did, in one line'),
  ask: OptionalString,
  options: z.array(z.string().max(200)).max(10).optional(),
  next: OptionalString,
  blockedBy: OptionalString,
  links: z.array(z.string().max(1000)).max(20).optional(),
  address: OptionalString
})

export const HqThreadParams = z.object({ ...CallerFields, address: OptionalString })

export const ChatSendParams = z.object({
  ...CallerFields,
  address: requiredString('A thread address is required: <project>/<task>'),
  text: requiredString('A message is required'),
  replyTo: OptionalString,
  /** Custom build (chat-send-live, A2): a closed chat is brought back (`revive`, the default) or the
   *  send is refused (`refuse`, the CLI without --revive). */
  onClosed: z.enum(['revive', 'refuse']).optional(),
  /** Custom build (agent-permission): to this session id itself — no successor, Lead or cold handoff. */
  exact: z.boolean().optional(),
  /** Custom build (owner 10.12): the ClickUp / Gmail / GitLab / Slack link the message passes on — the
   *  Router gets a «✓ went to <chat>» card for it. */
  source: OptionalString
})

/** Custom build (chat-send-exact-cap, 20.12): in `status.get` capabilities where `chat.send` keeps
 *  `exact` — a client checks this, not the app stamp (a rebuilt old commit gets a new stamp). */
export const CHAT_SEND_EXACT_CAPABILITY = 'chat.send.exact'

// Custom build (hq-lead-of, A1): `orca hq lead` — the Lead of the caller's plan, or of `plan`.
export const HqLeadParams = z.object({ ...CallerFields, plan: OptionalString })
// Custom build (hq-organism, B1): `orca hq board`.
export const HqBoardParams = HqLeadParams

// Custom build (hq-plus-routing)
export const HqRouteParams = z.object({
  ...CallerFields,
  /** Carry the actions out; absent, it only says what it would do. */
  run: OptionalBoolean,
  /** Ignore the rule's hour and the Claude limit, as a run by hand does. */
  now: OptionalBoolean,
  since: OptionalFiniteNumber,
  /** Custom build (hq-fix-now-all): «Fix now» on this report — every finding no chat has yet. */
  report: OptionalString
})

// Custom build (hq-fix-now-p1-only): «Fix now» on one report — its P0/P1 findings only. A method of its own,
// so an older host, which would fix minor findings too, refuses it instead of starting chats.
export const HqFixReportParams = z.object({
  ...CallerFields,
  report: z.string().min(1)
})

// Custom build (hq-plus-ladder): the trust ladder's counts since a moment.
export const HqLadderParams = z.object({
  ...CallerFields,
  since: OptionalFiniteNumber
})

// Custom build (hq-fix-now-all): one merge per project at a time among chats working side by side.
export const HqMergeSlotParams = z.object({
  ...CallerFields,
  project: requiredString('A project is required'),
  action: z.enum(['take', 'release', 'status'])
})

// Custom build (hq-task-progress, C7): a chat's work event for the «Ход» of its plan row.
export const HqTaskEventParams = z.object({
  ...CallerFields,
  event: z.enum(['opened', 'merged', 'shipped', 'stage']),
  link: OptionalString,
  note: OptionalString,
  /** Custom build (hq-work-stages): for `stage`. Why plain strings: an empty --partial must be refused, not dropped. */
  stage: z.string().max(200).optional(),
  task: z.string().max(400).optional(),
  evidence: z.string().max(20_000).optional(),
  partial: z.string().max(20_000).optional(),
  report: z.string().max(4000).optional(),
  ask: z.string().max(1000).optional()
})

// Custom build (secret-put, C6): `orca secret put` — a name and a project, never a value.
export const HqSecretPutParams = z.object({
  ...CallerFields,
  name: requiredString('A secret name is required'),
  project: OptionalString
})

export const HqSettleParams = z.object({
  ...CallerFields,
  id: requiredString('A journal entry id is required'),
  status: z.enum(['done', 'dropped']),
  commit: OptionalString,
  why: OptionalString
})

// Custom build (hq-plus-context)
export const HqContextParams = z.object({
  ...CallerFields,
  project: OptionalString,
  /** What a new chat is told: the room's notes and its project's card. */
  sessionStart: OptionalBoolean
})

export const HqStepParams = z.object({
  ...CallerFields,
  project: OptionalString,
  id: requiredString('A plan step id is required, e.g. 2.3'),
  done: z.boolean()
})

export const HqWhereParams = z.object({
  ...CallerFields,
  question: requiredString('A question is required')
})

export const HqWorkspaceAddParams = z.object({
  ...CallerFields,
  name: requiredString('A room name is required'),
  slug: OptionalString,
  color: OptionalString,
  messenger: OptionalString,
  tasks: OptionalString
})

// Custom build (hq-plus-sessions): the session dispatcher.
export const HqDispatchParams = z.object({
  ...CallerFields,
  address: requiredString('A thread address (<project>/<task>) is required'),
  prompt: requiredString('The work (--prompt) is required'),
  /** Only say what it would do. */
  dryRun: OptionalBoolean
})

// Custom build (hq-chat-pin, owner 19.12): pin or unpin a chat by session id, its 8-char prefix or address.
export const ChatPinParams = z.object({
  ...CallerFields,
  target: requiredString('A chat is required: a session id or a thread address'),
  pinned: z.boolean(),
  /** HQ+ buttons: that very chat, never the one a handoff continued in. */
  exact: OptionalBoolean
})

export const HqSessionsParams = z.object({
  ...CallerFields,
  /** Carry out what the sweep finds now (mode on); absent, it only lists. */
  run: OptionalBoolean,
  /** Custom build (T48c): list the chats the cleanup would close too; dear, so only when shown. */
  plan: OptionalBoolean
})

// Custom build (hq-plus-ui): the owner's HQ+ screen reads every room's whole rows at once.
export const HqFeedParams = z.object({
  headquarters: z
    .object({ room: z.string().max(200).nullable(), board: z.boolean().optional() })
    .optional(),
  since: OptionalFiniteNumber,
  limit: OptionalPositiveInt,
  // Custom build (hq-plus-feed-trim): leave out bell items raised and settled before this (the day's start).
  settledSince: OptionalFiniteNumber,
  // Custom build (p1c-feed-delta): answer `{delta}` against this version ('' — none), not the whole feed.
  delta: z.string().optional()
})

// Custom build (hq-stopped-line): the owner opened HQ's line about a chat that closed or stopped.
export const HqStoppedSeenParams = z.object({
  sessionId: requiredString('A chat is required')
})

/** Custom build (hq-closed-did): the screen asks for the rows it shows, this many at a time. */
export const HQ_CLOSED_DID_MAX = 200
export const HqClosedDidParams = z.object({
  sessionIds: z.array(z.string().max(200)).max(HQ_CLOSED_DID_MAX)
})

// Custom build (owner-asks, F3): one chat's messages, for the phone that has it open; without it, all of them.
export const HqOwnerAsksParams = z.object({ sessionId: z.string().min(1).optional() })

// Custom build (owner-asks, F1): these outcomes of his messages stood in front of the owner.
export const HqAskSeenParams = z.object({
  sessionId: requiredString('A chat is required'),
  asks: z
    .array(z.object({ askId: z.string().min(1).max(200), outcome: z.string().min(1).max(300) }))
    .min(1)
    .max(100)
})
// Custom build (owner-asks, F2): the outline of chats he asked in, on or off; the cleanup follows it.
export const HqShowAsksParams = z.object({ shown: z.boolean() })

// Custom build (T23): who started a chat created with its prompt — the owner, or the router / a night run.
export const HqChatOpenedParams = z.object({
  sessionId: requiredString('A chat is required'),
  byOwner: z.boolean()
})

// Custom build (hq-ledger-feed): the owner fixes a conversation's project from its card's chip.
export const HqConversationProjectParams = z.object({
  key: requiredString('A conversation key is required'),
  project: requiredString('A project is required')
})

// Custom build (hq-project-cards): «Skip» on a chat's question the owner no longer needs to answer.
export const HqSkipOwnerParams = z.object({
  id: requiredString('A journal row id is required')
})

// Custom build (hq-ledger-sources): «Done» on the card of an MR or a mail thread.
export const HqConversationDoneParams = z.object({
  key: requiredString('A conversation key is required'),
  // Custom build (hq-mr-comments, T14): «Send to chat» — the chat it went to, so the conversation
  // records the send and the next send carries only what came after.
  sentTo: z
    .object({
      sessionId: z.string().min(1).max(200),
      chat: z.string().max(200),
      /** When the newest comment sent was written (epoch ms). */
      upTo: z.number().int().nonnegative()
    })
    .optional()
})

// Custom build (P6): the owner's Done on tasks of the Progress screen, and taking it back.
export const HqWorkDoneParams = z.object({
  tasks: z
    .array(
      z.object({
        work: z.string().min(1).max(300),
        workId: z.string().max(100).nullish(),
        /** Empty for a chat without a plan. */
        task: z.string().max(300),
        seen: z.number().int().positive().nullable(),
        shown: z.string().max(50_000).nullable()
      })
    )
    .min(1)
    .max(2000)
})
export const HqWorkReturnParams = z.object({
  acceptedIds: z.array(z.number().int().positive()).min(1).max(2000)
})

// Custom build (hq-mr-comments, T14): the comments «Send to chat» owes the chat — all unsent, not the card's preview.
export const HqConversationUnsentParams = z.object({
  key: requiredString('A conversation key is required')
})

// Custom build (hq-ledger-cutover): «To work» on a conversation card — its «To work» card, made if none.
export const HqConversationToWorkParams = z.object({
  key: requiredString('A conversation key is required')
})

// Custom build (hq-in-work, plan 20.11): «Not in work» on a conversation a chat was thought to do.
export const HqConversationNotInWorkParams = z.object({
  conversationId: requiredString('A conversation id is required')
})

// Custom build (hq-attribution-log, owner 03.11): the owner sent a conversation to work — what its card
// proposed and what he chose, so the guess is counted kept or changed.
export const HqAttributionTakeParams = z.object({
  key: requiredString('A conversation key is required'),
  proposedProject: z.string().trim().min(1).nullable(),
  proposedChat: requiredString('The proposed chat is required (a session id or "new")'),
  project: z.string().trim().min(1).nullable(),
  chat: requiredString('The chosen chat is required (a session id or "new")'),
  // Custom build (owner 03.11): the card's kind and his reason, when «To work» showed them.
  proposedKind: z.enum(['do', 'answer', 'reply', 'fyi']).nullable().optional(),
  kind: z.enum(['do', 'answer', 'reply', 'fyi']).optional(),
  why: z.string().trim().max(500).optional()
})

// Custom build (hq-attribution-log): the owner dropped a conversation's card.
export const HqAttributionSkipParams = z.object({
  key: requiredString('A conversation key is required')
})

// Custom build (hq-attribution-log): how often guesses were kept, over the last N days.
export const HqAccuracyParams = z.object({
  days: OptionalPositiveInt
})

// Router v4 T1: `orca hq route explain <slack link|key>`.
export const HqRouteExplainParams = z.object({
  target: z.string().min(1)
})

// Custom build (hq-closed-loop): a background job's report — what it found, what it asks the owner,
// what it did by itself. Not a chat, so no caller: the job names itself and, when it has one, the project.
export const HqJobParams = z
  .object({
    job: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, '--job is a short name: a-z, 0-9 and -'),
    found: OptionalString,
    ask: OptionalString,
    options: z.array(z.string().max(200)).max(10).optional(),
    did: OptionalString,
    learned: OptionalString,
    links: z.array(z.string().max(1000)).max(20).optional(),
    project: OptionalString
  })
  .refine((input) => Boolean(input.found || input.ask || input.did || input.learned), {
    message: 'Say what the job found (--found), asks (--ask), did (--did) or learned (--learned)'
  })

/** Custom build (hq-closed-loop): the owner's answer on a background job's card in HQ+. */
export const HqJobReplyParams = z.object({
  entryId: z.string().trim().min(1).max(200),
  text: z.string().trim().min(1).max(2000),
  /** Custom build (hq-owner-words): Approve / Reject pressed with the words; the desktop only. */
  outcome: z.enum(['approved', 'rejected']).optional(),
  /** Custom build (hq-owner-words): the chat «To chat» opened about this card. */
  chat: z.string().trim().min(1).max(200).optional()
})

/** Custom build (hq-closed-loop): `orca hq person <name|@handle|id>` and `orca hq who <project>`. */
export const HqPersonLookupParams = z.object({ query: z.string().trim().min(1).max(200) })
export const HqWhoParams = z.object({ project: z.string().trim().min(1).max(200) })

// Custom build (hq-plus-chat-tree): a chat that ran `orca agent launch` names the chat it started; the
// caller's own session is the parent. HQ+ reads every link to draw its «By work» tree.
export const HqLinkChatParams = z.object({
  ...CallerFields,
  sessionId: requiredString('The started chat’s session id is required'),
  // Custom build (hq-handoff-parked, T7): the started chat continues the caller's own handoff.
  handoff: z.boolean().optional()
})
export const HqChatLinksParams = z.object({
  leadTitleRoom: z.string().max(200).nullable().optional(),
  /** `stored`: without the links only a slow scan of the journal finds; `none`: the room's names alone. */
  links: z.enum(['stored', 'none']).optional()
})
// Custom build (hq-handoff-auto): the chat that runs `orca agent launch` for its handoff asks first
// whether Orca+ already started that handoff's new chat.
export const HqHandoffClaimParams = z.object(CallerFields)
// Custom build (hq-task-lock, A3): the lock on a plan row a launch takes — claim before the start, then
// bind the started chat or release on failure.
export const HqTaskLockParams = z.object({
  ...CallerFields,
  action: z.enum(['claim', 'bind', 'release']),
  plan: z.string().trim().min(1, 'The plan name is required').max(200),
  row: z.string().trim().min(1, 'The plan row is required').max(40),
  ticket: z.string().trim().min(1).max(100).optional(),
  sessionId: z.string().trim().min(1).max(200).optional()
})
// Custom build (A8): the open chat that already carries a card's work, by its conversation key or a chat it names.
export const HqLiveChatParams = z.object({
  key: z.string().trim().min(1).max(500).optional(),
  sessionId: z.string().trim().min(1).max(200).optional(),
  /** Custom build (P7b): also name the chat its work went on in, as Progress on the Mac does. */
  next: z.boolean().optional()
})
// Custom build (hq-lead-reassign): a Lead's chats go to another chat.
export const HqReassignParams = z.object({
  ...CallerFields,
  /** Absent or `none`: the chats in `chats` have no Lead (T13). Blank is refused, not taken for absent. */
  from: z.string().trim().min(1, '--from needs a Lead, or none').optional(),
  to: OptionalString,
  chats: z.array(z.string()).optional(),
  plans: z.array(z.string()).optional(),
  dryRun: z.boolean().optional(),
  /** Custom build (hq-reassign-close, T4): the old Lead's tab stays open. */
  keepOld: z.boolean().optional()
})

// Custom build (hq-plus-brain): a task, an MR, a person, a project or words for HQ+'s «Brain».
export const HqBrainParams = z.object({
  query: requiredString('A task, an MR, a person, a project or words are required')
})
// Custom build (P7a): a phone's own ask — the stamps of the plans it holds, not sent again, and its open chats.
export const HqWorkStagesParams = z.object({
  since: z
    .object({ known: z.array(z.string().max(64)), chats: z.array(z.string().max(200)) })
    .optional()
})
