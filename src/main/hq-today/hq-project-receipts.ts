import { HQ_INTAKE_KIND, hqIntakeBellItem, readHqIntake } from '../../shared/hq-slack-intake'
import { hqSessionClosed } from '../../shared/hq-sessions'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { checkProjectTurn } from './hq-intake-turn'
import { hqRouterLogKey } from './hq-intake-close-route'
import { hqIntakeMessages } from './hq-router-taken'
import { readHqRouterScope } from './hq-router-source'

/** Pending submissions have already been sent. Poll only their receipts, including after restart. */
export function projectReceiptPass(
  runtime: OrcaRuntimeService,
  path: () => string | null | undefined
) {
  let running = false
  const open = () => runtime.pulseListInbox(false, { kind: HQ_INTAKE_KIND })
  return async () => {
    if (running) {
      return
    }
    const store = runtime.pulseIntake().turns
    if (!store.hasProject()) {
      return
    }
    running = true
    try {
      const root = path()
      for (const item of open()) {
        const card = readHqIntake(item.refId)
        if (!card || card.sent || card.taken || card.notMine?.length || card.waitingReview) {
          continue
        }
        const receipt = await checkProjectTurn(store, card)
        if (!receipt) {
          continue
        }
        const { prior, state } = receipt
        const scope = await readHqRouterScope(runtime, root, card, undefined, true)
        if (
          !scope ||
          scope.key !== prior.scope ||
          path() !== root ||
          scope.currentSource?.() === false ||
          store.lookup(card)?.operation !== prior.operation ||
          !open().some((row) => row.id === item.id && row.refId === item.refId)
        ) {
          continue
        }
        const router = runtime.pulseRouter()
        const messages = hqIntakeMessages(card)
        if (
          messages.some(
            (m) =>
              router.ownerChoice(hqRouterLogKey(m)) || router.ownerClosedAuto(hqRouterLogKey(m))
          )
        ) {
          continue
        }
        const target = runtime.pulseGetSession(prior.chat)
        const at = Date.now()
        const sent =
          state === 'accepted'
            ? { chat: prior.chat, title: router.chatName(prior.chat), at }
            : undefined
        if (sent && messages.length) {
          for (const message of messages) {
            const key = hqRouterLogKey(message)
            if (!router.sends(key).some((s) => s.chat === prior.chat)) {
              router.recordSend(key, prior.chat, at)
            }
          }
          const key = hqRouterLogKey(card)
          router.unmarkAutoRoute(key, true)
          router.rewriteAutoOutcome(key, {
            chosen: prior.chat,
            at,
            reason: 'no-chat-project',
            by: 'router'
          })
          if (target && target.workspace === scope.room && !hqSessionClosed(target)) {
            runtime.pulseSetConversationChat(
              `slack:${card.channel}:${card.threadTs ?? card.ts}`,
              prior.chat
            )
          }
        }
        const next = hqIntakeBellItem({
          ...card,
          deliveryPending: undefined,
          sent,
          ...(sent && card.channel === 'clickup' ? { aiVia: 'forward' as const } : {})
        })
        runtime.pulseSetInboxCard(item.id, {
          title: next.title,
          body: next.body ?? null,
          refId: next.refId ?? null
        })
        store.acknowledge(prior.operation, card)
      }
    } finally {
      running = false
    }
  }
}
