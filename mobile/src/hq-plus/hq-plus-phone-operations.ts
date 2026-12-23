// Custom build (hq-plus-phone): the Mac calls behind HQ+ on the phone — the same reads the desktop's
// HQ+ makes (its feed, the week's work), a reply into a thread, a card marked done, a question for the
// Ask HQ chat and a page opened in the Orca browser. Board checks the paired device on every decision.
import * as z from 'zod'
import { boardResult } from '../../../src/shared/rpc-contract/hq-board-params'
import type { HqFeedResult, HqPlusScreenStats } from '../../../src/shared/hq-plus-screen'
import { isHqFeed, isHqScreenStats } from '../../../src/shared/hq-plus-rpc-readers'
import { HqWriteReplySchema } from '../../../src/shared/hq-requests-reply'
import { HqPeopleRowSchema, HqPersonCardSchema } from '../../../src/shared/hq-people'
import { defineRpcOperation } from '../transport/rpc/rpc-operation'
import type { RpcCompatibleReader } from '../transport/rpc/rpc-operation-contract'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'

function guarded<Variant extends string, Value>(
  variant: Variant,
  guard: (value: unknown) => value is Value
): RpcCompatibleReader<unknown, Variant, Value> {
  return (raw) =>
    guard(raw)
      ? { compatible: true, variant, value: raw, salvage: { droppedPaths: [], droppedCount: 0 } }
      : { compatible: false, issues: [{ path: '', message: `not ${variant}` }] }
}

export const hqPlusFeedRead = defineRpcOperation({
  name: 'hq-plus.feed',
  method: 'hq.feed',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: guarded<'hq-plus-feed', HqFeedResult>('hq-plus-feed', isHqFeed)
})

export const hqPlusStatsRead = defineRpcOperation({
  name: 'hq-plus.screen-stats',
  method: 'hq.screenStats',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: guarded<'hq-plus-stats', HqPlusScreenStats>('hq-plus-stats', isHqScreenStats)
})

/** The owner's words into a thread, as the desktop's card and composer send them. */
export const hqPlusChatSend = defineRpcOperation({
  name: 'hq-plus.chat-send',
  method: 'chat.send',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-plus-chat-sent', z.unknown())
})

/** Custom build (hq-closed-loop): the owner's answer on a background job's card. */
export const hqPlusJobReply = defineRpcOperation({
  name: 'hq-plus.job-reply',
  method: 'hq.jobReply',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-plus-job-replied', z.unknown())
})

/** «Got it», «Done» and a reply's words on a bell card; the Mac refuses approval cards. */
export const hqPlusMarkDone = defineRpcOperation({
  name: 'hq-plus.mark-done',
  method: 'pulse.markInboxDone',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-plus-marked-done', z.unknown())
})

/** Custom build (hq-ledger-sources): «Done» on the card of an MR or a mail thread. */
export const hqPlusConversationDone = defineRpcOperation({
  name: 'hq-plus.conversation-done',
  method: 'hq.conversationDone',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-plus-conversation-done', z.unknown())
})

/** Custom build (hq-project-cards): an Unsorted conversation put in a project, as the desktop's chip does. */
export const hqPlusConversationProject = defineRpcOperation({
  name: 'hq-plus.conversation-project',
  method: 'hq.conversationProject',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-plus-conversation-project', z.unknown())
})

/** Custom build (hq-project-cards): «Skip» on a chat's question the owner no longer needs to answer. */
export const hqPlusSkipOwner = defineRpcOperation({
  name: 'hq-plus.skip-owner',
  method: 'hq.skipOwner',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-plus-skipped', z.unknown())
})

export const hqPlusAskHq = defineRpcOperation({
  name: 'hq-plus.ask-hq',
  method: 'hqProjects.askHqOnDesktop',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-plus-ask-hq', HqWriteReplySchema)
})

const SettingsSchema = z.object({ hqPath: z.string().nullable().optional() }).passthrough()

/** Where HQ lives on the Mac: the caller of a thread message, and the workspace a link opens in. */
export const hqPlusSettingsRead = defineRpcOperation({
  name: 'hq-plus.settings',
  method: 'settings.get',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-plus-settings', z.object({ settings: SettingsSchema }).passthrough())
})

export const hqPlusWorktreesRead = defineRpcOperation({
  name: 'hq-plus.worktrees',
  method: 'worktree.ps',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant(
    'hq-plus-worktrees',
    z
      .object({
        worktrees: z.array(
          z.object({ worktreeId: z.string(), path: z.string(), repo: z.string() }).passthrough()
        )
      })
      .passthrough()
  )
})

/** A page in the HQ workspace's Orca browser, which the phone's session screen streams. */
export const hqPlusBrowserOpen = defineRpcOperation({
  name: 'hq-plus.browser-open',
  method: 'browser.tabCreate',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-plus-browser-opened', z.unknown())
})

/** A Mac too old for HQ+ on the phone answers that it has no such method, or that phones may not. */
export function isHqPlusMacTooOld(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null ? Reflect.get(error, 'code') : null
  const message = error instanceof Error ? error.message : String(error)
  return (
    code === 'method_not_found' ||
    code === 'forbidden' ||
    /method_not_found|unknown method|not available to mobile|forbidden/i.test(message)
  )
}

/** HQ's project pages, for the Graph's relations between projects. */
export const hqPlusPagesRead = defineRpcOperation({
  name: 'hq-plus.pages',
  method: 'hqProjects.list',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant(
    'hq-plus-pages',
    z.union([
      z.object({
        ok: z.literal(true),
        pages: z.array(z.object({ slug: z.string(), relations: z.array(z.string()) }).passthrough())
      }),
      z.object({ ok: z.literal(false), error: z.string() })
    ])
  )
})

const Refused = z.object({ ok: z.literal(false), error: z.string() })

/** Custom build (hq-closed-loop): People — everyone HQ knows, with their dossiers. */
export const hqPlusPeopleRead = defineRpcOperation({
  name: 'hq-plus.people',
  method: 'hqProjects.people',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant(
    'hq-plus-people',
    z.union([z.object({ ok: z.literal(true), people: z.array(HqPeopleRowSchema) }), Refused])
  )
})

/** One person's card: what is open both ways, what went to them, the owner's notes. */
export const hqPlusPersonRead = defineRpcOperation({
  name: 'hq-plus.person',
  method: 'hqProjects.person',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant(
    'hq-plus-person',
    z.union([HqPersonCardSchema.extend({ ok: z.literal(true) }), Refused])
  )
})

export const boardReview = defineRpcOperation({
  name: 'hq-plus.board-review',
  method: 'hq.boardReview',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('board-review', boardResult)
})

/** Custom build (hq-stopped-line): the owner opened an ended chat's line; it goes on every screen. */
export const hqStoppedSeen = defineRpcOperation({
  name: 'hq-plus.stopped-seen',
  method: 'hq.stoppedSeen',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-plus-stopped-seen', z.object({ ok: z.literal(true) }))
})
