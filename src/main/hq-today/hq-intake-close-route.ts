import { ledgerVersion } from '../../shared/hq-ledger-version'
// Custom build (hq-router T4, owner 26.11): what «Send» on a To work / Router card leaves behind — the
// thread stays with the chosen chat (the conversation and the router's binding) and the router's log
// gets the owner's choice. Pasted text has no Slack thread; its choice is only logged.
import { hqIntakeHasNoSlackMessage, type HqIntake } from '../../shared/hq-slack-intake'
import { hqRouterCancelPrompt, hqRouterIgnorePrompt } from '../../shared/hq-router-send-first'
import type { HqRouterSend } from './hq-router-send-first'

export type HqIntakeCloseRouteDeps = {
  setConversationChat: (key: string, chat: string) => void
  bindChoice: (input: { channel: string; threadTs: string; chat: string; at: number }) => void
  logChoice: (key: string, chat: string, at: number) => void
  now: number
}

// A poll may replace a ledger card without changing the row, thread root or last message ID.
export function sameIntakeUpdate(current: HqIntake | null, sent: HqIntake | null): boolean {
  if (!current?.conversationId && !sent?.conversationId) {
    return true
  }
  return !!current && !!sent && ledgerVersion(current) === ledgerVersion(sent)
}

/** The row with only the words its chat got, once a poll has added messages after them; null when it added none. */
export function sentBeforeGrowth(live: HqIntake | null, sent: HqIntake | null): HqIntake | null {
  if (!live || !sent || live.conversationId || live.channel !== sent.channel) {
    return null
  }
  const had = new Set([sent.ts, ...(sent.more ?? [])])
  const now = [live.ts, ...(live.more ?? [])]
  if (now.every((ts) => had.has(ts)) || !now.some((ts) => had.has(ts))) {
    return null
  }
  const { ts, at, more, lastAt, text, links, files, permalink, dmParts } = sent
  return {
    ...live,
    ts,
    at,
    more,
    lastAt,
    text,
    links,
    files,
    permalink,
    dmParts,
    deliveryPending: undefined
  }
}

/** The router log's key for a card: the marked message. */
export function hqRouterLogKey(message: { channel: string; ts: string }): string {
  return `slack:${message.channel}:${message.ts}`
}

export function hqIntakeCloseRoute(
  intake: HqIntake,
  chat: string,
  deps: HqIntakeCloseRouteDeps
): void {
  const threadTs = intake.threadTs ?? intake.ts
  if (!hqIntakeHasNoSlackMessage(intake)) {
    deps.setConversationChat(`slack:${intake.channel}:${threadTs}`, chat)
    deps.bindChoice({ channel: intake.channel, threadTs, chat, at: deps.now })
  }
  deps.logChoice(hqRouterLogKey(intake), chat, deps.now)
}

/**
 * Router v3 T9: what «hqIntake:close» does with the owner's action. `ok` («Close» on a card the router sent
 * by itself) becomes `sent` to the chat that has it now, with a resolution naming that chat — read in main,
 * so a card the router moved after the renderer drew it never reroutes or tells anyone to ignore it. A card
 * that never went anywhere closes as `skipped` (T8, 24.12: every card can be closed). One its chats gave back
 * throws: the owner pressed Close on «Delivered», so he is told first, and his next Close is a Skip.
 * `withdrawing`: a Withdraw waits for its chat — the thread must not be bound to that chat, so it is a Skip.
 * `sends` (Codex 04.12): the router's record (router_sends) decides who has it — a refusal recorded while
 * the runner-up is looked for must not fall back to the card's stale `sent`; an empty record (a card from
 * before router_sends) keeps the card's own.
 */
export function hqIntakeCloseAction(
  action: unknown,
  sessionId: string,
  intake: HqIntake | null,
  sends: readonly HqRouterSend[] = [],
  withdrawing = false
): { action: unknown; chat: string; resolution: string | null; sent?: HqIntake['sent'] } {
  if (action !== 'ok') {
    return { action, chat: sessionId, resolution: null }
  }
  if (withdrawing) {
    return { action: 'skipped', chat: '', resolution: 'Closed while it was being withdrawn' }
  }
  const sent = sends.length > 0 ? liveSend(intake, sends) : intake?.sent
  if (!sent) {
    if (sends.length > 0) {
      throw new Error(
        'The chat gave this message back. Pick another chat, or press Close again to skip it.'
      )
    }
    return { action: 'skipped', chat: '', resolution: 'Closed · no chat has it' }
  }
  return {
    action: 'sent',
    chat: sent.chat,
    resolution: `Sent to «${sent.title ?? sent.chat}»`,
    sent
  }
}

