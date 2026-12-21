// Router A T4c (owner 21.12): one HQ chat per author an hour — the author's next unsure message joins it.
import { hqRouterAdmission, requireCurrentRoute } from './hq-router-guard'
import { hqRouterDispatcherFollowUp } from '../../shared/hq-router-fallback'
import { hqSessionClosed } from '../../shared/hq-sessions'
import { hqIntakePrompt, type HqIntake } from '../../shared/hq-slack-intake'
import { redactSecretLike } from '../../shared/crash-reporting/crash-report-redaction'
import { intakeTurn } from './hq-intake-turn'
import { newMarkChatDeps } from './hq-new-mark-chat-deps'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** Hands the card to the open HQ chat `chat` when it is still HQ's own and the card is still free. */
export function hqRouterHqAppend(
  store: Store,
  runtime: OrcaRuntimeService,
  available: (card: HqIntake) => boolean
): (chat: string, card: HqIntake) => Promise<boolean> {
  return async (chat, card) => {
    const path = store.getSettings().hqPath
    const hqChat = () => {
      const session = runtime.pulseGetSession(chat)
      const hq = newMarkChatDeps(store, runtime, card).workspaceFor(null)
      return !!session && !hqSessionClosed(session) && !!hq && session.worktreeId === hq.worktreeId
    }
    const active = () =>
      store.getSettings().hqPath === path &&
      store.getSettings().hqRouter !== 'off' &&
      available(card) &&
      hqChat()
    if (!active()) {
      return false
    }
    const prompt = hqRouterDispatcherFollowUp(
      hqIntakePrompt(card, { projectName: null, note: '', triage: true })
    )
    if (redactSecretLike(prompt) !== prompt) {
      return false
    }
    const admission = await hqRouterAdmission(
      runtime,
      () => store.getSettings().hqPath,
      card,
      'triage',
      undefined,
      null
    )
    if (!admission || !active()) {
      return false
    }
    const result = await intakeTurn(runtime, {
      card,
      target: chat,
      scope: admission.scope,
      prompt: `${prompt}\nVerified source room: ${JSON.stringify(admission.room)}.`,
      validate: () => requireCurrentRoute(admission, active)
    })
    // A busy HQ chat queues the message: it is delivered, so no card.
    return result.state === 'accepted' || result.state === 'pending'
  }
}
