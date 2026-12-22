import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  hqIntakeKey,
  readHqIntake
} from '../../shared/hq-slack-intake'
import { hqSessionClosed } from '../../shared/hq-sessions'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { checkProjectTurn, turnSentAt } from './hq-intake-turn'
import { bindNewMarkChat } from './hq-new-mark-chat-deps'
import { hqRouterLogKey } from './hq-intake-close-route'
import { hqIntakeMessages, type HqRouterTaken } from './hq-router-taken'
import { HQ_INTAKE_WINDOW_MS } from './hq-slack-intake'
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
  /** A message its chat gave back after the owner closed the card: only the 🤖 goes. */
  const unmarkReturned = async () => {
    const store = runtime.pulseIntake().turns
    const router = runtime.pulseRouter()
    const since = Date.now() - HQ_INTAKE_WINDOW_MS
    for (const item of store.hasProject()
      ? runtime.pulseListInbox(true, { kind: HQ_INTAKE_KIND, since })
      : []) {
      const card = item.doneAt === null ? null : readHqIntake(item.refId)
      const receipt = card && (await checkProjectTurn(store, card))
      if (!card || receipt?.state !== 'rejected') {
        continue
      }
      const elsewhere = hqIntakeMessages(card).some(
        (m) =>
          router.aiMarkOf(m.channel, m.ts) ||
          router.sends(hqRouterLogKey(m)).some((send) => send.refusedAt === null)
      )
      store.acknowledge(receipt.prior.operation, card)
      if (!elsewhere) {
        told.taken?.(card, false)
      }
    }
  }
  /** `only`: one recorded turn; answers «accepted» once its card is settled, null while nothing is. */
  return async (only?: string): Promise<'accepted' | 'rejected' | null> => {
    if (running) {
      return null
    }
    const store = runtime.pulseIntake().turns
    if (!store.hasProject()) {
      return null
    }
    running = true
    let seen: 'accepted' | 'rejected' | null = null
    try {
      const root = path()
      for (const item of open()) {
        const card = readHqIntake(item.refId)
        if (!card || card.sent || card.taken || card.waitingReview) {
          continue
        }
        if (only && store.lookup(card)?.operation !== only) {
          continue
        }
        const receipt = await checkProjectTurn(store, card)
        if (!receipt) {
          continue
        }
        const { prior, state } = receipt
        // Why: a chat that gave it back is free of it even when the card cannot be settled here.
        seen = state === 'rejected' ? state : seen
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
        // Why the send's own time: a turn that ended before this pass still comes after it.
        const at = turnSentAt(prior.operation) ?? Math.min(Date.now(), target?.closedAt ?? Infinity)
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
          // Why three ways: each send is logged and bound as it is when its chat takes it at once.
          if (card.newMark && !card.noChat) {
            bindNewMarkChat(runtime, card, prior.chat, at)
          } else if (card.route?.auto && !card.noChat) {
            router.logOutcome(key, { outcome: 'auto', at, chosen: prior.chat })
          } else {
            router.unmarkAutoRoute(key, true)
            router.rewriteAutoOutcome(key, {
              chosen: prior.chat,
              at,
              reason: hq ? 'no-chat-hq' : card.noChat ? 'no-chat-project' : 'send-first',
              by: 'router'
            })
          }
          if (
            target &&
            card.noChat &&
            (hq || target.workspace === scope.room) &&
            !hqSessionClosed(target)
          ) {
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
        seen = state
        store.acknowledge(prior.operation, card)
        told.taken?.(card, !!sent)
        told.note?.(
          hqIntakeKey(card),
          sent
            ? `${card.noChat ? 'no chat' : 'sent'} → taken by ${prior.chat}`
            : `${card.noChat ? 'no chat' : 'sent'} → given back by ${prior.chat}, the card asks`
        )
      }
      if (!only) {
        await unmarkReturned()
      }
      return seen
    } finally {
      running = false
    }
  }
}
