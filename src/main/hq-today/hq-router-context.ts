import type { HqRouterDeps } from './hq-router'
import {
  hqProjectLeads,
  hqRouterReview,
  hqRouterWork,
  taskProjects,
  type RouterWaitings
} from './hq-router-work'
import {
  cardBinding,
  guessedHqChat,
  hqBindingClosed,
  hqChatOfBinding,
  hqClosedHere,
  hqThreadRoute,
  taskHeldInRoom
} from './hq-router-hq-chat'
import { hqPlanLeadPassedOn, hqPlanLeadRefsOf } from '../hq-journal/hq-lead-plan-line'
import type { HqSession } from '../../shared/hq-journal'
import { readHqRouterDmContext } from './hq-router-dm-context'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'
import type { HqRouterChat } from '../../shared/hq-router'
import { hqRouterLinkedMessage } from '../../shared/hq-router-refs'
import { parseSlackMessageRef, parseSlackThreadRef } from '../../shared/hq-waiting-replies'
import { anchorLookup } from './hq-router-thread-address'
import type { HqProjectPage } from '../../shared/hq-project-pages'
import type { HqRouterScope } from './hq-router-scope'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { HqAnchorHint } from '../orca-plus/pulse/pulse-router-anchor-hint'
import type { RouterBinding } from '../orca-plus/pulse/pulse-router-graph'

export function scopedAnchor(hint: HqAnchorHint | null, allowed: (id: string) => boolean) {
  if (!hint) {
    return null
  }
  if (!hint.ok) {
    return hint.candidates.every(allowed) ? hint : null
  }
  return allowed(hint.target) && hint.chain.every((step) => allowed(step.chat)) ? hint : null
}

function choiceOnRoot(
  draft: Pick<HqIntakeDraft, 'ts' | 'threadTs'>,
  binding: RouterBinding | null
): boolean {
  return (!draft.threadTs || draft.threadTs === draft.ts) && binding?.source === 'choice'
}

/** The owner chose a chat for this very message, and the anchor only comes from the message it links. */
export function choiceOutranksAnchor(
  draft: HqIntakeDraft,
  binding: RouterBinding | null,
  hint: HqAnchorHint | null
): boolean {
  const linked = hqRouterLinkedMessage(draft.links)
  return (
    choiceOnRoot(draft, binding) &&
    !!hint?.ok &&
    hint.anchor.channel === linked?.channel &&
    hint.anchor.ts === linked.ts
  )
}

/** Whether a question was asked where the message came: in its thread, or as our last word in the DM itself. */
function askedHere(runtime: OrcaRuntimeService, draft: HqIntakeDraft) {
  const thread = draft.threadTs && draft.threadTs !== draft.ts ? draft.threadTs : null
  const last = thread || draft.ownerSpoke ? null : lastInDm(runtime, draft)
  return ({ ref, ts }: { ref: string | null; ts: string | null }): boolean => {
    const message = parseSlackMessageRef(ref)
    if (message?.channel !== draft.channel) {
      return false
    }
    // Why the send first: a short ref names the thread's root, not the question asked under it.
    return thread
      ? [message.ts, ts, parseSlackThreadRef(ref)?.threadTs].includes(thread)
      : !!last && (ts ?? message.ts) === last
  }
}

function lastInDm(runtime: OrcaRuntimeService, draft: HqIntakeDraft): string | null {
  const lookup = { ...anchorLookup(draft), topLevelOnly: true }
  const hint = runtime.pulseRouterAnchor().fresh(lookup, Date.now())
  return hint?.anchor?.via === 'dm' ? hint.anchor.ts : null
}

/** Build only the author's signals that can be attributed to the current place and eligible chats. */
export function hqRouterContext(
  runtime: OrcaRuntimeService,
  scope: HqRouterScope,
  draft: HqIntakeDraft,
  chats: HqRouterChat[],
  waitings: RouterWaitings,
  pages: HqProjectPage[],
  plans: ReadonlyMap<string, string>,
  anchor: HqAnchorHint | null,
  observe?: (chats: readonly HqRouterChat[]) => void
): Pick<
  HqRouterDeps,
  | 'chats'
  | 'history'
  | 'work'
  | 'dmContext'
  | 'topics'
  | 'waitsOn'
  | 'waitsHere'
  | 'binding'
  | 'boundChat'
  | 'crumb'
  | 'workTarget'
  | 'leadOf'
