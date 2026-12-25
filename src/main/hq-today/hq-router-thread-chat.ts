// The chat of ours that wrote last in the card's thread, offered where the router would only ask.
import { hqSessionClosed } from '../../shared/hq-sessions'
import type { HqSession } from '../../shared/hq-journal'
import type { HqRoute } from '../../shared/hq-router'
import {
  hqPlanLeadPassedOn,
  hqPlanLeadRefsOf,
  hqReadPlanTexts
} from '../hq-journal/hq-lead-plan-line'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { routerRepo, scopedSession, type HqRouterScope } from './hq-router-scope'
import { cardBinding, hqChatSession, hqThreadRoute } from './hq-router-hq-chat'
import { hqRouterMaySend } from './hq-router-mode'
import { hqTriageCandidate } from './hq-router-triage'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

type Card = Pick<
  HqIntakeDraft,
  'channel' | 'ts' | 'threadTs' | 'venue' | 'authorSlackId' | 'at' | 'notMine' | 'newMark' | 'links'
>

/** The open chat of this room or of HQ our last message in the card's thread leads to. Why only a thread:
 *  in a DM the person often means new work, and our last message there proves nothing. */
export function threadChat(
  runtime: OrcaRuntimeService,
  scope: HqRouterScope,
  card: Card
): HqSession | null {
  if (!card.threadTs || card.newMark || scope.hqTarget || scope.watchedLead) {
    return null
  }
  const hint = runtime.pulseRouterAnchor().fresh(
    {
      channel: card.channel,
      ts: card.ts,
      threadTs: card.threadTs,
      venue: card.venue,
      authorId: card.authorSlackId,
      at: card.at
    },
    Date.now()
  )
  if (
    !hint?.ok ||
    hint.anchor.via !== 'thread' ||
    card.notMine?.some((refusal) => refusal.chat === hint.target)
  ) {
    return null
  }
  // Why: a chat the owner chose after that message took the thread over; the older writer is not offered.
  const binding = cardBinding(runtime, card)
  if (
    hint.chosenAt !== undefined &&
    hint.chosenAt > hint.anchor.at &&
    binding?.source === 'choice' &&
    binding.chat !== hint.target
  ) {
    return null
  }
  const session = runtime.pulseGetSession(hint.target)
  const inRoom =
    !!session &&
    !hqSessionClosed(session) &&
    scopedSession(scope, session) &&
    !runtime.pulseRouter().serviceChat(session.sessionId)
  return inRoom ? session : hqChatSession(runtime, hint.target)
}

/** «Confirm the chat» with the thread's own chat already picked: only the owner's «Send» takes it there. */
export async function withThreadChat(
  runtime: OrcaRuntimeService,
  hqPath: string,
  scope: HqRouterScope,
  draft: HqIntakeDraft,
  route: HqRoute
): Promise<HqRoute> {
  if (route.target !== 'new' || route.how !== 'none' || !route.manual || !route.askFirst) {
    return route
  }
  // Why: in Auto an HQ chat takes this card without the owner; offering a chat would add a press for him.
  const asked = { ...draft, project: null, repoId: null, summary: '' }
  if (
    hqRouterMaySend(draft) &&
    hqTriageCandidate({ ...asked, route: { ...route, scope: scope.key } })
  ) {
    return route
  }
  const chat = threadChat(runtime, scope, draft)
  if (!chat || hqPlanLeadPassedOn(hqPlanLeadRefsOf(await hqReadPlanTexts(hqPath)), chat)) {
    return route
  }
  const inRoom = chat.workspace === scope.room
  return {
    ...hqThreadRoute(chat, `This chat wrote last in the thread — check: ${route.why}`),
    ...(inRoom
      ? { targetTitle: chat.address ?? chat.sessionId, repoId: routerRepo(chat.worktreeId) }
      : {}),
    alternatives: route.alternatives.filter((other) => other.sessionId !== chat.sessionId),
    ...(route.scope ? { scope: route.scope } : {}),
    manual: true,
    askFirst: true,
    guessedChat: true
  }
}
