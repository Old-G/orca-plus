import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  hqIntakeKey,
  readHqIntake
} from '../../shared/hq-slack-intake'
import { hqSessionClosed } from '../../shared/hq-sessions'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { checkProjectTurn } from './hq-intake-turn'
import { hqRouterLogKey } from './hq-intake-close-route'
import { hqIntakeMessages, type HqRouterTaken } from './hq-router-taken'
import { readHqRouterScope } from './hq-router-source'
import { withStop } from './hq-router-no-chat-limit'

/** Pending submissions have already been sent. Poll only their receipts, including after restart. */
export function projectReceiptPass(
  runtime: OrcaRuntimeService,
  path: () => string | null | undefined,
  told: { taken?: HqRouterTaken; note?: (key: string, outcome: string) => void } = {}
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
        if (!card || card.sent || card.taken || card.waitingReview) {
          continue
        }
        const receipt = await checkProjectTurn(store, card)
        if (!receipt) {
          continue
        }
        const { prior, state } = receipt
        // Why the chat: a message another chat refused first is then HQ's to settle.
        if (card.notMine?.some((no) => no.chat === prior.chat)) {
          continue
        }
        const hq = card.noChat?.pick === 'hq'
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
        // Why: a chat that closed before this pass took the message before it closed, or it gets no ✅.
        const at = Math.min(Date.now(), target?.closedAt ?? Infinity)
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
            reason: hq ? 'no-chat-hq' : 'no-chat-project',
            by: 'router'
          })
          if (target && (hq || target.workspace === scope.room) && !hqSessionClosed(target)) {
            runtime.pulseSetConversationChat(
              `slack:${card.channel}:${card.threadTs ?? card.ts}`,
              prior.chat
            )
          }
        }
        const placed = withStop(card, sent ? null : 'rejected', {
          pick: 'hq',
          project: null,
          why: 'No confirmed chat.'
        })
        const next = hqIntakeBellItem({
          ...placed,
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
        told.taken?.(card, !!sent)
        told.note?.(
          hqIntakeKey(card),
          sent
            ? `no chat → taken by ${prior.chat}`
            : `no chat → given back by ${prior.chat}, the card asks`
        )
      }
    } finally {
      running = false
    }
  }
}