function liveSend(
  intake: HqIntake | null,
  sends: readonly HqRouterSend[]
): HqIntake['sent'] | undefined {
  const live = sends.findLast((send) => send.refusedAt === null)
  if (!live) {
    return undefined
  }
  const route = intake?.route
  const title =
    intake?.sent?.chat === live.chat
      ? intake.sent.title
      : route?.target === live.chat
        ? route.targetTitle
        : (route?.alternatives.find((other) => other.sessionId === live.chat)?.title ?? null)
  return { chat: live.chat, title, at: live.at }
}

/**
 * Router v2 T5: the owner closed a card the router had sent by itself. «OK» (the same chat) is his word
 * that it went right; another chat is «Wrong chat» — the chat that had it is told to ignore it. Either
 * way the auto row's outcome becomes his choice, which the T4 gate counts. Null for a card not sent so.
 */
export async function hqIntakeSentClose(
  intake: HqIntake,
  chat: string,
  deps: {
    deliver: (chat: string, prompt: string) => Promise<boolean>
    rewriteOutcome: (
      key: string,
      input: { chosen: string; at: number; reason: string; by: 'owner' }
    ) => void
    now: number
  }
): Promise<'ok' | 'wrong' | null> {
  const sent = intake.sent
  if (!sent) {
    return null
  }
  const wrong = sent.chat !== chat
  deps.rewriteOutcome(hqRouterLogKey(intake), {
    chosen: chat,
    at: deps.now,
    reason: wrong ? 'wrong-chat' : 'ok',
    by: 'owner'
  })
  if (wrong) {
    await deps.deliver(sent.chat, hqRouterIgnorePrompt(intake, sent.at)).catch(() => false)
  }
  return wrong ? 'wrong' : 'ok'
}

/**
 * X1: the owner cancelled a card the router had sent by itself. The chat that has it is told, as a turn
 * (queued behind a running one, like the message itself), not to carry it out — or to stop if it began.
 * The outcome is written only once that turn went: a chat that could not take it leaves the card open,
 * so a cancel is never silently lost. Null for a card not sent by the router.
 */
export async function hqIntakeSentCancel(
  intake: HqIntake,
  deps: {
    deliver: (chat: string, prompt: string) => Promise<boolean>
    cancelOutcome: (key: string, at: number) => void
    now: number
  }
): Promise<'cancelled' | 'undelivered' | null> {
  const sent = intake.sent
  if (!sent) {
    return null
  }
  const told = await deps
    .deliver(sent.chat, hqRouterCancelPrompt(intake, sent.at))
    .catch(() => false)
  if (!told) {
    return 'undelivered'
  }
  deps.cancelOutcome(hqRouterLogKey(intake), deps.now)
  return 'cancelled'
}

/** Codex 09.12: the owner's Cancel or «Wrong chat» covers the messages folded into the card too — each
 *  one's send to the chat that had the card is marked refused, so no later lookup (a person's answer that
 *  is one of them) counts that chat as having it. */
export function hqIntakeFollowUpsLeft(
  intake: HqIntake,
  reason: string,
  refuse: (key: string, chat: string, reason: string) => void
): void {
  const chat = intake.sent?.chat
  if (!chat) {
    return
  }
  for (const ts of intake.more ?? []) {
    refuse(hqRouterLogKey({ channel: intake.channel, ts }), chat, reason)
  }
}

/** Owner 10.12: closing a ClickUp / mail / GitLab card (hq-external-card). «Cancel» tells the chat that got
 *  it not to act on it; «Wrong chat» tells the old chat to leave it; nothing goes to Slack or the router's
 *  log — Orca+ forwarded it by the source's own rule, not by a router guess. */
export async function closeHqExternalIntake(
  intake: HqIntake,
  closing: { action: unknown; chat: string; resolution: string | null },
  deps: {
    deliver: (chat: string, prompt: string) => Promise<boolean>
    close: (input: { action: 'sent' | 'skipped'; resolution: string }) => void
  }
): Promise<void> {
  const noLog = (): void => {}
  if (closing.action === 'cancelled') {
    const result = await hqIntakeSentCancel(intake, {
      deliver: deps.deliver,
      cancelOutcome: noLog,
      now: Date.now()
    })
    if (result !== 'cancelled') {
      throw new Error(
        result === 'undelivered'
          ? 'The chat could not take the cancel — it is closed or not running. The card stays open.'
          : 'Only a card that went to a chat can be cancelled.'
      )
    }
    deps.close({ action: 'skipped', resolution: closing.resolution ?? 'Cancelled' })
    return
  }
  const sent = closing.action === 'sent'
  if (sent && intake.sent && closing.chat && closing.chat !== intake.sent.chat) {
    await hqIntakeSentClose(intake, closing.chat, {
      deliver: deps.deliver,
      rewriteOutcome: noLog,
      now: Date.now()
    }).catch((error: unknown) => console.warn('[hq-external-card] wrong chat not told', error))
  }
  deps.close({
    action: sent ? 'sent' : 'skipped',
    resolution: closing.resolution ?? (sent ? 'Handled' : 'Skipped')
  })
}
