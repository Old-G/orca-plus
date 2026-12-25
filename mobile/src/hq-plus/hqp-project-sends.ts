// Custom build (hq-send-to-project): where each card's press on a project stands. Kept above the cards, one
// for the whole Mac: Board and Feed draw the same card, and a send outlives the screen it was pressed on.
import { sameHqIntakeContent } from '../../../src/shared/hq-intake-content'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { sendCardToProject, type HqpSendOutcome } from './hq-card-to-project-calls'
import { HQP_OFFLINE, type HqpCardSettling } from './hqp-card-settling'

/** About three minutes of checks; then the card is let go and only the owner's own press asks again. */
const CHECKS_MAX = 45

/** The card as it was pressed: a check asks about this very text, whatever the card says since. */
export type HqpPressedCard = { id: string; refId: string; createdAt: number }

export type HqpProjectPress = {
  /** The project he pressed. */
  slug: string
  card: HqpPressedCard
  /** Takes the card off this phone's screens. */
  leave: () => void
}

export type HqpProjectSend = HqpProjectPress & {
  /** The project that has the message, when the Mac named another one. */
  to?: string
  notice?: string
} & (
    | { kind: 'sending' }
    | { kind: 'checking'; asking: boolean; checks: number; note?: string; chat?: string }
    /** Kept only for its notice: a card sent whole just leaves. */
    | { kind: 'sent'; chat: string }
    | { kind: 'partial'; note: string; chat: string }
    | {
        kind: 'refused'
        error: string
        chat?: string
        leads?: { sessionId: string; name: string }[]
      }
  )

export function hqpChecksOver(send: HqpProjectSend): boolean {
  return send.kind === 'checking' && send.checks >= CHECKS_MAX
}

/** Nothing else may decide the card: a chat may be taking it right now. */
export function hqpProjectSendLocks(send: HqpProjectSend | undefined): boolean {
  return send?.kind === 'sending' || (send?.kind === 'checking' && !hqpChecksOver(send))
}

/** Whether a project may be pressed: never over a send still open, nor over the same words again. */
function mayPress(send: HqpProjectSend | undefined, card: HqpPressedCard): boolean {
  if (!send || send.kind === 'refused') {
    return true
  }
  return (
    (send.kind === 'partial' || send.kind === 'sent') &&
    (send.card.createdAt !== card.createdAt || !sameHqIntakeContent(send.card.refId, card.refId))
  )
}

/** What to tell on the card as it is now, and whether its projects may be pressed. */
export function hqpSendOnCard(
  send: HqpProjectSend | undefined,
  card: HqpPressedCard | null
): { send: HqpProjectSend | undefined; free: boolean } {
  if (!card || !send) {
    return { send: undefined, free: true }
  }
  // Why: a refusal is about the words he pressed; the rest is about the card until it is opened anew.
  const about =
    send.kind === 'sending' ||
    send.kind === 'checking' ||
    (send.card.createdAt === card.createdAt &&
      (send.kind !== 'refused' || sameHqIntakeContent(send.card.refId, card.refId)))
  return { send: about ? send : undefined, free: mayPress(send, card) }
}

export class HqpProjectSends {
  private readonly sends = new Map<string, HqpProjectSend>()
  private readonly listeners = new Set<() => void>()

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly get = (cardId: string | undefined): HqpProjectSend | undefined =>
    cardId ? this.sends.get(cardId) : undefined

  private set(id: string, send: HqpProjectSend | null): void {
    if (send) {
      this.sends.set(id, send)
    } else {
      this.sends.delete(id)
    }
    this.listeners.forEach((listener) => listener())
  }

  async press(client: RpcClient, press: HqpProjectPress): Promise<void> {
    const { slug, card } = press
    if (!mayPress(this.sends.get(card.id), card)) {
      return
    }
    this.set(card.id, { ...press, kind: 'sending' })
    this.settle(press, await sendCardToProject(client, slug, card))
  }

  /**
   * Asks what a send came to; it sends nothing. A send this page never saw may be asked about too.
   * True once the Mac said how it ended.
   */
  async check(client: RpcClient, press: HqpProjectPress): Promise<boolean> {
    const before = this.sends.get(press.card.id)
    if (before && (before.kind !== 'checking' || before.asking)) {
      return false
    }
    const checking = before ?? { ...press, kind: 'checking' as const, asking: false, checks: 0 }
    this.set(checking.card.id, { ...checking, asking: true })
    const outcome = await sendCardToProject(client, checking.slug, checking.card, true)
    if (outcome.state === 'offline') {
      // Why not counted: without a link nothing was asked.
      this.set(checking.card.id, { ...checking, asking: false })
    } else if (outcome.state === 'failed' || outcome.state === 'unknown') {
      // Why not a refusal: only the check failed, the message is still where it was.
      this.set(checking.card.id, { ...checking, asking: false, checks: checking.checks + 1 })
    } else {
      this.settle(checking, outcome, checking.checks + 1)
    }
    return this.sends.get(checking.card.id)?.kind !== 'checking'
  }

  private settle(press: HqpProjectPress, outcome: HqpSendOutcome, checks = 0): void {
    const { slug, card, leave } = press
    const base = { slug, card, leave }
    switch (outcome.state) {
      case 'sent': {
        const { project: to, sessionId: chat, notice } = outcome
        this.set(card.id, notice ? { ...base, kind: 'sent', to, chat, notice } : null)
        return notice ? undefined : leave()
      }
      case 'partial': {
        const { project: to, sessionId: chat, note, notice } = outcome
        return this.set(card.id, { ...base, kind: 'partial', to, chat, note, notice })
      }
      case 'waiting': {
        const { project: to, waitingFor: chat, note, notice } = outcome
        const asked = { kind: 'checking' as const, asking: false, checks }
        return this.set(card.id, { ...base, ...asked, to, chat, note, notice })
      }
      case 'unknown':
        return this.set(card.id, { ...base, kind: 'checking', asking: false, checks })
      case 'refused': {
        const { error, chat, leads } = outcome
        return this.set(card.id, { ...base, kind: 'refused', error, chat, leads })
      }
      case 'offline':
        return this.set(card.id, { ...base, kind: 'refused', error: HQP_OFFLINE })
      case 'failed':
        return this.set(card.id, { ...base, kind: 'refused', error: outcome.message })
    }
  }
}

const bySettling = new WeakMap<HqpCardSettling, HqpProjectSends>()

/** One beside each Mac's card holds, so it lives exactly as long as they do. */
export function hqpProjectSendsOf(settling: HqpCardSettling): HqpProjectSends {
  const sends = bySettling.get(settling) ?? new HqpProjectSends()
  bySettling.set(settling, sends)
  return sends
}
