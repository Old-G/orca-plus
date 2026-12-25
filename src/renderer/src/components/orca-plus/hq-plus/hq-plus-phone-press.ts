// Custom build (hq-phone-press): a card's button pressed on the phone, run by what the same button on
// the Mac's card runs. The phone names the card by its id; what it holds is read here.
import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import { hqPlusFeedLog } from '../../../../../shared/hq-plus-conversations'
import { isHqCodexReview } from '../../../../../shared/hq-plus-card-offer'
import {
  hqPlusDayStart,
  type HqPlusCard,
  type HqPlusLogItem
} from '../../../../../shared/hq-plus-log'
import { isHqFeed } from '../../../../../shared/hq-plus-rpc-readers'
import { HQ_PLUS_FEED_WINDOW_MS } from '../../../../../shared/hq-plus-screen'
import { hqPlusSettleKey } from '../../../../../shared/hq-plus-settled'
import type {
  HqDesktopCardAct,
  HqDesktopPress
} from '../../../../../shared/rpc-contract/hq-projects-params'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { findHqWorktreeId } from '../hq/hq-today-actions'
import { answerHqCardOnce } from './hq-card-settling'
import { hqPlusReportOf, sendHqPlusAgentDraft, type HqPlusResult } from './hq-plus-actions'
import { openHqPlusCardChat } from './hq-plus-card-chat'
import { hqPlusChatCardOf } from './hq-plus-chat-card'
import { runHqPlusCodexFix } from './hq-plus-codex-fix'
import { hqPlusCall } from './use-hq-plus-data'

const refuse = (message: string): HqPlusResult => ({ ok: false, message })
const changed = (): HqPlusResult =>
  refuse(
    translate('auto.hqPhonePress.changed', 'This card changed. Nothing was done — open it again.')
  )

/** A card or one folded into a conversation. The exact id first: a conversation and its part may
 *  share a settle key. */
export function findHqPlusCard(items: readonly HqPlusLogItem[], id: string): HqPlusCard | null {
  const cards = items
    .flatMap((item) => (item.kind === 'card' ? [item] : []))
    .flatMap((card) => [card, ...(card.conversation?.parts ?? [])])
  return (
    cards.find((card) => card.id === id) ??
    cards.find((card) => hqPlusSettleKey(card) === id) ??
    null
  )
}

async function pressCard(card: HqPlusCard, press: HqDesktopCardAct): Promise<HqPlusResult> {
  const { settings, repos, worktreesByRepo } = useAppStore.getState()
  const hqWorktreeId = findHqWorktreeId(settings?.hqPath, repos, worktreesByRepo)
  if (press.act === 'to-chat') {
    return openHqPlusCardChat(hqPlusChatCardOf(card))
  }
  if (press.act === 'send') {
    const { draftId, title, body } = press
    const own = card.type === 'approve' && !card.inbox && card.entry?.refId === draftId
    const { phoneSendHolds, settlePhoneSend } = window.api.outgoingApproval
    // Why asked here: the owner may have revoked the phone while the card was read.
    return own && (await phoneSendHolds(draftId))
      ? sendHqPlusAgentDraft({ ...card, title, body }, hqWorktreeId, settlePhoneSend)
      : changed()
  }
  const path = hqPlusReportOf(card)?.path
  return path && isHqCodexReview(path)
    ? runHqPlusCodexFix(card, settings?.hqPath ?? null)
    : changed()
}

async function readPressedCard(
  id: string
): Promise<{ ok: true; card: HqPlusCard } | { ok: false; message: string }> {
  const now = Date.now()
  const settledSince = hqPlusDayStart(now)
  const read = await hqPlusCall('hq.feed', { since: now - HQ_PLUS_FEED_WINDOW_MS, settledSince })
  if (!read.ok || !isHqFeed(read.result)) {
    return {
      ok: false,
      message: translate(
        'auto.hqPhonePress.unread',
        'The Mac could not read its cards. Nothing was done — try again.'
      )
    }
  }
  const card = findHqPlusCard(hqPlusFeedLog(read.result, settledSince), id)
  if (!card?.open) {
    return {
      ok: false,
      message: translate('auto.hqPhonePress.gone', 'This card is already closed.')
    }
  }
  if ([card, ...(card.conversation?.parts ?? [])].some((part) => isIncomingReview(part.inbox))) {
    return {
      ok: false,
      message: translate('auto.hqPhonePress.incoming', 'Review this incoming request on your Mac.')
    }
  }
  return { ok: true, card }
}

/** Resolves with why the press did not go through, or null. */
export async function runPhoneCardPress(
  press: Extract<HqDesktopPress, { kind: 'card' }>
): Promise<string | null> {
  const found = await readPressedCard(press.card)
  if (!found.ok) {
    return found.message
  }
  const key = hqPlusSettleKey(found.card)
  const pressFreshCard = async (): Promise<HqPlusResult> => {
    // Why read again: the Mac may have answered this card between the first read and the lock.
    const held = await readPressedCard(press.card)
    if (!held.ok) {
      return held
    }
    return hqPlusSettleKey(held.card) === key ? pressCard(held.card, press) : changed()
  }
  // Why no lock on «To chat»: it decides nothing, and `openHqPlusCardChat` starts one chat per card.
  const result =
    press.act === 'to-chat'
      ? await pressCard(found.card, press)
      : await answerHqCardOnce(key, pressFreshCard)
  return result.ok ? null : result.message
}