> {
  const router = runtime.pulseRouter()
  const ids = new Set(chats.map((c) => c.sessionId))
  const user = draft.authorSlackId
  const dm = () => {
    if (
      !user ||
      !scope.dmHistory ||
      draft.venue !== 'dm' ||
      !draft.channel.startsWith('D') ||
      draft.threadTs
    ) {
      return { topics: [], lines: [] }
    }
    return readHqRouterDmContext(
      draft,
      router.roomMessages(scope, draft.channel, user, draft.at, [...ids])
    )
  }
  const asking = waitings.filter(
    (w) =>
      w.chat &&
      w.title &&
      ids.has(w.chat) &&
      chats.find((c) => c.sessionId === w.chat)?.project?.toLowerCase() === w.project.toLowerCase()
  )
  let context: ReturnType<typeof dm> | undefined
  let conflict = false
  let hqBound: HqSession | null = null
  /** The closed chat the guessed `hqBound` would continue; null when `hqBound` is recorded. */
  let guessedFrom: string | null = null
  let rootChoice = false
  /** The owner's choice is closed: every trace older than it leads to a chat he replaced. */
  let choiceClosed = false
  return {
    chats: () => chats,
    work: (bound, thread) => {
      const hint = choiceClosed ? null : anchor
      // Why: a one-off chat wrote for the bound work, so it is no rival of it (the send still waits).
      const rival = hint?.ok && !(hqBound && hint.otherWork) ? [hint.target] : []
      const refs = [...new Set([...bound, ...rival])].filter(
        (id) => !hqClosedHere(runtime, scope, id)
      )
      const twoChats = hint && !hint.ok && hint.reason === 'two-chats'
      if (
        hqBound &&
        !conflict &&
        !twoChats &&
        refs.every((id) => id === hqBound?.sessionId || id === guessedFrom) &&
        !hqPlanLeadPassedOn(hqPlanLeadRefsOf(plans), hqBound) &&
        !taskHeldInRoom(runtime, scope, taskProjects(draft, waitings).tasks, plans)
      ) {
        return guessedFrom
          ? {
              ...hqThreadRoute(
                hqBound,
                'The chat this thread is bound to is closed; this HQ chat seems to continue its work'
              ),
              askFirst: true,
              guessedChat: true
            }
          : hqThreadRoute(hqBound, 'This thread is bound to the work this HQ chat leads now')
      }
      if (conflict || refs.some((id) => !ids.has(id)) || twoChats) {
        return hqRouterReview('Confirm the work and its current chat')
      }
      const request = { ...draft, text: [draft.text, ...thread].join('\n') }
      const work = hqRouterWork(
        request,
        scope,
        waitings,
        chats,
        pages,
        (project) => hqProjectLeads(runtime, project, plans),
        refs,
        observe
      )
      if (work) {
        return work
      }
      if (refs.length > 1) {
        observe?.(chats.filter((chat) => refs.includes(chat.sessionId)))
        return hqRouterReview(
          'The thread and the previous message point to different chats',
          chats.filter((c) => refs.includes(c.sessionId))
        )
      }
      return null
    },
    binding: () => {
      // Why the card's own lookup: the last check before a send reads it, a choice on a root message too.
      const binding = cardBinding(runtime, draft)
      rootChoice = choiceOnRoot(draft, binding)
      hqBound = hqChatOfBinding(runtime, scope, binding)
      if (binding && !hqBound) {
        hqBound = guessedHqChat(runtime, scope, binding)
        guessedFrom = hqBound ? binding.chat : null
      }
      if (hqBindingClosed(runtime, scope, binding)) {
        choiceClosed = binding?.source === 'choice'
        return null
      }
      if (
        binding &&
        !hqBound &&
        (!ids.has(binding.chat) || runtime.pulseGetSession(binding.task)?.workspace !== scope.room)
      ) {
        conflict = true
        return null
      }
      return binding
    },
    boundChat: (key) => (choiceClosed ? null : router.boundChat(key)),
    crumb: (lookup) => {
      if (choiceClosed) {
        return null
      }
      const crumb = router.crumb({
        ...lookup,
        // Why: the owner's choice on this message already outranks the message it links.
        linked: !rootChoice && lookup.linked?.channel === draft.channel ? lookup.linked : null
      })
      if (!crumb) {
        return null
      }
      return {
        chat: crumb.chat,
        lead: crumb.lead && ids.has(crumb.lead) ? crumb.lead : null,
        chatTitle: null
      }
    },
    leadOf: (id) => chats.find((c) => c.sessionId === id)?.leadId ?? null,
    workTarget: (id) => router.workTarget(id),
    history: (id) =>
      router.roomHistory(scope.room, draft.channel, id, draft.at).filter((chat) => ids.has(chat)),
    topics: () => (context ??= dm()).topics,
    dmContext: async () => (context ??= dm()).lines,
    waitsOn: () => {
      const out = new Map<string, string[]>()
      for (const { chat, title } of asking) {
        if (chat && title) {
          out.set(chat, [...(out.get(chat) ?? []), title])
        }
      }
      return out
    },
    waitsHere: () => {
      const here = askedHere(runtime, draft)
      return new Set(asking.flatMap((w) => (w.chat && w.asked && here(w.asked) ? [w.chat] : [])))
    }
  }
}
