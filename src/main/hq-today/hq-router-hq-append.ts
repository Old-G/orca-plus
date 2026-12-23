// Router A T4c (owner 21.12): one HQ chat per author an hour — the author's next unsure message joins it.
import { hqRouterOff } from '../../shared/hq-router-mode'
import { hqRouterAdmission } from './hq-router-guard'
import {
  hqRouterDispatcherFollowUp,
  hqRouterDispatcherPrompt
} from '../../shared/hq-router-fallback'
import { hqSessionClosed } from '../../shared/hq-sessions'
import { hqIntakePrompt, type HqIntake } from '../../shared/hq-slack-intake'
import { redactSecretLike } from '../../shared/crash-reporting/crash-report-redaction'
import { intakeTurn } from './hq-intake-turn'
import { newMarkChatDeps } from './hq-new-mark-chat-deps'
import { heldLeadLine, heldLeadsOf } from './hq-project-lead-held'
import {
  HqRouterStopError,
  hqRouterUnsettled,
  type HqRouterPending,
  type HqRouterRefused
} from './hq-router-start-result'
import type { HqRouterStop } from '../../shared/hq-router-stop'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** Hands the card to the open HQ chat `chat` when it is still HQ's own and the card is still free. */
export function hqRouterHqAppend(
  store: Store,
  runtime: OrcaRuntimeService,
  unavailable: (card: HqIntake) => HqRouterStop | null
): (
  chat: string,
  card: HqIntake,
  fresh?: boolean
) => Promise<'accepted' | HqRouterPending | HqRouterRefused> {
  return async (chat, card, fresh) => {
    const path = store.getSettings().hqPath
    const hqChat = () => {
      const session = runtime.pulseGetSession(chat)
      const hq = newMarkChatDeps(store, runtime, card).workspaceFor(null)
      return !!session && !hqSessionClosed(session) && !!hq && session.worktreeId === hq.worktreeId
    }
    const stopped = (): HqRouterStop | null =>
      store.getSettings().hqPath !== path
        ? 'hq-moved'
        : hqRouterOff(store.getSettings())
          ? 'router-off'
          : (unavailable(card) ?? (hqChat() ? null : 'chat-closed'))
    const early = stopped()
    if (early) {
      return { refused: early }
    }
    const forward = hqIntakePrompt(card, { projectName: null, note: '', triage: true })
    const prompt = fresh ? hqRouterDispatcherPrompt(forward) : hqRouterDispatcherFollowUp(forward)
    if (redactSecretLike(prompt) !== prompt) {
      return { refused: 'secret' }
    }
    const admission = await hqRouterAdmission(
      runtime,
      () => store.getSettings().hqPath,
      card,
      'triage',
      undefined,
      null
    )
    const held = admission ? await heldLeadsOf(store, runtime, admission, card) : []
    const late = stopped() ?? (admission ? null : 'unverified')
    if (!admission || late) {
      return { refused: late ?? 'unverified' }
    }
    const result = await intakeTurn(runtime, {
      card,
      target: chat,
      scope: admission.scope,
      prompt: [
        prompt,
        `Verified source room: ${JSON.stringify(admission.room)}.`,
        ...held.map(heldLeadLine)
      ].join('\n'),
      settleReceipt: true,
      validate: () => {
        const stop = stopped() ?? (admission.current() ? null : 'changed')
        if (stop) {
          throw new HqRouterStopError(stop)
        }
      }
    })
    // A busy HQ chat queues the message; its receipt closes the card.
    return result.state === 'accepted' ? 'accepted' : hqRouterUnsettled(result, false)
  }
}
